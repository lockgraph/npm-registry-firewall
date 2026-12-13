import { genId, once } from '../util.js'
import { log } from '../logger.js'
import {pushMetric} from '../metric.js'

export const trace = (ctx, req, res, next) => {
  req.id = res.id = genId()

  ctx.logExtra = {
    ...ctx.logExtra,
    scope: 'request',
    traceId: req.id,
    clientIp: req.headers['x-forwarded-for'] || req.socket.remoteAddress
  }

  log(ctx, 'info', req.method, req.url)

  const end = res.end
  const startedAt = Date.now()
  // see http/client.js res.pipe(pipe.res, { end: true })
  res.end = once(function (...args) {
    const { statusCode } = res
    const isErr = statusCode < 200 || (statusCode >= 400 && statusCode !== 404)
    const delay  = Date.now() - startedAt

    if (req.timed) {
      pushMetric('response-time', delay)
    }
    log(ctx, isErr ? 'error' : 'info', 'HTTP', statusCode, `${delay}ms`, req.method, req.url)

    return end.call(this, ...args)
  })
  next()
}
