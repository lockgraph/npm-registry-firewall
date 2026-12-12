import {getCtx, runInCtx} from '../als.js'
import {logger} from '../logger.js'

// One queue per app. Speculative work must never block a client request.
export const createWarmupQueue = (concurrency = 4, capacity = 128) => {
  const active = new Set()
  const pending = new Map()
  let stopped = false

  const drain = async () => {
    while (pending.size) {
      const [key, {ctx, task}] = pending.entries().next().value
      pending.delete(key)
      active.add(key)
      await runInCtx(ctx, async () => {
        try {
          await task()
        } catch (e) {
          logger.warn('warmup error', key, e?.message || String(e))
        }
      })
      active.delete(key)
    }
  }

  return {
    add(key, task) {
      if (stopped || pending.size >= capacity) return false
      if (active.has(key) || pending.has(key)) return true
      pending.set(key, {ctx: getCtx(), task})
      if (active.size < concurrency) drain()
      return true
    },
    stop() {
      stopped = true
      pending.clear()
    }
  }
}
