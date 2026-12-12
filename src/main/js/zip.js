import { Buffer } from 'node:buffer'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { getConfig } from './config.js'

const codec = method => {
  const native = promisify(zlib[method])
  return async buffer => {
    const provider = getConfig()?.zlib
    if (!provider || provider === 'node:zlib') return native(buffer)

    const transform = promisify((await import(provider))[method])
    return Buffer.from(await transform(new Uint8Array(buffer)))
  }
}

export const gzip = codec('gzip')
export const gunzip = codec('gunzip')
