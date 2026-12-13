import { dirname } from 'node:path'
import { resolveFile } from './util.js'
import { getPipeline } from './firewall/engine/plugins.js'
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
  logger,
  plugins
} = {}) => {
  const file = typeof cfg === 'string' && resolveFile(cfg)
  const config = loadConfig(file || cfg)
  const dir = file ? dirname(file) : process.cwd()
  mixCtx({logger, config})

  const init = () => {
    const pipelines = new Map()
    const queue = createWarmupQueue()
    const cacheScope = createCacheScope(cache || config.cache)
    const router = createRouter([
      ctx({config, logger, cacheScope, pipelines}),
      timeout,
      trace,
      ['GET', config.server.healthcheck, healthcheck],
      ['GET', config.server.metrics, metrics],
      ...createRoutes(config, queue),
      notFound,
      errorBoundary,
    ], config.server.base)

    return {router, queue, cacheScope, pipelines}
  }

  let state = init()
  const server = createServer({...config.server, router: (req, res) => state.router(req, res)})

  return {
    server,
    config,
    get cache() { return state.cacheScope.cache },
    async start() {
      if (!state.router) state = init()
      const current = state
      try {
        await Promise.all(config.firewall.map(async ({rules}) => {
          current.pipelines.set(rules, await getPipeline(rules, plugins, dir))
        }))
      } catch (error) {
        await current.cacheScope.stop()
        current.router = null
        throw error
      }
      // stop() can run while a module is being imported.
      if (current.router) return server.start()
    },
    async stop() {
      state.queue.stop()
      closeAgents(config)
      const closing = state.cacheScope.stop()
      state.router = null
      if (server.listening) await server.stop()
      await closing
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
        '*',
        [
          /^\/((?:(@[a-z0-9._-]+)(?:%2[fF]|\/))?[a-z0-9._-]+)\/-\/([+.a-zA-Z0-9_-]+)\.tgz$/,
          ['name', 'org', 'archive']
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
          /^\/_check\/((?:(@[a-z0-9._-]+)(?:%2[fF]|\/))?[a-z0-9._-]+)\/(\d+\.\d+\.\d+(?:[-+][+.a-zA-Z0-9_-]+)?)\/?$/,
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
