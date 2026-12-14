import { Buffer } from 'node:buffer'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import {invoke} from './extension.js'
import {defaults} from './performance.js'
import {httpError, SERVICE_UNAVAILABLE} from './http/error.js'
import {makeDeferred} from './util.js'

// Size the worker's output chunk from the actual input, independent of the gzip trailer.
const inflateOptions = (buffer, {inflateMaxChunkBytes, inflateRatio} = defaults) => {
  const chunkSize = Math.min(buffer.length * inflateRatio, inflateMaxChunkBytes)
  if (chunkSize > zlib.constants.Z_DEFAULT_CHUNK) return {chunkSize}
}

const codec = method => {
  const native = promisify(zlib[method])
  return (ctx, buffer) => {
    const provider = ctx.config?.zlib
    if (!provider || provider === 'node:zlib') {
      return method === 'gunzip' ? native(buffer, inflateOptions(buffer, ctx.config?.performance)) : native(buffer)
    }

    return invoke(ctx, async () => {
      const transform = promisify((await import(provider))[method])
      return Buffer.from(await transform(new Uint8Array(buffer)))
    })
  }
}

export const gzip = codec('gzip')
export const gunzip = codec('gunzip')

// Hold compressed input only. Readers of the same packument already share one job.
export const createInflater = ({inflateConcurrency, inflateQueueSize, inflateQueueBytes}) => {
  if (!inflateConcurrency) return
  const waiting = new Set()
  let active = 0, bytes = 0, stopped = false
  return {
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
        return await gunzip(ctx, buffer)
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
