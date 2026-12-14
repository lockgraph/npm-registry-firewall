import { Buffer } from 'node:buffer'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import {invoke} from './extension.js'
import {createSlots, defaults} from './performance.js'
import {httpError, BAD_GATEWAY, SERVICE_UNAVAILABLE} from './http/error.js'
import {makeDeferred} from './util.js'

// Size the worker's output chunk from the actual input, independent of the gzip trailer.
const inflateOptions = (buffer, {inflateMaxChunkBytes, inflateRatio} = defaults, maxOutputLength) => {
  const chunkSize = Math.min(buffer.length * inflateRatio, inflateMaxChunkBytes)
  const options = maxOutputLength ? {maxOutputLength} : {}
  if (chunkSize > zlib.constants.Z_DEFAULT_CHUNK) options.chunkSize = chunkSize
  return options
}

const codec = method => {
  const native = promisify(zlib[method])
  return (ctx, buffer, maxOutputLength) => {
    const provider = ctx.config?.zlib
    if (!provider || provider === 'node:zlib') {
      const options = ctx.config?.performance
      return native(buffer, method === 'gunzip' ? inflateOptions(buffer, options, maxOutputLength) : {level: options?.gzipLevel})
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
export const inflatePackument = (ctx, buffer) => gunzip(ctx, buffer, ctx.config?.performance?.packumentMaxDecodedBytes)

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
