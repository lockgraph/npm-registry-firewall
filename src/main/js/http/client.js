import http from 'node:http'
import https from 'node:https'
import {performance} from 'node:perf_hooks'
import { Buffer } from 'node:buffer'

import { gzip, gunzip } from '../zip.js'
import { makeDeferred, normalizePath, dropNullEntries, tryQueue } from '../util.js'
import { httpError, OK, FOUND, MULTIPLE_CHOICES, PERMANENT_REDIRECT, REQUEST_TIMEOUT, TEMPORARY_REDIRECT, upstreamError } from './error.js'
import { agentFor, checkCapacity, pending } from './agent.js'
import {bunFetch} from './pending.js'
import {matchesEncoding, matchesLength, responseHeaders} from './headers.js'
import { debugEnabled, log } from '../logger.js'
import { pushMetric } from '../metric.js'
import {defaults} from '../performance.js'

// Allow the parser to finish a body already in this read, but never wait for more.
const discard = res => {
  res.resume()
  queueMicrotask(() => { if (!res.complete) res.destroy() })
}

const requestHeaders = (ctx, opts, method, host, body) => {
  const {headers: _headers, authorization = opts.forwarded?.authorization, gzip: _gzip, pipe, packument} = opts
  if (packument || opts.streamTo) {
    const encoding = packument ? ctx.config?.packumentEncoding ?? 'gzip' : opts.download?.value ?? 'identity'
    const headers = {...opts.forwarded, host, connection: 'keep-alive', 'accept-encoding': encoding}
    if (authorization != null) headers.authorization = authorization
    return headers
  }
  const contentEncoding = _gzip && method === 'POST' ? 'gzip' : undefined
  const contentLength = !contentEncoding && body ? String(body.length) : undefined
  return dropNullEntries({
    connection: 'keep-alive',
    ...pipe?.req?.headers,
    ...opts.forwarded,
    ..._headers,
    host,
    authorization,
    'Content-Encoding': contentEncoding,
    'content-length': contentLength,
    'Accept-Encoding': opts.download?.value || (_gzip ? 'gzip' : '*')
  })
}

const validReply = (res, opts, length) => {
  const headers = res.headers
  const transfer = headers['transfer-encoding']
  if (transfer && transfer.toLowerCase() !== 'chunked') return false
  const encoding = headers['content-encoding']?.toLowerCase()
  if (opts.maxDecodedBytes && encoding && encoding !== 'identity' && encoding !== 'gzip') return false
  if (opts.download && !matchesEncoding(opts.download, encoding)) return false
  if (!opts.tarball && !opts.packument) return true
  return res.statusCode === OK && !headers['content-range'] && (length !== 0 || opts.method === 'HEAD')
}

// Only the audit and public request APIs need a decoded HTTP response object.
const decode = async (ctx, res, opts, buffer, {resolve, reject, fail}) => {
  const {maxDecodedBytes, method, skipUnzip} = opts
  try {
    res._buffer = buffer
    const unzip = method !== 'HEAD' && !skipUnzip && res.headers['content-encoding']?.toLowerCase() === 'gzip'
    res.buffer = unzip ? await gunzip(ctx, buffer, maxDecodedBytes) : buffer
    if (maxDecodedBytes && res.buffer.length > maxDecodedBytes) return fail('oversized')
    Object.defineProperty(res, 'body', {enumerable: true, get() { return this.buffer.toString('utf8') }})
    resolve(res)
  } catch (e) {
    if (maxDecodedBytes) return fail(e.code === 'ERR_BUFFER_TOO_LARGE' ? 'oversized' : 'invalid')
    reject(e)
  }
}

const closed = target => target?.destroyed || target?.writableEnded

const detach = (target, {abort, resume}) => {
  target.removeListener('close', abort)
  // A complete HTTP message can still have unread bytes holding the agent slot.
  if (resume) {
    target.removeListener('drain', resume)
    resume()
  }
}

const finish = (target, status, headers, buffer, request) => {
  detach(target, request)
  if (!closed(target)) {
    if (!target.headersSent) target.writeHead(status, headers)
    target.end(buffer)
  }
  request.resolve()
}

