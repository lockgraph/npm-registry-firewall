import { Buffer } from 'node:buffer'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import {invoke} from './extension.js'
import {defaults} from './performance.js'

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
