import {auditPlugin, warmAudit} from './plugins/audit.js'
import {invoke} from '../extension.js'
import {bindLogger, log} from '../logger.js'
import {createSlots, defaults} from '../performance.js'
import {makeDeferred} from '../util.js'

// One queue per app. Speculative work must never block a client request.
export const createWarmupQueue = (concurrency = defaults.prefetchConcurrency, capacity = defaults.prefetchQueueSize, limit = 0) => {
  const active = new Set()
  const pending = new Map()
  const waiting = new Set()
  let stopped = false
  const slots = createSlots(limit, waiting, resolve => resolve(true))

  // Only existing startup and prefetch workers can wait here, one package per worker.
  const run = async (ctx, task, job) => {
    if (stopped || ctx.round?.cancelled) return
    if (!slots.take()) {
      const {promise, resolve} = makeDeferred()
      const cancel = () => {
        waiting.delete(resolve)
        resolve(false)
      }
      waiting.add(resolve)
      ctx.round?.pending.add(cancel)
      const granted = await promise
      ctx.round?.pending.delete(cancel)
      if (!granted) return
    }
    try {
      if (!stopped && !ctx.round?.cancelled) return await task(ctx, job)
    } finally {
      slots.release()
    }
  }

  const drain = async () => {
    while (pending.size) {
      const [key, {ctx, task}] = pending.entries().next().value
      pending.delete(key)
      active.add(key)
      try {
        await run(ctx, task)
      } catch (e) {
        log(ctx, 'warn', 'warmup error', key, e?.message || String(e))
      }
      active.delete(key)
    }
  }

  return {
    run, slots,
    stats: () => ({
      background: {active: slots.active, waiting: waiting.size, limit: slots.limit},
      prefetch: {workers: active.size, queued: pending.size, concurrency, capacity}
    }),
    add(ctx, key, task) {
      if (stopped || pending.size >= capacity) return false
      if (active.has(key) || pending.has(key)) return true
      pending.set(key, {ctx, task})
      if (active.size < concurrency) drain()
      return true
    },
    stop() {
      stopped = true
      pending.clear()
      for (const resolve of waiting) resolve(false)
      waiting.clear()
    }
  }
}

const warmupPlugin = async (ctx, plugin, opts, options) => {
  try {
    const args = {...opts, ...options}
    if (plugin === auditPlugin) await warmAudit(ctx, args)
    else await invoke(ctx, () => plugin.warmup(args))
  } catch (e) {
    if (!ctx.round?.cancelled) log(ctx, 'error', `Error in plugin ${plugin.name} warmup`, e?.message || String(e))
  }
}

export const warmupPipeline = (ctx, pipeline, opts) => {
  const tasks = []
  for (const [plugin, options, rule] of pipeline) {
    if (!plugin.warmup) continue
    if (plugin !== auditPlugin && !opts.logger) opts.logger = bindLogger(ctx)
    tasks.push(warmupPlugin(ctx, plugin, opts, options === rule ? undefined : options))
  }
  if (tasks.length) return Promise.all(tasks)
}
