import { dirname } from 'node:path'
import { genId, resolveFile } from './util.js'
import { getPipeline } from './firewall/engine/plugins.js'
import { closeAgents } from './http/agent.js'
import { createServer, limitBody } from './http/server.js'
import { forward } from './http/headers.js'
import { createRouter } from './http/router.js'
import {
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
import { createPopularity } from './firewall/popularity.js'
import { createStartup } from './firewall/startup.js'
import { createAuditQueue } from './firewall/plugins/audit.js'
import { createWarmupQueue } from './firewall/warmup.js'
import { loadConfig } from './config.js'
import { createCacheScope } from './cache.js'
import { createInflater } from './zip.js'
import { createSnapshot } from './mwares/metrics.js'
import { createTuning } from './performance.js'

const queueFor = ({performance}) => createWarmupQueue(
  performance?.prefetchConcurrency, performance?.prefetchQueueSize, performance?.backgroundConcurrency
)

export const createApp = (cfg, {
  cache,
  popularity,
  logger,
  plugins
} = {}, runExtension) => {
  const file = typeof cfg === 'string' && resolveFile(cfg)
  const config = loadConfig(file || cfg)
  const dir = file ? dirname(file) : process.cwd()

  const app = {config, logger, runExtension, logExtra: {appId: genId(), scope: 'app'}}
  const init = () => {
    const pipelines = new Map()
    const queue = queueFor(config)
    const ranking = createPopularity(config, popularity, app)
    const startup = createStartup(config, ranking, queue)
    const cacheScope = createCacheScope(cache || config.cache, app)
    const auditQueue = createAuditQueue(config.performance)
    const inflater = createInflater(config.performance)
    const upstream = {pending: new Set()}
    Object.assign(app, {cacheScope, pipelines, auditQueue, inflater, upstream})
    const tuning = createTuning(app, queue)
    const snapshot = createSnapshot(app, queue, startup, tuning.status)
    const ready = (ctx, req, res) => startup && !startup.ready ? res.json({status: 'warming'}, 503) : healthcheck(ctx, req, res)
    const router = createRouter([
      timeout,
      limitBody,
      ...(snapshot ? [snapshot.route] : []),
      trace,
      ['GET', config.server.healthcheck, healthcheck],
      ['GET', config.server.metrics, metrics],
      ['GET', config.server.ready, ready],
      ...createRoutes(config, queue, ranking?.record),
      notFound,
      errorBoundary,
    ], config.server.base, res => res.writeHead(404).end())

    const stopWork = () => {
      tuning.stop()
      snapshot?.stop()
      startup?.stop()
      queue.stop()
      auditQueue.stop()
      inflater?.stop()
      upstream.cancelled = true
      for (const cancel of upstream.pending) cancel()
      upstream.pending.clear()
      closeAgents(config)
      return Promise.all([cacheScope.stop(), ranking?.stop()])
    }
    return {router, cacheScope, pipelines, startup, ranking, snapshot, tuning, stopWork}
  }

  // Validate TLS before allocating cache timers.
  const server = createServer(app, {
    ...config.server,
    router: (ctx, req, res) => state.router(ctx, req, res)
  })
  let state = init()

  return {
    server,
    config,
    get popularity() {
      const ranking = state.ranking
      return ranking && {top: (base, n) => ranking.top(app, base, n)}
    },
    get caches() { return state.cacheScope.caches },
    get cache() { return state.cacheScope.cache },
    tune(patch) {
      if (!state.router || !server.listening) throw Error('Cannot tune a stopped app')
      return state.tuning.update(patch)
    },
    async start() {
      if (server.listening) return server.start()
      if (!state.router) state = init()
      const current = state
      try {
        server.prepare?.()
        const {rangeCacheSize, configured} = current.cacheScope.semver
        const options = {plugins, dir, ranges: rangeCacheSize && configured, regexp: config.regexp}
        await Promise.all(config.firewall.map(async ({rules}) => {
          current.pipelines.set(rules, await getPipeline(rules, options))
        }))
        if (current.router && current.startup) await current.startup.start({...app})
        // stop() can run while a module is being imported.
        if (current.router) {
          current.snapshot?.start()
          await server.start()
        }
      } catch (error) {
        current.router = null
        await current.stopWork()
        throw error
      }
    },
    async stop() {
      const closing = state.stopWork()
      state.router = null
      if (server.listening) await server.stop()
      await closing
    },
  }
}

export const createRoutes = (config, queue = queueFor(config), record) =>
  config.firewall.map(({base, entrypoint, registry, token, rules, forwardHeaders, proxyTarballs}) => {
    const wrap = forward(forwardHeaders, token)
    const f = firewall({base, record, registry, rules, entrypoint, token, queue, proxyTarballs})
    const a = advisory({registry, rules, entrypoint, token})

    return createRouter([
      // Package metadata or tarball
      [
        '*',
        [
          /^\/((?:(@[a-z0-9._-]+)(?:%2[fF]|\/))?[a-z0-9._-]+)(?:\/-\/([+.a-zA-Z0-9_-]+)\.tgz)?\/?(?:\?.*)?$/,
          ['name', 'org', 'archive']
        ],
        wrap(f)
      ],
      // advisory
      [
        'GET',
        [
          /^\/_check\/((?:(@[a-z0-9._-]+)(?:%2[fF]|\/))?[a-z0-9._-]+)\/(\d+\.\d+\.\d+(?:[-+][+.a-zA-Z0-9_-]+)?)\/?(?:\?.*)?$/,
          ['name', 'org', 'version']
        ],
        wrap(a)
      ],
      [
        'POST',
        [
          /^\/_check\/bulk\/?(?:\?.*)?$/,
          []
        ],
        wrap(a)
      ],
      wrap(proxy(registry)),
      errorBoundary,
    ], base)
  })
