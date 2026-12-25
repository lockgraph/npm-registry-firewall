import {strict as assert} from 'node:assert'
import {clearTimeout, setTimeout} from 'node:timers'
import {genId} from '../util.js'
import {log} from '../logger.js'
import {getBoundContext} from './engine/common.js'
import {loadPackument} from './engine/packument.js'
import {warmupPipeline} from './warmup.js'
import {isPackage} from './package.js'

const duration = n => Number.isInteger(n) && n > 0 && n <= 2 ** 31 - 1

const lists = (packages, firewall) => {
  if (Array.isArray(packages)) {
    assert.ok(firewall.length === 1, 'Use package lists keyed by firewall route')
    packages = {[firewall[0].base]: packages}
  }
  assert.ok(packages && typeof packages === 'object', 'Invalid package lists')
  const result = new Map()
  for (const [base, names] of Object.entries(packages)) {
    assert.ok(firewall.some(route => route.base === base), 'Unknown warmup route')
    assert.ok(Array.isArray(names) && names.every(isPackage), 'Invalid warmup package')
    result.set(base, new Set(names))
  }
  return result
}

export const createStartup = ({firewall, warmup, refresh, performance}, ranking, queue) => {
  const startup = typeof warmup === 'object'
  if (!startup && !refresh) return
  const {packages = {}, blocking = false, timeout = 30_000, popular = 0} = startup ? warmup : {}
  assert.ok(!Array.isArray(warmup) && typeof blocking === 'boolean' && duration(timeout), 'Invalid warmup options')
  assert.ok(!refresh || duration(refresh.interval), 'Invalid refresh.interval')
  const initial = lists(packages, firewall)
  const periodic = refresh?.packages === undefined ? initial : lists(refresh.packages, firewall)
  let timer, cancel
  let stopped = false

  async function* targets(ctx, source) {
    for (const route of firewall) {
      for (const name of source.get(route.base) || []) yield {route, name}
    }
    if (!popular) return
    for (const route of firewall) {
      if (ctx.round.cancelled) return
      try {
        for (const {name} of await ranking.top(ctx, route.base, popular)) {
          if (!source.get(route.base)?.has(name)) yield {route, name}
        }
      } catch {
        log(ctx, 'warn', 'Cannot read package popularity', route.base)
      }
    }
  }

  const run = (app, periodicRun) => {
    // Separate in-flight work keeps a slow refresh off the client request path.
    const round = {refresh: periodicRun, hits: new Map(), pending: new Set()}
    const scope = periodicRun ? 'refresh' : 'warmup'
    const ctx = {...app, round, logExtra: {...app.logExtra, scope, traceId: genId()}}
    log(ctx, 'debug', scope, 'started')
    const source = periodicRun ? periodic : initial
    const pending = targets(ctx, source)
    const warm = async (ctx, {route, name}) => {
      try {
        const bound = await getBoundContext(ctx, {...route, name})
        if (round.cancelled) return
        const hooks = warmupPipeline(ctx, bound.pipeline, bound)
        try {
          if (ctx.cacheScope.caches.packument) await loadPackument(ctx, bound, true)
        } finally {
          await hooks
        }
      } catch (error) {
        if (!round.cancelled) log(ctx, 'warn', scope, 'failed', name, error?.message || String(error))
      }
    }
    const worker = async () => {
      while (!round.cancelled) {
        const {value: job} = await pending.next()
        if (!job || round.cancelled) return
        await queue.run(ctx, warm, job)
      }
    }
    return new Promise(resolve => {
      const draining = []
      const finish = (status = 'finished') => {
        if (round.cancelled) return
        log(ctx, 'debug', scope, status)
        round.cancelled = true
        ctx.auditQueue.cancel(round)
        for (const abort of round.pending) {
          const closed = abort()
          if (closed) draining.push(closed)
        }
        round.pending.clear()
        cancel = undefined
        clearTimeout(timer)
        resolve()
      }
      cancel = finish
      timer = setTimeout(() => {
        log(ctx, 'warn', scope, 'timed out')
        finish('cancelled')
      }, timeout)
      // Schedule the next pass only after all active work settles, even on timeout.
      const count = firewall.reduce((n, route) => n + (source.get(route.base)?.size || 0) + popular, 0)
      const length = Math.min(count, performance.warmupConcurrency)
      Promise.allSettled(Array.from({length}, worker)).then(async () => {
        finish()
        if (draining.length) await Promise.all(draining)
        if (!stopped && refresh) schedule(app)
      })
    })
  }
  const schedule = ctx => {
    timer = setTimeout(() => run(ctx, true), refresh.interval)
    timer.unref()
  }

  return {
    ready: !startup,
    start(ctx) {
      if (!startup) return schedule(ctx)
      const done = run(ctx, false).then(() => { this.ready = true })
      if (blocking) return done
    },
    stop() {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      cancel?.('cancelled')
    }
  }
}