// Delay headers until the first valid chunk so early failures can still return 502.
const receive = (ctx, res, opts, request, timeout) => {
  const {resolve, fail, abort} = request
  const {streamTo: target, tarball, packument, download, maxDecodedBytes} = opts
  const limits = ctx.config?.performance || defaults
  const headers = download ? responseHeaders(res.headers) : res.headers
  if (!headers) return fail()
  const length = headers['content-length'] === undefined ? undefined : Number(headers['content-length'])
  let limit = download ? limits.proxyMaxBytes : opts.maxBytes
  if (maxDecodedBytes && headers['content-encoding']?.toLowerCase() !== 'gzip') limit = Math.min(limit || Infinity, maxDecodedBytes)
  if (limit && length > limit) return fail('oversized')
  if (!validReply(res, opts, length)) return fail()
  if (tarball) headers.vary = '*'

  const stream = target && (tarball || length === undefined || length > limits.proxyBufferBytes)
  const data = stream ? undefined : []
  const resume = () => {
    request.resume = undefined
    res.resume()
  }
  // Bun's fetch adapter stops the request timer at headers.
  let idle
  if (bunFetch && timeout) {
    idle = setTimeout(() => fail('idle'), timeout)
    res.once('close', () => clearTimeout(idle))
  }
  let size = 0
  res.on('data', chunk => {
    if (request.stopped) return
    idle?.refresh()
    size += chunk.length
    if (limit && size > limit) return fail('oversized')
    if (!stream) return data.push(chunk)
    if (closed(target)) return abort()
    try {
      if (!target.headersSent) target.writeHead(res.statusCode, headers)
      if (!target.write(chunk)) {
        res.pause()
        request.resume = resume
        target.once('drain', resume)
      }
    } catch { fail() }
  })
  res.on('end', () => {
    if (idle) clearTimeout(idle)
    if (request.stopped) return
    if (res.complete === false) return fail()
    if (opts.method !== 'HEAD' && (!matchesLength(headers, size) || tarball && !size)) return fail()
    try {
      const buffer = data && (data.length === 1 ? data[0] : Buffer.concat(data, size))
      if (data) data.length = 0
      if (target) return finish(target, res.statusCode, headers, buffer, request)
      if (packument) return resolve({buffer, headers})
      if (download) return resolve({statusCode: res.statusCode, buffer, headers})
      decode(ctx, res, opts, buffer, request)
    } catch { fail() }
  })
}

const redirect = (ctx, opts, {url, location}, redirects, {resolve, reject}) => {
  try {
    if (!redirects) throw new Error('Too many redirects')
    const target = new URL(location, url)
    if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error('Invalid redirect')
    const next = {...opts, url: target.href}
    if (target.origin !== new URL(url).origin) {
      delete next.forwarded
      delete next.authorization
      delete next.headers
    }
    sendRequest(ctx, next, redirects - 1).then(resolve, reject)
  } catch (error) {
    reject(opts.download ? upstreamError(ctx) : error)
  }
}

const destroyRequest = req => {
  // Deno can retry a reused socket when cancelled before response headers.
  if (process.versions.deno) req.reusedSocket = false
  req.destroy()
}

const track = (ctx, owner, request) => {
  const {promise, reject} = request
  const {round} = ctx
  const cancel = () => {
    request.stopped = true
    reject(httpError(REQUEST_TIMEOUT))
    if (request.dequeue) return request.dequeue()
    const req = request.req
    if (!req || req.res?.complete || req.destroyed) return
    // Node keeps destroyed requests in the agent queue until a socket frees up.
    const closed = round && !req.socket && new Promise(done => req.once('close', done))
    destroyRequest(req)
    return closed
  }
  // Shared reads have their own deadline. A single client disconnect must not cancel them.
  const deadline = !round && ctx.config?.server?.requestTimeout
  const timer = deadline && setTimeout(cancel, deadline)
  owner.pending.add(cancel)
  // Bun can emit request 'close' before the response body has finished.
  const done = () => {
    if (timer) clearTimeout(timer)
    owner.pending.delete(cancel)
  }
  promise.then(done, done)
}

// Keep only the best complete reply while higher-priority mirrors are pending.
export const readMirrors = async (ctx, res, registries, read) => {
  const active = []
  let best
  const cancelFrom = index => {
    while (active.length > index) {
      const upstream = active.pop()
      upstream.cancelled = true
      for (const stop of upstream.pending) stop()
    }
  }
  const cancel = () => cancelFrom(0)
  const attempt = async (registry, index) => {
    const upstream = {pending: new Set(), cancelled: ctx.upstream?.cancelled}
    active.push(upstream)
    const value = await read({...ctx, upstream}, registry)
    if (!upstream.cancelled) {
      best = value
      cancelFrom(index + 1)
    }
  }
  ctx.upstream?.pending.add(cancel)
  res?.once('close', cancel)
  try {
    await tryQueue(attempt, ...registries.map((r, i) => [r, i]))
    return best
  } finally {
    res?.removeListener('close', cancel)
    ctx.upstream?.pending.delete(cancel)
    cancel()
  }
}

