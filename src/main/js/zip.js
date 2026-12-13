import { Buffer } from 'node:buffer'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import {invoke} from './extension.js'

const codec = method => {
  const native = promisify(zlib[method])
  return async (ctx, buffer) => {
    const provider = ctx.config?.zlib
    if (!provider || provider === 'node:zlib') return native(buffer)

    return invoke(ctx, async () => {
      const transform = promisify((await import(provider))[method])
      return Buffer.from(await transform(new Uint8Array(buffer)))
    })
  }
}

export const gzip = codec('gzip')
export const gunzip = codec('gunzip')
