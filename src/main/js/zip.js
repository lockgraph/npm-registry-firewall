import { Buffer } from 'node:buffer'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import {invoke} from './extension.js'
import {createSlots, defaults} from './performance.js'
import {httpError, BAD_GATEWAY, SERVICE_UNAVAILABLE} from './http/error.js'
import {makeDeferred} from './util.js'

// Keep room for deflate lookahead even on tiny inputs.
const minGzipWindow = 1024

// The last gzip member can only shrink the estimate. Leave one byte free
// so an exact fit doesn't trigger another allocation.
export const inflateOptions = (buffer, {inflateMaxChunkBytes, inflateRatio} = defaults, maxOutputLength) => {
  const chunk = zlib.constants.Z_DEFAULT_CHUNK
  let chunkSize = Math.min(buffer.length * inflateRatio, inflateMaxChunkBytes, maxOutputLength || Infinity)
  if (chunkSize > chunk && Buffer.isBuffer(buffer) && buffer.length >= 4) {
    const size = buffer.readUInt32LE(buffer.length - 4)
    chunkSize = Math.min(chunkSize, size + 1)
  }
  const options = maxOutputLength ? {maxOutputLength} : {}
  if (chunkSize > chunk) options.chunkSize = chunkSize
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
export const inflatePackument = (ctx, buffer) => gunzip(ctx, buffer, ctx.config?.performance?.packumentMaxDecodedBytes ?? defaults.packumentMaxDecodedBytes)

// Hold compressed input only. Readers of the same packument already share one job.
export const createInflater = ({inflateConcurrency, inflateQueueSize, inflateQueueBytes}) => {
  if (!inflateConcurrency) return
  const waiting = new Set()
  let bytes = 0, stopped = false
  const slots = createSlots(inflateConcurrency, waiting, job => {
    bytes -= job.bytes
    job.resolve()
  })
  return {
    slots,
    stats: () => ({active: slots.active, queued: waiting.size, queuedBytes: bytes, concurrency: slots.limit,
      capacity: inflateQueueSize, byteLimit: inflateQueueBytes}),
    async run(ctx, buffer) {
      if (stopped) throw httpError(SERVICE_UNAVAILABLE)
      if (!slots.take()) {
        if (waiting.size >= inflateQueueSize || bytes + buffer.length > inflateQueueBytes) {
          throw httpError(SERVICE_UNAVAILABLE)
        }
        const job = makeDeferred()
        job.bytes = buffer.length
        waiting.add(job)
        bytes += job.bytes
        await job.promise
      }
      try {
        if (stopped || ctx.round?.cancelled) throw httpError(SERVICE_UNAVAILABLE)
        return await inflatePackument(ctx, buffer)
      } finally {
        slots.release()
      }
    },
    stop() {
      stopped = true
      for (const job of waiting) job.reject(httpError(SERVICE_UNAVAILABLE))
      waiting.clear()
      bytes = 0
    }
  }
}
