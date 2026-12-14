import http from 'node:http'
import https from 'node:https'
import { Buffer } from 'node:buffer'
import { StringDecoder } from 'node:string_decoder'

import { makeDeferred } from '../util.js'
import { INTERNAL_SERVER_ERROR, BAD_REQUEST, statusMessages, httpError } from './error.js'
import { log } from '../logger.js'
import { createUwsServer } from './uws.js'

const createSocketPool = () => {
  const sockets = new Set()
  return {
    add(socket) {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
    },
    destroyAll() {
      for (const socket of sockets.values()) {
        socket.destroy()
      }
    }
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

const getBody = async function(limit = Infinity) {
  const decoder = new StringDecoder()
  let size = 0, body = ''
  await new Promise((resolve, reject) => {
    const overflow = () => {
      body = ''
      this.removeListener('data', append)
      this.resume()
      reject(Error('Body too large'))
    }
    const append = chunk => {
      size += chunk.length
      if (size > limit) return overflow()
      try {
        body += decoder.write(chunk)
      } catch {
        overflow() // The decoded string can also exceed the runtime limit.
      }
    }
    this.once('error', reject)
    if (Number(this.headers['content-length']) > limit) return overflow()
    this.on('data', append).once('end', resolve)
  })
  // The request and its listeners can outlive the parsed JSON.
  const text = body
  body = ''
  return text + decoder.end()
}
const getJson = async function(limit) {
  try {
    const body = await this.body(limit)
    return JSON.parse(body)
  } catch {
    throw httpError(BAD_REQUEST)
  }
}

const fail = (ctx, res, err) => {
  const code = err?.res?.statusCode || INTERNAL_SERVER_ERROR
  if (res.headersSent) res.destroy()
  else res.writeHead(code).end(err?.res?.statusMessage || statusMessages[INTERNAL_SERVER_ERROR])
  log(ctx, 'error', err)
}

export const createServer = (app, config) => {
  const {host, port, secure, router, keepAliveTimeout, headersTimeout, requestTimeout} = config
  const entrypoint = `${secure ? 'https' : 'http'}://${host}:${port}`
  const handle = (req, res) => {
    const ctx = {...app}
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
  const sockets = createSocketPool()
  const server = lib.createServer({...secure}, handle)
  if (config.maxConnections) server.maxConnections = config.maxConnections
  server.keepAliveTimeout = keepAliveTimeout
  server.headersTimeout = headersTimeout
  server.timeout = requestTimeout * 2 // Final bastion

  server.on('connection', socket => sockets.add(socket))

  server.start = async () => {
    const {promise, resolve, reject} = makeDeferred()
    server.listen(port, host, (err) => {
      if (err) {
        return reject(err)
      }
      resolve()
      log(app, 'info', `npm-registry-firewall is ready for connections: ${entrypoint}`)
    })

    return promise
  }

  server.stop = async () => {
    const {promise, resolve, reject} = makeDeferred()

    sockets.destroyAll()
    server.close((err) => {
      if (err) {
        return reject(err)
      }

      log(app, 'info', `npm-registry-firewall has been stopped: ${entrypoint}`)
      resolve()
    })

    return promise
  }

  return server
}
