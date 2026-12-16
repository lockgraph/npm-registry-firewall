import {EventEmitter} from 'node:events'
import {STATUS_CODES, maxHeaderSize as nativeHeaderSize} from 'node:http'
import {Buffer} from 'node:buffer'
import {require, utf8} from '../util.js'
import {log} from '../logger.js'
import {defaults} from '../performance.js'
import {matchesLength} from './headers.js'

// µWS owns framing and the lifetime of the native response.
class Response extends EventEmitter {
  constructor(raw, head) {
    super()
    this.raw = raw
    this.head = head
    this.statusCode = 200
    raw.onAborted(() => {
      this.destroyed = true
      this.emit('close')
    })
  }

  writeHead(code, headers) {
    this.statusCode = code
    this.headers = headers
    return this
  }

  flush() {
    if (this.headersSent) return
    this.headersSent = true
    const code = this.statusCode
    if (code !== 200) this.raw.writeStatus(code + ' ' + STATUS_CODES[code])
    for (const key in this.headers) {
      const name = key.toLowerCase()
      if (name === 'content-length' || name === 'transfer-encoding' || name === 'connection' || name === 'date') continue
      const value = this.headers[key]
      if (Array.isArray(value)) {
        for (const item of value) this.raw.writeHeader(key, item)
      } else this.raw.writeHeader(key, String(value))
    }
  }

  write(chunk) {
    if (this.destroyed || this.writableEnded) return false
    let ok
    this.raw.cork(() => {
      this.flush()
      ok = this.raw.write(chunk)
    })
    if (!ok) this.raw.onWritable(() => {
      this.emit('drain')
      return true
    })
    return ok
  }

  end(data) {
    if (this.destroyed || this.writableEnded) return
    this.writableEnded = true
    this.raw.cork(() => {
      this.flush()
      if (this.head || this.statusCode === 304 || this.statusCode === 204) {
        const size = this.headers?.['content-length'] ?? this.headers?.['Content-Length']
        this.raw.endWithoutBody(size == null ? undefined : Number(size))
      } else this.raw.end(data, this.headers?.connection === 'close')
    })
    this.emit('finish')
    this.emit('close')
  }

  destroy() {
    if (!this.destroyed && !this.writableEnded) this.raw.close()
  }
}

// µWS retains native callbacks after close. Isolate them from the server and app.
const idle = [], limited = []
const combine = new Set(['connection', 'accept-encoding', 'content-length', 'transfer-encoding'])
const bind = (server, maxConnections) => {
  const route = {}
  if (maxConnections) {
    let active = 0
    server.filter((socket, delta) => {
      active += delta
      if (delta > 0 && active > route.limit) socket.close()
    })
  }
  server.any('/*', (raw, request) => {
    // Request data must be copied before the native callback returns.
    const headers = Object.create(null)
    let remaining = route.maxHeaderSize
    request.forEach((key, value) => {
      if (remaining < 0) return
      remaining -= Buffer.byteLength(key) + Buffer.byteLength(value)
      headers[key] = headers[key] !== undefined && combine.has(key) ? headers[key] + ',' + value : value
    })
    if (remaining < 0) return raw.writeStatus('431 Request Header Fields Too Large').end('', true)
    const query = request.getQuery()
    const method = request.getCaseSensitiveMethod()
    const req = {
      method, headers,
      url: request.getUrl() + (query ? '?' + query : ''),
      socket: {remoteAddress: Buffer.from(raw.getRemoteAddressAsText()).toString()},
      body: (limit = defaults.bulkMaxBytes) => new Promise((resolve, reject) => {
        raw.collectBody(limit, data => {
          if (!data || !matchesLength(headers, data.byteLength)) return reject()
          try { resolve(utf8.decode(data)) } catch (error) { reject(error) }
        })
      })
    }
    route.handle(req, new Response(raw, method === 'HEAD'))
  })
  return {server, route}
}

export const createUwsServer = (app, {host, port, secure, maxConnections, maxHeaderSize}, handle) => {
  // Reuse plain listeners up to peak concurrency. Never share TLS contexts.
  const pool = secure ? null : maxConnections ? limited : idle
  let uws, listener, address = null
  const close = () => {
    listener.server.close()
    listener.route.handle = null
    pool?.push(listener)
    listener = address = null
  }
  const prepare = () => {
    try {
      uws = require('uWebSockets.js')
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error
      throw Error('server.transport "uws" requires uWebSockets.js. Install it with npm install uNetworking/uWebSockets.js#v20.72.0')
    }
  }
  return {
    prepare,
    get listening() { return !!address },
    address: () => address,
    async start() {
      if (address) throw Error('Server is already listening')
      if (!uws) prepare()
      listener = pool?.pop() || bind(secure
        ? uws.SSLApp({key_file_name: secure.key, cert_file_name: secure.cert})
        : uws.App(), maxConnections)
      try {
        listener.server.listen(host, Number(port), uws.LIBUS_LISTEN_EXCLUSIVE_PORT, socket => {
          if (socket) address = {address: host, port: uws.us_socket_local_port(socket)}
        })
        if (!address) throw Error(`Cannot listen on ${host}:${port}`)
      } catch (error) {
        close()
        throw error
      }
      listener.route.maxHeaderSize = maxHeaderSize ?? nativeHeaderSize
      listener.route.limit = maxConnections
      listener.route.handle = handle
      log(app, 'info', `µWS listening on ${host}:${address.port}`)
    },
    async stop() {
      if (!address) return
      const {port} = address
      close()
      log(app, 'info', `µWS stopped on ${host}:${port}`)
    }
  }
}
