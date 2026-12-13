// Adapt the original JavaScript API once, outside the built-in server path.
import {getCtx, runInCtx} from './als.js'
import {createApp as appFor, createRoutes as routesFor} from './app.js'
import {createRouter as routerFor} from './http/router.js'
import {createServer as serverFor} from './http/server.js'
import {sendRequest} from './http/client.js'
import {checkPolicy} from './firewall/engine/api.js'
import * as middleware from './mwares/index.js'
import {createLogger as makeLogger, log, levels} from './logger.js'
import {getCache as cacheFor, stopCache as stop} from './cache.js'

export const createApp = (config, opts) => appFor(config, opts, runInCtx)
export const _createApp = createApp
export const getCache = opts => cacheFor(opts, getCtx())
export const stopCache = () => stop(getCtx())
export const createLogger = opts => makeLogger(opts, getCtx)
export const _logger = createLogger()
export const logger = {}
for (const level of levels) logger[level] = (...args) => log(getCtx(), level, ...args)

export const getConfig = () => getCtx().config
export const request = (opts, redirects = 10) => sendRequest(getCtx(), opts, redirects)
export const assertPolicy = (opts, policy) => checkPolicy(getCtx(), opts, policy)

export {ctx} from './mwares/ctx.js'

const adapt = fn => (req, res, next) => fn(getCtx(), req, res, next)
export const healthcheck = (req, res) => middleware.healthcheck(getCtx(), req, res)
export const notFound = adapt(middleware.notFound)
export const metrics = (req, res) => middleware.metrics(getCtx(), req, res)
export const trace = adapt(middleware.trace)
export const timeout = adapt(middleware.timeout)
export const errorBoundary = (err, req, res, next) => middleware.errorBoundary(getCtx(), err, req, res, next)
export const proxy = registry => adapt(middleware.proxy(registry))

const wrapQueue = queue => queue && {
  add: (ctx, key, task) => queue.add(key, () => runInCtx(ctx, task, ctx))
}
const wrapRecord = record => record && ((ctx, base, name) => record(base, name))
export const firewall = opts => adapt(middleware.firewall({
  ...opts, queue: wrapQueue(opts.queue), record: wrapRecord(opts.record)
}))
export const advisory = opts => adapt(middleware.advisory(opts))
export const createRoutes = (config, ...[queue, record]) =>
  routesFor(config, wrapQueue(queue), wrapRecord(record)).map(adapt)

export const createServer = ({router, ...options}) =>
  serverFor(getCtx(), {...options, router: (ctx, req, res) => router(req, res)})

export const createRouter = (routes, base = '/') => adapt(routerFor(routes.map(route => {
  const parts = Array.isArray(route) ? [...route] : [route]
  const fn = parts.pop()
  const handler = fn.length === 4
    ? (ctx, err, req, res, next) => fn(err, req, res, next)
    : (ctx, req, res, next) => fn(req, res, next)
  return [...parts, handler]
}), base))
