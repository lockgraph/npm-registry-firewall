import {httpError, REQUEST_TIMEOUT} from '../http/index.js'

export const timeout = (ctx, req, res, next) => {
  const t = ctx.config.server.requestTimeout
  if (!t) {
    return next()
  }

  const start = Date.now()
  let timer
  const drop = () => clearTimeout(timer)
  res.on('error', drop)
  next()
  // Cache hits can complete before dispatch returns.
  if (res.writableEnded || res.destroyed) return
  timer = setTimeout(() => {
    if (ctx.telemetry) ctx.telemetry.timeouts++
    next(httpError(REQUEST_TIMEOUT))
  }, t - (Date.now() - start))
  res.on('close', drop)
}
