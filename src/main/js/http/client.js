import http from 'node:http'
import https from 'node:https'
import {performance} from 'node:perf_hooks'
import { pipeline } from 'node:stream'
import { Buffer } from 'node:buffer'

import { gzip, gunzip } from '../zip.js'
import { makeDeferred, normalizePath, dropNullEntries, time } from '../util.js'
import { httpError, OK, FOUND, MULTIPLE_CHOICES, PERMANENT_REDIRECT, REQUEST_TIMEOUT, TEMPORARY_REDIRECT, BAD_GATEWAY } from './error.js'
import { agentFor, checkCapacity } from './agent.js'
import {matchesEncoding} from './headers.js'
import { log } from '../logger.js'
import { pushMetric } from '../metric.js'
import {defaults} from '../performance.js'

// Allow the parser to finish a body already in this read, but never wait for more.
const discard = res => {
  res.resume()
  queueMicrotask(() => { if (!res.complete) res.destroy() })
}

const requestHeaders = (ctx, opts, method, host, body) => {
  if (opts.streamTo) return {...opts.forwarded, host, connection: 'keep-alive', 'accept-encoding': opts.download?.value || 'identity'}
  const {headers: _headers, authorization = opts.forwarded?.authorization ?? null, gzip: _gzip, pipe, packument} = opts
  const contentEncoding = _gzip && method === 'POST' ? 'gzip' : undefined
  const acceptEncoding = packument ? (ctx.config?.packumentEncoding ?? 'gzip') : _gzip ? 'gzip' : '*'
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
    'Accept-Encoding': opts.download?.value || acceptEncoding
  })
}

// Always stream archives. Only ordinary pass-through responses can use the small buffer.
const forward = (ctx, res, {streamTo: target, tarball}, abort, {resolve, reject}) => {
  if (target.destroyed || target.writableEnded) {
    res.destroy()
    resolve()
    return true
  }
  const length = res.headers['content-length']
  const limit = ctx.config?.performance?.proxyBufferBytes ?? defaults.proxyBufferBytes
  if (!tarball && length !== undefined && Number(length) <= limit) return false
  target.removeListener('close', abort)
  target.writeHead(res.statusCode, res.headers)
  pipeline(res, target, err => err ? reject(err) : resolve())
  return true
}

const collect = (res, opts, reject) => {
  const data = []
  const {maxBytes, maxDecodedBytes} = opts
  const encoding = res.headers['content-encoding']
  const limit = maxDecodedBytes && (!encoding || encoding === 'identity')
    ? Math.min(maxBytes || Infinity, maxDecodedBytes) : maxBytes
  if (limit) {
    let size = 0
    const overflow = () => {
      data.length = 0
      reject(httpError(BAD_GATEWAY))
      res.destroy()
    }
    if (Number(res.headers['content-length']) > limit) return overflow()
    res.on('data', chunk => {
      size += chunk.length
      if (size > limit) return overflow()
      data.push(chunk)
    })
  } else res.on('data', chunk => data.push(chunk))
  return data
}

const redirect = (ctx, opts, {url, location}, redirects, {resolve, reject}) => {
  if (!redirects) return reject(new Error('Too many redirects'))
  try {
    const target = new URL(location, url)
    const next = {...opts, url: target.href}
    if (target.origin !== new URL(url).origin) {
      delete next.forwarded
      delete next.authorization
      delete next.headers
    }
    sendRequest(ctx, next, redirects - 1).then(resolve, reject)
  } catch (error) {
    reject(error)
  }
}

const track = (ctx, owner, req, {promise, reject}) => {
  const {round} = ctx
  const cancel = () => {
    reject(httpError(REQUEST_TIMEOUT))
    if (req.res?.complete || req.destroyed) return
    // Node keeps destroyed requests in the agent queue until a socket frees up.
    const closed = round && !req.socket && new Promise(done => req.once('close', done))
    req.destroy()
    return closed
  }
  // Shared reads have their own deadline. A single client disconnect must not cancel them.
  const deadline = !round && ctx.config.server.requestTimeout
  const timer = deadline && setTimeout(cancel, deadline)
  owner.pending.add(cancel)
  // Bun can emit request 'close' before the response body has finished.
  const done = () => {
    if (timer) clearTimeout(timer)
    owner.pending.delete(cancel)
  }
  promise.then(done, done)
}

