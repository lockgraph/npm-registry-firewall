import {getCache} from './cache.js'

export const reservoirs = new Map()

// Percentiles only need the latest samples, in any order.
class MetricReservoir {
  constructor(limit = 1024) {
    this.limit = limit
    this.data = []
    this.index = 0
  }
  push(value) {
    this.sorted = undefined
    this.data[this.index] = value
    this.index = (this.index + 1) % this.limit
  }
  percentiles(points = [0.5, 0.75, 0.95, 0.99]) {
    if (!this.sorted) this.sorted = this.data.slice().sort((a, b) => a - b)
    return points.map(p => this.sorted[Math.floor(this.data.length * p)])
  }
}

export const getReservoir = (name, limit, samples = reservoirs) => {
  let sample = samples.get(name)
  if (!sample) samples.set(name, sample = new MetricReservoir(limit))
  return sample
}

export const pushMetric = (name, value, ctx) => {
  getReservoir(name).push(value)
  if (ctx?.telemetry) getReservoir(name, undefined, ctx.telemetry.samples).push(value)
}

export const getPercentiles = (name, points) => getReservoir(name).percentiles(points)

export const getPercentile = (name, percentile = 0.5) => getPercentiles(name, [percentile])[0]

export const getMetricsDigest = (ctx = {}, samples = reservoirs) => {
  const formatUptime = (uptime) => {
    const pad = s => (s < 10 ? '0' : '') + s
    const hours = Math.floor(uptime / (60 * 60))
    const minutes = Math.floor(uptime % (60 * 60) / 60)
    const seconds = Math.floor(uptime % 60)

    return pad(hours) + ':' + pad(minutes) + ':' + pad(seconds)
  }

  const metrics = {}
  for (const [name, sample] of samples) {
    const [p50, p75, p95, p99] = sample.percentiles()
    metrics[name + '-p50'] = p50
    metrics[name + '-p75'] = p75
    metrics[name + '-p95'] = p95
    metrics[name + '-p99'] = p99
  }

  const cache = ctx?.cacheScope?.cache || getCache()
  if (typeof cache.memorySize === 'function' && typeof cache.memoryByteLength === 'function') {
    metrics['cache-memory-size'] = cache.memorySize()
    metrics['cache-memory-byte-length'] = cache.memoryByteLength()
  }
  const memUsage = process.memoryUsage()
  const cpuUsage = process.cpuUsage()

  return {
    ...metrics,
    'memory-usage-rss': memUsage.rss,
    'memory-usage-heap-total': memUsage.heapTotal,
    'memory-usage-heap-used': memUsage.heapUsed,
    'memory-usage-external': memUsage.external,
    'memory-usage-array-buffers': memUsage.arrayBuffers,
    'cpu-usage-user': cpuUsage.user,
    'cpu-usage-system': cpuUsage.system,
    'cache-size': cache.size?.(),
    'cache-byte-length': cache.byteLength?.(),
    uptime: formatUptime(process.uptime()),
  }
}
