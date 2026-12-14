import {auditPlugin, warmAudit} from './plugins/audit.js'
import {invoke} from '../extension.js'
import {log} from '../logger.js'
import {defaults} from '../performance.js'

// One queue per app. Speculative work must never block a client request.
export const createWarmupQueue = (concurrency = defaults.prefetchConcurrency, capacity = defaults.prefetchQueueSize) => {
  const active = new Set()
  const pending = new Map()
  let stopped = false

  const drain = async () => {
    while (pending.size) {
      const [key, {ctx, task}] = pending.entries().next().value
      pending.delete(key)
      active.add(key)
      try {
        await task(ctx)
      } catch (e) {
        log(ctx, 'warn', 'warmup error', key, e?.message || String(e))
      }
      active.delete(key)
    }
  }

  return {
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
    if (plugin.warmup) tasks.push(warmupPlugin(ctx, plugin, opts, options === rule ? undefined : options))
  }
  if (tasks.length) return Promise.all(tasks)
}