const unbracket = hostname => hostname.startsWith('[') ? hostname.slice(1, -1) : hostname

export const sendRequest = async (ctx, opts, redirects = 10) => {
  const {url, method = 'GET', postData, data, body = postData || data, pipe, gzip: _gzip,
    timeout = ctx.config?.server?.upstreamIdleTimeout ?? 30_000} = opts
  const {streamTo} = opts
  if (closed(streamTo)) return
  const {protocol, host, hostname, port, pathname, search} = new URL(normalizePath(url))
  const isSecure = protocol === 'https:'
  const _body = body && (_gzip ? await gzip(ctx, Buffer.from(body)) : Buffer.from(body))
  const {round, upstream} = ctx
  if (round?.cancelled || upstream?.cancelled) throw httpError(REQUEST_TIMEOUT)
  const agent = agentFor(ctx, isSecure, host, pathname)
  const params = {
    protocol,
    method,
    host: unbracket(hostname),
    port: port || undefined,
    path: pathname + search,
    timeout,
    agent,
    headers: requestHeaders(ctx, opts, method, host, _body)
  }
  if (debugEnabled(ctx)) log(ctx, 'debug', 'HTTP >', method, url)

  const queue = agent?.[pending]
  if (!queue) checkCapacity(agent)
  const request = makeDeferred()
  request.started = performance.now()
  request.redirects = redirects
  if (streamTo) request.abort = () => {
    request.stopped = true
    detach(streamTo, request)
    if (request.dequeue) request.dequeue()
    else if (request.req && !request.req.res?.complete) destroyRequest(request.req)
    request.resolve()
  }
  const start = () => dispatch(ctx, opts, params, _body, request)
  if (!queue?.defer(params, request, start)) start()
  if (streamTo) streamTo.once('close', request.abort)
  const owner = round || (!streamTo && !pipe && upstream)
  if (owner) track(ctx, owner, request)
  return request.promise
}

const dispatch = (ctx, opts, params, body, request) => {
  const lib = params.protocol === 'https:' ? https : http
  const {streamTo, url, followRedirects, pipe} = opts
  const {method} = params
  const {abort, reject, started, redirects} = request
  const fail = reason => {
    if (request.stopped) return
    request.stopped = true
    if (streamTo) detach(streamTo, request)
    reject(upstreamError(ctx, reason))
    if (!req.res?.complete) destroyRequest(req)
  }
  request.fail = fail
  const req = request.req = lib.request(params, res => {
    res.req = req
    req.res = res
    res._latency = Math.round((performance.now() - started) * 1000) / 1000
    pushMetric('http-time', res._latency, ctx)
    if (debugEnabled(ctx)) log(ctx, 'debug', 'HTTP < latency', `${res._latency}ms`, method, url)

    const statusCode = res.statusCode
    const {location} = res.headers
    const failed = statusCode < OK || statusCode >= MULTIPLE_CHOICES
    if (failed) {
      request.stopped = true
      streamTo?.removeListener('close', abort)
    }

    if ([FOUND, PERMANENT_REDIRECT, TEMPORARY_REDIRECT].includes(statusCode) && followRedirects && location) {
      discard(res)
      request.release?.()
      return redirect(ctx, opts, {url, location}, redirects, request)
    }

    if (pipe) {
      pipe.res.writeHead(res.statusCode, res.headers)
      res.pipe(pipe.res, { end: true })
    }

    if (failed) {
      if (!pipe) discard(res)
      return reject(httpError(statusCode, {url, method}))
    }

    // Node 14 can report a truncated response through 'aborted' alone.
    const invalid = () => fail()
    res.on('aborted', invalid)
    res.on('error', invalid)
    receive(ctx, res, opts, request, params.timeout)
  })
  req.on('error', err => {
    if (!request.stopped && (ctx.upstream || opts.download || opts.packument)) fail()
    else reject(err)
    log(ctx, 'debug', 'HTTP REQ ERROR <', method, url, err)
  })
  req.on('timeout', () => fail('idle'))
  req.on('upgrade', (_, socket) => {
    socket.destroy()
    fail()
  })

  params.agent?.[pending]?.slots.track(params, request)
  if (pipe) pipe.req.on('error', reject).pipe(req)
  else req.end(body || undefined)
}
