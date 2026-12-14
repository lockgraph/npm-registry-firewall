import { Buffer } from 'node:buffer'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import {invoke} from './extension.js'
import {defaults} from './performance.js'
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
      return method === 'gunzip' ? native(buffer, inflateOptions(buffer, ctx.config?.performance, maxOutputLength)) : native(buffer)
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
  let active = 0, bytes = 0, stopped = false
  return {
    stats: () => ({active, queued: waiting.size, queuedBytes: bytes, concurrency: inflateConcurrency,
      capacity: inflateQueueSize, byteLimit: inflateQueueBytes}),
    async run(ctx, buffer) {
      if (stopped) throw httpError(SERVICE_UNAVAILABLE)
      if (active < inflateConcurrency) active++
      else {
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
        // Hand the slot directly to the oldest waiter, including on codec failure.
        const job = waiting.values().next().value
        if (job) {
          waiting.delete(job)
          bytes -= job.bytes
          job.resolve()
        } else active--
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
