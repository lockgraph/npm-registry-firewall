import {constants} from 'node:zlib'
import {log} from './logger.js'

export const defaults = Object.freeze({
  versionCacheSize: 256,
  rangeCacheSize: 64,
  packumentMaxBytes: 64 * 1024 * 1024,
  packumentMaxDecodedBytes: 128 * 1024 * 1024,
  packumentBudgetBytes: 0,
  auditMaxBytes: 8 * 1024 * 1024,
  proxyMaxBytes: 512 * 1024 * 1024,
  gzipLevel: constants.Z_DEFAULT_COMPRESSION,
  inflateMaxChunkBytes: 256 * 1024,
  inflateRatio: 64,
  inflateConcurrency: 0,
  inflateSmallBytes: 0,
  inflateSmallSlots: 0,
  inflateQueueSize: 128,
  inflateQueueBytes: 16 * 1024 * 1024,
  proxyBufferBytes: 16 * 1024,
  bulkMaxBytes: 1024 * 1024,
  bulkMaxEntries: 4096,
  bulkConcurrency: 32,
  auditConcurrency: 10,
  auditBatchSize: 128,
  auditBatchDelay: 5,
  auditQueueSize: 1024,
  backgroundConcurrency: 0,
  warmupConcurrency: 4,
  prefetchConcurrency: 4,
  prefetchQueueSize: 128
})

const allowZero = ['versionCacheSize', 'rangeCacheSize', 'packumentMaxBytes', 'packumentMaxDecodedBytes',
  'inflateMaxChunkBytes', 'inflateSmallBytes', 'inflateSmallSlots', 'packumentBudgetBytes', 'proxyBufferBytes',
  'bulkMaxBytes', 'inflateConcurrency', 'inflateQueueSize', 'inflateQueueBytes', 'auditBatchDelay', 'backgroundConcurrency']

export const performanceOptions = options => {
  if (options === undefined) return defaults
  if (options?.constructor !== Object) throw TypeError('Expected performance options')
  const result = {...defaults}
  for (const [key, value] of Object.entries(options)) {
    const min = key === 'gzipLevel' ? constants.Z_DEFAULT_COMPRESSION : allowZero.includes(key) ? 0 : 1
    const max = key === 'gzipLevel' ? constants.Z_BEST_COMPRESSION : 2 ** 31 - 1
    if (!Object.prototype.hasOwnProperty.call(defaults, key) || !Number.isSafeInteger(value) || value < min || value > max) {
      throw TypeError(`Invalid performance.${key}`)
    }
    result[key] = value
  }
  return Object.freeze(result)
}

// Shrinking never interrupts a job. Reserve a slot before waking a waiter.
export const createSlots = (limit, waiting, start, next) => ({
  limit, active: 0,
  take() {
    if (this.limit && this.active >= this.limit) return false
    this.active++
    return true
  },
  release() {
    this.active--
    if (this.active === this.limit) this.onTarget?.()
    this.drain()
  },
  drain() {
    while (waiting.size && this.take()) {
      const job = (next ? next() : waiting).values().next().value
      waiting.delete(job)
      start(job)
    }
  }
})

export const createTuning = (app, queue) => {
  const limits = {
    backgroundConcurrency: queue.slots,
    auditConcurrency: app.auditQueue.slots,
    inflateConcurrency: app.inflater?.slots
  }
  const slots = Object.values(limits).filter(Boolean)
  const status = {revision: 0, transitioning: false}
  const aboveTarget = () => slots.some(s => s.limit && s.active > s.limit)
  const settle = () => {
    if (!status.transitioning || aboveTarget()) return
    status.transitioning = false
    log(app, 'info', 'Concurrency settled', status.revision)
  }
  return {
    status,
    update(patch) {
      if (patch?.constructor !== Object) throw TypeError('Expected concurrency options')
      const changes = {...patch}
      const keys = Object.keys(changes)
      const next = performanceOptions({...app.config.performance, ...changes})
      for (const key of keys) {
        if (!limits[key] || (key === 'inflateConcurrency' && !next[key])) throw TypeError(`Cannot tune ${key} live`)
      }
      if (keys.every(key => next[key] === app.config.performance[key])) return {...status}
      app.config.performance = next
      for (const key of keys) limits[key].limit = next[key]
      status.revision++
      status.transitioning = aboveTarget()
      for (const s of slots) s.onTarget = status.transitioning ? settle : undefined
      for (const s of slots) s.drain()
      log(app, 'info', 'Concurrency updated', {...status, ...changes})
      return {...status}
    },
    stop() {
      for (const s of slots) s.onTarget = undefined
    }
  }
}
