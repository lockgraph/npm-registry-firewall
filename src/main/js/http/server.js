import http from 'node:http'
import https from 'node:https'
import {createSecureContext} from 'node:tls'
import { once } from 'node:events'
import { Buffer } from 'node:buffer'
import { TextDecoder } from 'node:util'

import {defaults} from '../performance.js'
import { utf8 } from '../util.js'
import { INTERNAL_SERVER_ERROR, BAD_REQUEST, statusMessages, httpError } from './error.js'
import { log } from '../logger.js'
import { createUwsServer } from './uws.js'
import {matchesLength, urlLimit} from './headers.js'

const trackConnections = (server, bun, limit) => {
  const sockets = new Set()
  if (bun) {
    // Bun reports a connection at the first request and can omit socket 'close'.
    if (limit) server.on('connection', socket => {
      if (sockets.size >= limit) {
        for (const ref of sockets) if (!ref.deref()?.address()) sockets.delete(ref)
        if (sockets.size >= limit) return socket.destroy()
      }
      sockets.add(new WeakRef(socket))
    })
    return () => {
      sockets.clear()
      server.closeAllConnections()
    }
  }
  if (limit) server.maxConnections = limit
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  return () => {
    for (const socket of sockets) socket.destroy()
    sockets.clear()
    return new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()))
  }
}

const sendJson = function(data, code = 200) {
  const body = JSON.stringify(data)
  this.writeHead(code, {
    'Content-Type': 'application/json',
    'Connection': 'keep-alive',
    'Content-Length': Buffer.byteLength(body),
  })
    .end(body)
}

const getBody = function(limit = defaults.bulkMaxBytes) {
  const length = Number(this.headers['content-length'])
  let decoder, size = 0, body = ''
  return new Promise((resolve, reject) => {
    const invalid = () => {
      body = ''
      this.removeListener('data', append)
      this.resume()
      reject(httpError(BAD_REQUEST))
    }
    const append = chunk => {
      size += chunk.length
      if (size > limit || size > length) return invalid()
      try {
        // A complete, fixed-length body needs no streaming state.
        if (chunk.length === length) body = utf8.decode(chunk)
        else {
          if (!decoder) decoder = new TextDecoder('utf-8', {fatal: true})
          body += decoder.decode(chunk, {stream: true})
        }
      } catch {
        invalid()
      }
    }
    this.once('error', reject)
    if (length > limit) return invalid()
    this.on('data', append).once('end', () => {
      this.removeListener('data', append)
      if (!matchesLength(this.headers, size)) return reject(httpError(BAD_REQUEST))
      try { resolve(decoder ? body + decoder.decode() : body) } catch (error) { reject(error) }
    })
  })
}
const getJson = async function(limit) {
  try {
    const body = await this.body(limit)
    return JSON.parse(body)
  } catch {
    throw httpError(BAD_REQUEST)
  }
}

const rejectBody = res => {
  if (!res.destroyed && !res.writableEnded) res.writeHead(BAD_REQUEST, {connection: 'close'}).end()
}

// Finish bounded uploads under the request timer before starting registry work.
export const limitBody = (ctx, req, res, next) => {
  const {headers} = req
  const length = headers['content-length']
  const transfer = headers['transfer-encoding']
  if (!transfer && (length === undefined || length === '0')) return next()
  const limit = ctx.config.performance.bulkMaxBytes || defaults.bulkMaxBytes
  if (length !== undefined && (!/^\d+$/.test(length) || length > limit)) return rejectBody(res)
  if (transfer && (length !== undefined || transfer.toLowerCase() !== 'chunked')) return rejectBody(res)
  return req.body(limit).then(body => {
    if (res.destroyed || res.writableEnded) return
    req.body = () => body
    return next()
  }, () => rejectBody(res))
}

const fail = (ctx, res, err) => {
  const code = err?.res?.statusCode || INTERNAL_SERVER_ERROR
  if (res.headersSent) res.destroy()
  else res.writeHead(code).end(err?.res?.statusMessage || statusMessages[INTERNAL_SERVER_ERROR])
  log(ctx, 'error', err)
}

export const createServer = (app, config) => {
  const {host, port, secure, router, keepAliveTimeout, headersTimeout, requestTimeout} = config
  const maxUrlBytes = urlLimit(config.maxUrlBytes)
  const entrypoint = `${secure ? 'https' : 'http'}://${host}:${port}`
  // Only Bun's original HTTP server lacks connection tracking.
  const bun = process.versions.bun && !http.Server.prototype.getConnections && config.transport !== 'uws'
  const handle = (req, res) => {
    if (bun && req.socket.destroyed) return
    // Node exposes request-target bytes as Latin-1. µWS decodes UTF-8.
    const size = config.transport === 'uws' ? Buffer.byteLength(req.url) : req.url.length
    if (size > maxUrlBytes) return res.writeHead(414, {connection: 'close'}).end()
    const ctx = {...app}
    // Bun signals a disconnect on the request but can leave the response open.
    if (bun) req.once('aborted', () => res.destroy())
    if (!req.body) req.body = getBody
    req.json = getJson
    res.json = sendJson
    try {
      const result = router(ctx, req, res)
      if (result && typeof result.then === 'function') result.catch(err => fail(ctx, res, err))
    } catch (err) {
      fail(ctx, res, err)
    }
  }
  if (config.transport === 'uws') return createUwsServer(app, config, handle)

  const lib = secure ? https : http
  // Some Bun versions defer TLS validation until listen(), after app timers start.
  if (process.versions.bun && secure) createSecureContext(secure)
  const server = lib.createServer({maxHeaderSize: config.maxHeaderSize, ...secure}, handle)
  const close = trackConnections(server, bun, config.maxConnections)
  server.keepAliveTimeout = keepAliveTimeout
  server.headersTimeout = headersTimeout
  server.timeout = Math.min(requestTimeout * 2, 2 ** 31 - 1)

  const start = async () => {
    if (bun && server.listening) throw Error('Server is already listening')
    if (bun) server.off('request', handle).prependListener('request', handle)
    try {
      server.listen(port, host)
      await once(server, 'listening')
    } catch (error) {
      if (bun) server.off('request', handle)
      throw error
    }
    log(app, 'info', `npm-registry-firewall is ready for connections: ${entrypoint}`)
  }

  const stop = async () => {
    if (bun) server.off('request', handle)
    await close()
    log(app, 'info', `npm-registry-firewall has been stopped: ${entrypoint}`)
  }

  if (!bun) return Object.assign(server, {start, stop})

  // Bun can retain closed HTTP servers. Keep app closures off the native server.
  return new Proxy(server, {
    get: (target, key) => key === 'start' ? start : key === 'stop' ? stop : target[key]
  })
}
