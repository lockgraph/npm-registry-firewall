import {performance} from 'node:perf_hooks'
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

  const level = ctx.config?.log?.level
  const info = ctx.logger || (level !== 'warn' && level !== 'error')
  if (info) log(ctx, 'info', req.method, req.url)

  const end = res.end
  const startedAt = performance.now()
  // see http/client.js res.pipe(pipe.res, { end: true })
  res.end = once(function (...args) {
    const { statusCode } = res
    const isErr = statusCode < 200 || (statusCode >= 400 && statusCode !== 404)
    const delay = performance.now() - startedAt

    if (req.timed) pushMetric('response-time', Math.round(delay * 1000) / 1000, ctx)
    if (ctx.telemetry) {
      ctx.telemetry.responses++
      if (statusCode >= 500) ctx.telemetry.errors++
    }
    if (info || isErr) log(ctx, isErr ? 'error' : 'info', 'HTTP', statusCode, `${Math.round(delay)}ms`, req.method, req.url)

    return end.call(this, ...args)
  })
  next()
}
