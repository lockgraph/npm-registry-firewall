import http from 'node:http'
import https from 'node:https'
import { Buffer } from 'node:buffer'

import { makeDeferred } from '../util.js'
import { INTERNAL_SERVER_ERROR, BAD_REQUEST, statusMessages, httpError } from './error.js'
import { logger } from '../logger.js'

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
  const buffer = Buffer.from(JSON.stringify(data))
  this.writeHead(code, {
    'Content-Type': 'application/json',
    'Connection': 'keep-alive',
    'Content-Length': buffer.length,
  })
    .end(buffer)
}

const getBody = function() {
  return new Promise((resolve, reject) => {
    const body = []
    this
      .once('error', reject)
      .on('data', chunk => {
        body.push(chunk)
      })
      .on('end', () => {
        resolve(Buffer.concat(body).toString())
      })
  })
}
const getJson = async function() {
  try {
    const body = await this.body()
    return JSON.parse(body)
  } catch {
    throw httpError(BAD_REQUEST)
  }
}

const fail = (res, err) => {
  const code = err?.res?.statusCode || INTERNAL_SERVER_ERROR
  if (res.headersSent) res.destroy()
  else res.writeHead(code).end(err?.res?.statusMessage || statusMessages[INTERNAL_SERVER_ERROR])
  logger.error(err)
}

export const createServer = ({host, port, secure, router, keepAliveTimeout, headersTimeout, requestTimeout }) => {
  const entrypoint = `${secure ? 'https' : 'http'}://${host}:${port}`
  const lib = secure ? https : http
  const options = {...secure}
  const sockets = createSocketPool()
  const server = lib.createServer(options, (req, res) => {
    req.body = getBody
    req.json = getJson
    res.json = sendJson
    try {
      const result = router(req, res)
      if (result && typeof result.then === 'function') result.catch(err => fail(res, err))
    } catch (err) {
      fail(res, err)
    }
  })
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
      logger.info(`npm-registry-firewall is ready for connections: ${entrypoint}`)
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

      logger.info(`npm-registry-firewall has been stopped: ${entrypoint}`)
      resolve()
    })

    return promise
  }

  return server
}