export const sendRequest = async (ctx, opts, redirects = 10) => {
  const {url, method = 'GET', postData, data, body = postData || data, pipe, gzip: _gzip,
    skipUnzip, followRedirects, timeout = 30_000} = opts
  const {streamTo, packument} = opts
  const {protocol, host, hostname, port, pathname, search} = new URL(normalizePath(url))
  const isSecure = protocol === 'https:'
  const lib = isSecure ? https : http
  const _body = body && (_gzip ? await gzip(ctx, Buffer.from(body)) : Buffer.from(body))
  const {round, upstream} = ctx
  if (round?.cancelled || upstream?.cancelled) throw httpError(REQUEST_TIMEOUT)
  const agent = agentFor(ctx, isSecure)
  const params = {
    protocol,
    method,
    host: hostname.startsWith('[') ? hostname.slice(1, -1) : hostname,
    port: port || undefined,
    path: pathname + search,
    timeout,
    agent,
    headers: requestHeaders(ctx, opts, method, host, _body)
  }
  log(ctx, 'debug', 'HTTP >', method, url)

  const s = performance.now()
  const abort = () => req.destroy()
  checkCapacity(agent)
  const request = makeDeferred()
  const {promise, resolve, reject} = request
  const req = lib.request(params, res => {
    res.req = req
    req.res = res
    res._latency = Math.round((performance.now() - s) * 1000) / 1000
    pushMetric('http-time', res._latency, ctx)
    log(ctx, 'debug', 'HTTP < latency', `${res._latency}ms`, method, url)

    const statusCode = res.statusCode
    const {location} = res.headers
    const failed = statusCode < OK || statusCode >= MULTIPLE_CHOICES
    if (failed && streamTo) streamTo.removeListener('close', abort)

    if ([FOUND, PERMANENT_REDIRECT, TEMPORARY_REDIRECT].includes(statusCode) && followRedirects && location) {
      discard(res)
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

    if (opts.download && !matchesEncoding(opts.download, res.headers['content-encoding'])) {
      streamTo?.removeListener('close', abort)
      discard(res)
      return reject(httpError(BAD_GATEWAY))
    }
    if (opts.tarball) res.headers.vary = '*'
    if (streamTo && forward(ctx, res, opts, abort, request)) return

    res.on('error', err => {
      reject(httpError(statusCode, {url, method}))
      log(ctx, 'debug', 'HTTP RES ERROR <', statusCode, method, url, err)
    })
    const data = collect(res, opts, reject)
    if (!data) return
    res.on('end', async () => {
      try {
        const buffer = data.length === 1 ? data[0] : Buffer.concat(data)
        data.length = 0
        // Metadata readers decode separately. Retain only the bytes and response headers.
        if (packument) return resolve({buffer, headers: res.headers})
        if (streamTo) {
          streamTo.removeListener('close', abort)
          if (!streamTo.destroyed && !streamTo.writableEnded) streamTo.writeHead(statusCode, res.headers).end(buffer)
          return resolve()
        }
        res._buffer = buffer
        res.buffer = method !== 'HEAD' && res.headers['content-encoding'] === 'gzip' && !skipUnzip
          ? await time(ctx, gunzip, `unzip ${url}`, buffer)
          : buffer
        Object.defineProperty(res, 'body', {enumerable: true, get() { return this.buffer.toString('utf8') }})
        resolve(res)
      } catch (e) {
        reject(e)
      } finally {
        log(ctx, 'debug', 'HTTP <', statusCode, method, url)
      }
    })
  })
  req.on('error', err => {
    reject(err)
    log(ctx, 'debug', 'HTTP REQ ERROR <', method, url, err)
  })
  req.on('timeout', () => {
    req.destroy(httpError(REQUEST_TIMEOUT, {url, method}))
    log(ctx, 'debug', 'HTTP REQ TIMEOUT <', method, url)
  })

  if (streamTo) streamTo.once('close', abort)
  if (pipe) pipe.req.on('error', reject).pipe(req)
  else req.end(_body || undefined)

  const owner = round || (!streamTo && !pipe && upstream)
  if (owner) track(ctx, owner, req, request)
  return promise
}
