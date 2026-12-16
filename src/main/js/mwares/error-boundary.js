import {Buffer} from 'node:buffer'
import {INTERNAL_SERVER_ERROR, REQUEST_TIMEOUT, statusMessages} from '../http/index.js'
import {log} from '../logger.js'

export const errorBoundary = (ctx, err, req, res, next) => {
  if (res.destroyed || res.writableEnded) return
  const code = err.statusCode || INTERNAL_SERVER_ERROR
  if (res.headersSent) {
    log(ctx, 'error', 'Interrupted response', code, err.upstream || err.statusMessage)
    return res.destroy()
  }
  const _message = err.statusMessage || err.message || statusMessages[code] || statusMessages[INTERNAL_SERVER_ERROR]
  const message = Object.values(statusMessages).includes(_message) ? _message : statusMessages[INTERNAL_SERVER_ERROR]

  if (err.upstream) log(ctx, 'error', 'Registry response', code, err.upstream)
  else if (!err.statusCode || err.statusCode >= INTERNAL_SERVER_ERROR) {
    log(ctx, 'error', err.stack || err)
  }

  res.statusCode = code
  res.statusMessage = message
  res.writeHead(code, {
    'Content-Type': 'text/plain',
    'Connection': code === REQUEST_TIMEOUT ? 'close' : 'keep-alive',
    'Content-Length': Buffer.byteLength(message),
  })
    .end(message)
}
