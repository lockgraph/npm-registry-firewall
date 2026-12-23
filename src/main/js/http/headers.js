import {strict as assert} from 'node:assert'
import {httpError, NOT_ACCEPTABLE} from './error.js'

export const urlLimit = (bytes = 4096) => {
  assert.ok(Number.isInteger(bytes) && bytes > 0 && bytes <= 2 ** 31 - 1, 'cfg: server.maxUrlBytes')
  return bytes
}

// Connection options are per hop. The proxy also builds its own request and representation.
const hop = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate',
  'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', '__proto__'])
const reserved = new Set([
  ...hop, 'host', 'expect', 'content-length', 'content-encoding', 'accept-encoding', 'range',
  'if-range', 'if-match', 'if-none-match', 'if-modified-since', 'if-unmodified-since'
])

export const headerList = value => {
  if (value === undefined || value === '*') return value
  assert.ok(Array.isArray(value) && value.every(name => typeof name === 'string' &&
    /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && name !== '*'), 'cfg: firewall.forwardHeaders')
  return value.map(name => name.toLowerCase())
}

const connectionOptions = ({connection}) => {
  if (!connection || connection === 'keep-alive' || connection === 'close') return
  return new Set(connection.toLowerCase().split(',').map(s => s.trim()))
}

export const matchesLength = (headers, size) =>
  headers['content-length'] === undefined || Number(headers['content-length']) === size

// The transport owns framing. Rewritten metadata also gets a new representation.
export const responseHeaders = (headers, metadata = false) => {
  const local = connectionOptions(headers)
  if (local?.has('content-encoding') || local?.has('content-length')) return
  const result = {}
  for (const key of Object.keys(headers)) {
    if (hop.has(key) || local?.has(key)) continue
    if (metadata && (key === 'content-encoding' || key === 'content-length')) continue
    result[key] = headers[key]
  }
  return result
}

export const clientAuth = headers => headers.authorization && !connectionOptions(headers)?.has('authorization')
  ? headers.authorization : undefined

const weights = value => {
  const q = new Map()
  for (const part of value.toLowerCase().split(',')) {
    const item = part.trim()
    if (!item) continue
    const match = /^([!#$%&'*+.^_`|~0-9a-z-]+)(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/.exec(item)
    if (!match) throw httpError(NOT_ACCEPTABLE)
    const [, name, weight = 1] = match
    q.set(name, Math.min(q.get(name) ?? 1, Number(weight)))
  }
  return q
}

// An unencoded response is acceptable unless explicitly excluded (RFC 9110 §12.5.3).
const identityAllowed = q => (q.get('identity') ?? q.get('*')) !== 0

export const acceptsGzip = value => {
  if (!value || value === '*') return false
  if (!value.includes(';')) return /(?:^|,)\s*gzip\s*(?:,|$)/i.test(value)
  const q = weights(value)
  const gzip = q.get('gzip') ?? q.get('*') ?? 0
  if (!gzip && !identityAllowed(q)) throw httpError(NOT_ACCEPTABLE)
  return gzip > 0 && gzip >= (q.get('identity') ?? 0)
}

// Prefer the original bytes, especially for already compressed .tgz files.
const identity = {value: 'identity'}
export const downloadEncoding = headers => {
  const value = headers['accept-encoding']
  if (!value?.includes(';')) return identity
  const q = weights(value)
  if (identityAllowed(q)) return identity
  if (![...q.values()].some(Boolean) || connectionOptions(headers)?.has('accept-encoding')) throw httpError(NOT_ACCEPTABLE)
  return {value, q}
}

export const matchesEncoding = ({q}, actual) => {
  if (!q) return !actual || actual.toLowerCase() === 'identity'
  if (!actual) return false
  return actual.toLowerCase().split(',').every(item => {
    const name = item.trim()
    return name && name !== 'identity' && name !== '*' && (q.get(name) ?? q.get('*')) > 0
  })
}

export const forward = (names, token) => {
  if (names === undefined) return handler => handler
  const allowed = names === '*' ? null : names
  return handler => (ctx, req, res, next) => {
    const forwarded = Object.create(null)
    const local = connectionOptions(req.headers)
    for (const key of allowed || Object.keys(req.headers).sort()) {
      if (!Object.prototype.hasOwnProperty.call(req.headers, key) || reserved.has(key) || local?.has(key)) continue
      if (token && key === 'authorization') continue
      forwarded[key] = req.headers[key]
    }
    return handler({...ctx, forwarded}, req, res, next)
  }
}
