import http from 'node:http'
import https from 'node:https'
import { pipeline } from 'node:stream'
import { Buffer } from 'node:buffer'
import zlib from 'node:zlib'

import { gzip, gunzip } from '../zip.js'
import { makeDeferred, normalizePath, dropNullEntries, time } from '../util.js'
import { httpError, OK, FOUND, MULTIPLE_CHOICES, PERMANENT_REDIRECT, REQUEST_TIMEOUT, TEMPORARY_REDIRECT } from './error.js'
import { getAgent } from './agent.js'
import { logger } from '../logger.js'
import { pushMetric } from '../metric.js'

export const request = async (opts, redirects = 10) => {
  const {url, headers: _headers, method = 'GET', postData, data, body = postData || data, pipe, gzip: _gzip, skipUnzip, followRedirects, timeout = 30_000, authorization = null} = opts
  const {streamTo} = opts
  const {protocol, host, hostname, port, pathname, search} = new URL(normalizePath(url))
  const isSecure = protocol === 'https:'
  const lib = isSecure ? https : http
  const agent = getAgent(isSecure)
  const {promise, resolve, reject} = makeDeferred()
  const _body = body && (_gzip ? await gzip(Buffer.from(body), {level: zlib.constants.Z_BEST_COMPRESSION}) : Buffer.from(body))
  const contentEncoding = _gzip && method === 'POST' ? 'gzip' : undefined
  const acceptEncoding = _gzip ? 'gzip' : '*'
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
  logger.debug('HTTP >', method, url)

  const s = Date.now()
  const abort = () => req.destroy()
  const req = lib.request(params, res => {
    if (streamTo) streamTo.removeListener('close', abort)
    res.req = req
    req.res = res
    res._latency = Date.now() - s
    pushMetric('http-time', res._latency)
    logger.debug('HTTP < latency', `${res._latency}ms`, method, url)

    const statusCode = res.statusCode
    const {location} = res.headers

    if ([FOUND, PERMANENT_REDIRECT, TEMPORARY_REDIRECT].includes(statusCode) && followRedirects && location) {
      res.resume()
      if (!redirects) return reject(new Error('Too many redirects'))
      try {
        return request({...opts, url: new URL(location, url).href}, redirects - 1).then(resolve, reject)
      } catch (e) {
        return reject(e)
      }
    }

    if (pipe) {
      pipe.res.writeHead(res.statusCode, res.headers)
      res.pipe(pipe.res, { end: true })
    }

    if (statusCode < OK || statusCode >= MULTIPLE_CHOICES) {
      if (!pipe) res.resume()
      return reject(httpError(statusCode, {url, method}))
    }

    if (streamTo) {
      if (streamTo.destroyed || streamTo.writableEnded) {
        res.destroy()
        return resolve()
      }
      // Small, known bodies fit in one write. Stream unknown or larger bodies with backpressure.
      const length = res.headers['content-length']
      if (length === undefined || Number(length) > 16 * 1024) {
        streamTo.writeHead(statusCode, res.headers)
        return pipeline(res, streamTo, err => err ? reject(err) : resolve())
      }
    }

    const data = []

    res.on('error', () => reject(httpError(statusCode, {url, method})))
    res.on('data', chunk => data.push(chunk))
    res.on('end', async () => {
      try {
        res._buffer = data.length === 1 ? data[0] : Buffer.concat(data)
        data.length = 0
        if (streamTo) {
          if (!streamTo.destroyed && !streamTo.writableEnded) streamTo.writeHead(statusCode, res.headers).end(res._buffer)
          return resolve()
        }
        res.buffer = method !== 'HEAD' && res.headers['content-encoding'] === 'gzip' && !skipUnzip
          ? await time(gunzip, `unzip ${url}`)(res._buffer)
          : res._buffer
        Object.defineProperty(res, 'body', {enumerable: true, get() { return this.buffer.toString('utf8') }})
        resolve(res)
      } catch (e) {
        reject(e)
      }
    })
    res.on('error', (err) => logger.debug('HTTP RES ERROR <', statusCode, method, url, err))
    res.on('end', () => logger.debug('HTTP <', statusCode, method, url))
  })
  req.on('error', reject)
  req.on('error', (err) => logger.debug('HTTP REQ ERROR <', method, url, err))
  req.on('timeout', () => req.destroy(httpError(REQUEST_TIMEOUT, {url, method})))
  req.on('timeout', () => logger.debug('HTTP REQ TIMEOUT <', method, url))

  if (streamTo) streamTo.once('close', abort)

  if (pipe) {
    pipe.req.on('error', reject)
    pipe.req.pipe(req, { end: true })//.pipe(pipe.res)

  } else {
    if (_body) {
      req.write(_body)
    }
    req.end()
  }

  return promise
}
