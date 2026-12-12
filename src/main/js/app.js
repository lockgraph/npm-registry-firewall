import { closeAgents } from './http/agent.js'
import { createServer } from './http/server.js'
import { createRouter } from './http/router.js'
import { runInCtx, mixCtx } from './als.js'
import {
  ctx,
  healthcheck,
  errorBoundary,
  notFound,
  trace,
  proxy,
  timeout,
  firewall,
  advisory,
  metrics,
} from './mwares/index.js'
import { createWarmupQueue } from './firewall/warmup.js'
import { loadConfig } from './config.js'
import { createCacheScope } from './cache.js'

export { getCache, stopCache } from './cache.js'

export const _createApp = (cfg, {
  cache,
  logger
} = {}) => {
  const config = loadConfig(cfg)
  mixCtx({logger, config})

  const init = () => {
    const queue = createWarmupQueue()
    const cacheScope = createCacheScope(cache || config.cache)
    const router = createRouter([
      ctx({config, logger, cacheScope}),
      timeout,
      trace,
      ['GET', config.server.healthcheck, healthcheck],
      ['GET', config.server.metrics, metrics],
      ...createRoutes(config, queue),
      notFound,
      errorBoundary,
    ], config.server.base)

    return {router, queue, cacheScope}
  }

  let state = init()
  const server = createServer({...config.server, router: (req, res) => state.router(req, res)})

  return {
    server,
    config,
    get cache() { return state.cacheScope.cache },
    start() {
      if (!state.router) state = init()
      return server.start()
    },
    stop() {
      state.queue.stop()
      closeAgents(config)
      state.cacheScope.stop()
      state.router = null
      return server.stop()
    },
  }
}

export const createRoutes = (config, queue = createWarmupQueue()) =>
  config.firewall.map(({base, entrypoint, registry, token, rules}) => {
    const f = firewall({registry, rules, entrypoint, token, queue})
    const a = advisory({registry, rules, entrypoint, token})

    return createRouter([
      // tarball
      [
        'GET',
        [
          /^\/((?:(@[a-z0-9\-._]+)(?:%2[fF]|\/))?[a-z0-9\-._]+)\/-\/[a-z0-9\-._]+-(\d+\.\d+\.\d+(?:-[+\-.a-z0-9_]+)?)\.tgz$/,
          ['name', 'org', 'version']
        ],
        f
      ],
      // packument
      [
        '*',
        [
          /^\/((?:(@[a-z0-9\-._]+)(?:%2[fF]|\/))?[a-z0-9\-._]+)\/?$/,
          ['name', 'org']
        ],
        f
      ],
      // advisory
      [
        'GET',
        [
          /^\/_check\/((?:(@[a-z0-9\-._]+)(?:%2[fF]|\/))?[a-z0-9\-._]+)\/(\d+\.\d+\.\d+(?:-[+\-.a-z0-9_]+)?)\/?$/,
          ['name', 'org', 'version']
        ],
        a
      ],
      [
        'POST',
        [
          /^\/_check\/bulk\/?$/,
          []
        ],
        a
      ],
      proxy(registry),
      errorBoundary,
    ], base)
  })

export const createApp = (...args) => {
  let app
  runInCtx({}, () => app = _createApp(...args))
  return app
}
