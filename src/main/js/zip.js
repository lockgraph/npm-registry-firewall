import { Buffer } from 'node:buffer'
import {performance} from 'node:perf_hooks'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import {invoke} from './extension.js'
import {createSlots, defaults} from './performance.js'
import {httpError, BAD_GATEWAY, SERVICE_UNAVAILABLE, upstreamError} from './http/error.js'
import {makeDeferred} from './util.js'
import {pushMetric} from './metric.js'

// Keep room for deflate lookahead even on tiny inputs.
const minGzipWindow = 1024
// Avoid a full 16 KiB allocation for small registry responses.
const smallInflateChunk = 4 * 1024

// The trailer can only shrink the estimate. Leave one byte free for an exact fit.
export const inflateOptions = (buffer, {inflateMaxChunkBytes, inflateRatio} = defaults, maxOutputLength) => {
  const options = maxOutputLength ? {maxOutputLength} : {}
  let chunkSize = Math.min(buffer.length * inflateRatio, inflateMaxChunkBytes, maxOutputLength || Infinity)
  if (chunkSize >= smallInflateChunk && Buffer.isBuffer(buffer) && buffer.length >= 4) {
    const size = buffer.readUInt32LE(buffer.length - 4)
    // A very small trailer may describe only the last member of a larger gzip file.
    if (size >= buffer.length && size < chunkSize) options.chunkSize = Math.max(smallInflateChunk, size + 1)
    chunkSize = Math.min(chunkSize, size + 1)
  }
  if (chunkSize > zlib.constants.Z_DEFAULT_CHUNK) options.chunkSize = chunkSize
  return options
}

const codec = method => {
  const native = promisify(zlib[method])
  return (ctx, buffer, maxOutputLength) => {
    const provider = ctx.config?.zlib
    if (!provider || provider === 'node:zlib') {
      const options = ctx.config?.performance
      if (method === 'gunzip') return native(buffer, inflateOptions(buffer, options, maxOutputLength))
      // Leave room for gzip framing. zlib can allocate another chunk if needed.
      const {Z_DEFAULT_CHUNK, Z_MIN_CHUNK, Z_DEFAULT_WINDOWBITS} = zlib.constants
      const chunkSize = Math.min(Z_DEFAULT_CHUNK, buffer.length + Z_MIN_CHUNK)
      // Size the history window to the known input, capped at the codec default.
      const window = Math.max(minGzipWindow, 2 * buffer.length)
      const windowBits = Math.min(Z_DEFAULT_WINDOWBITS, Math.ceil(Math.log2(window)))
      return native(buffer, {level: options?.gzipLevel, chunkSize, windowBits})
    }

    return invoke(ctx, async () => {
      const transform = promisify((await import(provider))[method])
      const result = await transform(new Uint8Array(buffer))
      if (maxOutputLength && result.byteLength > maxOutputLength) throw httpError(BAD_GATEWAY)
      return Buffer.from(result)
    })
  }
}

export const gzip = codec('gzip')
export const gunzip = codec('gunzip')
export const inflatePackument = (ctx, buffer, reserve) => {
  const limit = ctx.config?.performance?.packumentMaxDecodedBytes ?? defaults.packumentMaxDecodedBytes
  const provider = ctx.config?.zlib
  if ((!reserve && !ctx.round?.pending) || (provider && provider !== 'node:zlib')) return gunzip(ctx, buffer, limit)
  return inflateStream(ctx, buffer, limit, reserve)
}

// Gzip trailers are hints, never reservations. Count output across all members.
const inflateStream = async (ctx, buffer, limit, reserve) => {
  const stream = zlib.createGunzip(inflateOptions(buffer, ctx.config?.performance, limit))
  const pending = ctx.round?.pending
  const cancel = () => { stream.destroy(httpError(SERVICE_UNAVAILABLE)) }
  const chunks = []
  let size = 0
  pending?.add(cancel)
  try {
    stream.end(buffer)
    for await (const chunk of stream) {
      if (ctx.round?.cancelled) throw httpError(SERVICE_UNAVAILABLE)
      size += chunk.length
      if (limit && size > limit) throw upstreamError(ctx, 'oversized')
      reserve?.(chunk.length)
      chunks.push(chunk)
    }
  } finally {
    pending?.delete(cancel)
  }
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size)
}

// Hold compressed input only. Readers of the same packument already share one job.
export const createInflater = ({inflateConcurrency, inflateQueueSize, inflateQueueBytes, inflateSmallBytes, inflateSmallSlots}) => {
  if (!inflateConcurrency) return
  const waiting = new Set()
  const small = inflateSmallBytes ? new Set() : null
  let smallActive = 0, consecutive = 0
  let peakQueued = 0, peakQueuedBytes = 0, rejected = 0
  let bytes = 0, stopped = false
  // Always give FIFO a turn after at most one pool's worth of small jobs.
  const next = () => {
    if (!small.size) return waiting
    const prefer = inflateSmallSlots ? smallActive < inflateSmallSlots && consecutive < slots.limit : !consecutive
    return prefer ? small : waiting
  }
  const slots = createSlots(inflateConcurrency, waiting, job => {
    bytes -= job.bytes
    if (small?.delete(job)) {
      smallActive++
      consecutive++
    } else consecutive = 0
    job.resolve()
  }, small && next)
  const enqueue = (size, isSmall, pending) => {
    if (waiting.size >= inflateQueueSize || bytes + size > inflateQueueBytes) {
      rejected++
      throw httpError(SERVICE_UNAVAILABLE)
    }
    if (!waiting.size) consecutive = 0
    const job = makeDeferred()
    job.bytes = size
    waiting.add(job)
    if (isSmall) small.add(job)
    bytes += size
    peakQueued = Math.max(peakQueued, waiting.size)
    peakQueuedBytes = Math.max(peakQueuedBytes, bytes)
    if (!pending) return job.promise

    const cancel = () => {
      // A slot may already be reserved before the waiter resumes.
      if (!waiting.delete(job)) return
      small?.delete(job)
      bytes -= size
      job.reject(httpError(SERVICE_UNAVAILABLE))
    }
    pending.add(cancel)
    return job.promise.finally(() => pending.delete(cancel))
  }
  return {
    slots,
    stats: () => ({active: slots.active, queued: waiting.size, queuedBytes: bytes, smallActive, smallQueued: small?.size || 0,
      concurrency: slots.limit, capacity: inflateQueueSize, byteLimit: inflateQueueBytes, peakQueued, peakQueuedBytes, rejected}),
    async run(ctx, buffer, reserve) {
      if (stopped || ctx.round?.cancelled) throw httpError(SERVICE_UNAVAILABLE)
      const isSmall = small && buffer.length <= inflateSmallBytes
      let start
      if (!slots.take()) {
        if (ctx.telemetry) start = performance.now()
        await enqueue(buffer.length, isSmall, ctx.round?.pending)
      } else if (isSmall) smallActive++
      try {
        if (stopped || ctx.round?.cancelled) throw httpError(SERVICE_UNAVAILABLE)
        if (start !== undefined) pushMetric('inflate-wait', performance.now() - start, ctx)
        return await inflatePackument(ctx, buffer, reserve)
      } finally {
        if (isSmall) smallActive--
        slots.release()
      }
    },
    stop() {
      stopped = true
      for (const job of waiting) job.reject(httpError(SERVICE_UNAVAILABLE))
      waiting.clear()
      if (small) small.clear()
      bytes = 0
    }
  }
}
