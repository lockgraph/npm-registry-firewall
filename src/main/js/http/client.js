import http from 'node:http'
import https from 'node:https'
import {performance} from 'node:perf_hooks'
import { pipeline } from 'node:stream'
import { Buffer } from 'node:buffer'

import { gzip, gunzip } from '../zip.js'
import { makeDeferred, normalizePath, dropNullEntries, time } from '../util.js'
import { httpError, OK, FOUND, MULTIPLE_CHOICES, PERMANENT_REDIRECT, REQUEST_TIMEOUT, TEMPORARY_REDIRECT, BAD_GATEWAY } from './error.js'
import { agentFor, checkCapacity } from './agent.js'
import { log } from '../logger.js'
import { pushMetric } from '../metric.js'
import {defaults} from '../performance.js'

// Allow the parser to finish a body already in this read, but never wait for more.
const discard = res => {
  res.resume()
  queueMicrotask(() => { if (!res.complete) res.destroy() })
}

export const sendRequest = async (ctx, opts, redirects = 10) => {
  const {url, headers: _headers, method = 'GET', postData, data, body = postData || data, pipe, gzip: _gzip, skipUnzip, followRedirects, timeout = 30_000, authorization = null} = opts
  const {streamTo, packument} = opts
  const {protocol, host, hostname, port, pathname, search} = new URL(normalizePath(url))
  const isSecure = protocol === 'https:'
  const lib = isSecure ? https : http
  const _body = body && (_gzip ? await gzip(ctx, Buffer.from(body)) : Buffer.from(body))
  const {round, upstream} = ctx
  if (round?.cancelled || upstream?.cancelled) throw httpError(REQUEST_TIMEOUT)
  const agent = agentFor(ctx, isSecure)
  const contentEncoding = _gzip && method === 'POST' ? 'gzip' : undefined
  const acceptEncoding = packument ? (ctx.config?.packumentEncoding ?? 'gzip') : _gzip ? 'gzip' : '*'
  const contentLength = !contentEncoding && body ? '' + Buffer.byteLength(_body) + '' : undefined
  const headers = streamTo ? {host, connection: 'keep-alive', 'accept-encoding': 'identity'} : dropNullEntries({
    connection: 'keep-alive',
    ...pipe?.req?.headers,
    ..._headers,
    host,
    authorization,
    'Content-Encoding': contentEncoding,
    'content-length': contentLength,
    'Accept-Encoding': acceptEncoding
  })
  const params = {
    protocol,
    method,
    host: hostname.startsWith('[') ? hostname.slice(1, -1) : hostname,
    port: port || undefined,
    path: pathname + search,
    timeout,
    agent,
    headers
  }
  log(ctx, 'debug', 'HTTP >', method, url)

  const s = performance.now()
  const abort = () => req.destroy()
  checkCapacity(agent)
  const {promise, resolve, reject} = makeDeferred()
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
      if (!redirects) return reject(new Error('Too many redirects'))
      try {
        return sendRequest(ctx, {...opts, url: new URL(location, url).href}, redirects - 1).then(resolve, reject)
      } catch (e) {
        return reject(e)
      }
    }

    if (pipe) {
      pipe.res.writeHead(res.statusCode, res.headers)
      res.pipe(pipe.res, { end: true })
    }

    if (failed) {
      if (!pipe) discard(res)
      return reject(httpError(statusCode, {url, method}))
    }

    if (streamTo) {
      if (streamTo.destroyed || streamTo.writableEnded) {
        res.destroy()
        return resolve()
      }
      // Small, known bodies fit in one write. Stream unknown or larger bodies with backpressure.
      const length = res.headers['content-length']
      if (length === undefined || Number(length) > (ctx.config?.performance?.proxyBufferBytes ?? defaults.proxyBufferBytes)) {
        streamTo.removeListener('close', abort)
        streamTo.writeHead(statusCode, res.headers)
        return pipeline(res, streamTo, err => err ? reject(err) : resolve())
      }
    }

    const data = []
    const {maxBytes, maxDecodedBytes} = opts
    const encoding = res.headers['content-encoding']
    const limit = maxDecodedBytes && (!encoding || encoding === 'identity')
      ? Math.min(maxBytes || Infinity, maxDecodedBytes) : maxBytes
    res.on('error', err => {
      reject(httpError(statusCode, {url, method}))
      log(ctx, 'debug', 'HTTP RES ERROR <', statusCode, method, url, err)
    })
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
  if (owner) {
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
  return promise
}
