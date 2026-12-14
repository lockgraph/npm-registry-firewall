export const defaults = Object.freeze({
  versionCacheSize: 256,
  rangeCacheSize: 64,
  packumentMaxBytes: 0,
  packumentMaxDecodedBytes: 0,
  inflateMaxChunkBytes: 256 * 1024,
  inflateRatio: 16,
  inflateConcurrency: 0,
  inflateQueueSize: 128,
  inflateQueueBytes: 16 * 1024 * 1024,
  proxyBufferBytes: 16 * 1024,
  bulkMaxBytes: 0, // Preserve each transport's default.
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
  'inflateMaxChunkBytes', 'proxyBufferBytes',
  'bulkMaxBytes', 'inflateConcurrency', 'inflateQueueSize', 'inflateQueueBytes', 'auditBatchDelay', 'backgroundConcurrency']

export const performanceOptions = options => {
  if (options === undefined) return defaults
  if (options?.constructor !== Object) throw TypeError('Expected performance options')
  const result = {...defaults}
  for (const [key, value] of Object.entries(options)) {
    const min = allowZero.includes(key) ? 0 : 1
    if (!Object.prototype.hasOwnProperty.call(defaults, key) || !Number.isSafeInteger(value) || value < min || value > 2 ** 31 - 1) {
      throw TypeError(`Invalid performance.${key}`)
    }
    result[key] = value
  }
  return Object.freeze(result)
}
