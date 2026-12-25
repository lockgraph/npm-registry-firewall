import {strict as assert} from 'node:assert'
import fs from 'node:fs'
import {maxHeaderSize as defaultHeaderSize} from 'node:http'

import {isSplitCache} from './cache.js'
import {headerList, urlLimit} from './http/headers.js'
import {poolOptions} from './http/pool-options.js'
import {localTLS} from './http/local-tls.js'
import {performanceOptions} from './performance.js'
import {asArray, genId, load, normalizePath, mergeDeep} from './util.js'
import {checkPattern, checkPatterns, expandRule, normalizeFilters, pluginList, regexpMode} from './firewall/engine/rules.js'

const populateExtra = (target, normalize) => {
  const preset = target.extends || target.preset
  const res = preset
    ? mergeDeep({}, ...asArray(preset).map(load), target)
    : target

  return {...(normalize ? normalize(res) : res), _raw: {...target}}
}

const store = opts => !opts || typeof opts.get === 'function' ? opts || null : {
  name: opts.name || genId(),
  dir: opts.dir,
  limit: opts.limit,
  memoryLimit: opts.memoryLimit,
  ttl: opts.ttl * 60_000,
  evictionTimeout: (opts.evictionTimeout || opts.ttl) * 60_000
}

const warmupOptions = config => {
  const startup = !!config.warmup && typeof config.warmup === 'object'
  const {warmupLimit = 128} = config
  assert.ok(Number.isSafeInteger(warmupLimit) && warmupLimit >= 0, 'cfg: warmupLimit must be a nonnegative integer')
  const warmup = startup ? config.warmup
    : config.warmup === true || config.warmup === undefined ? Infinity : config.warmup | 0
  const prefetch = {depth: startup ? 0 : warmup, limit: warmupLimit}
  if (config.prefetch !== undefined) {
    const opts = config.prefetch
    assert.ok(typeof opts === 'boolean' || opts && typeof opts === 'object' && !Array.isArray(opts), 'cfg: prefetch')
    const {depth = opts ? 1 : 0, limit = warmupLimit} = opts
    assert.ok(Number.isSafeInteger(depth) && depth >= 0, 'cfg: prefetch.depth')
    assert.ok(Number.isSafeInteger(limit) && limit >= 0, 'cfg: prefetch.limit')
    Object.assign(prefetch, {depth, limit})
  }
  return {startup, warmup, warmupLimit, prefetch}
}

const populate = config => {
  const regexp = regexpMode(config.regexp)
  const zlib = config.zlib || 'node:zlib'
  const {packumentEncoding = 'gzip'} = config
  assert.ok(packumentEncoding === 'gzip' || packumentEncoding === 'identity', 'cfg: packumentEncoding')
  const {startup, warmup, warmupLimit, prefetch} = warmupOptions(config)
  const agent = poolOptions(config.agent)
  const cache = isSplitCache(config.cache)
    ? {packument: store(config.cache.packument), audit: store(config.cache.audit)}
    : store(config.cache)
  const log = config.log || {
    log: {
      level: 'info'
    }
  }
  const server = (({
    transport = 'node',
    maxConnections,
    maxUrlBytes,
    maxHeaderSize = defaultHeaderSize,
    host = '127.0.0.1',
    port = 8080,
    base = '/',
    healthcheck = '/healthcheck',
    ready = startup ? '/ready' : null,
    metrics = '/metrics',
    metricsInterval = 1000,
    secure: _secure,
    entrypoint = `${_secure ? 'https' : 'http'}://${host}:${port}`,
    keepAliveTimeout = 61_000,
    headersTimeout = 62_000,
    requestTimeout = 30_000,
    upstreamIdleTimeout = 30_000
  }) => {
    assert.ok(transport === 'node' || transport === 'uws', 'cfg: server.transport must be "node" or "uws"')
    assert.ok(Number.isInteger(requestTimeout) && requestTimeout >= 0 && requestTimeout <= 2 ** 31 - 1, 'cfg: server.requestTimeout')
    for (const [key, value] of Object.entries({metricsInterval, maxHeaderSize, upstreamIdleTimeout})) {
      assert.ok(Number.isInteger(value) && value > 0 && value <= 2 ** 31 - 1, 'cfg: server.' + key)
    }
    assert.ok(maxConnections === undefined || Number.isSafeInteger(maxConnections) && maxConnections > 0, 'cfg: server.maxConnections')
    let secure = _secure === true ? localTLS(host) : _secure || null
    if (transport === 'uws') {
      assert.ok(Number.isInteger(+port) && +port >= 0 && +port <= 65535, 'cfg: server.port')
      assert.ok(!secure || secure.key && secure.cert, 'cfg: server.secure requires key and cert')
    } else if (secure) {
      secure = {
        key: fs.readFileSync(secure.key, 'utf8'),
        cert: fs.readFileSync(secure.cert, 'utf8'),
      }
    }

    return {
      transport,
      maxConnections,
      maxUrlBytes: urlLimit(maxUrlBytes),
      maxHeaderSize,
      secure,
      host,
      port,
      base,
      entrypoint,
      metrics,
      metricsInterval,
      healthcheck,
      ready,
      requestTimeout,
      upstreamIdleTimeout,
      headersTimeout,
      keepAliveTimeout,
    }
  })(populateExtra(config.server))

  for (const key of ['healthcheck', 'ready', 'metrics']) {
    checkPattern(asArray(server[key])[0], regexp, 'server.' + key)
  }

  const firewall = Object.entries(config.firewall)
    .map(([base, f]) => ({...populateExtra(f), base}))
    .map((f) => {
      assert.ok(f.registry, 'cfg: firewall.registry')
      assert.ok(f.proxyTarballs === undefined || typeof f.proxyTarballs === 'boolean', 'cfg: firewall.proxyTarballs')

      const rules = asArray(f.rules || []).map(raw => {
        const rule = populateExtra(raw, expandRule)
        assert.ok(rule.policy || rule.plugin, 'cfg: firewall.rules.policy or firewall.rules.plugin')
        if (!rule.plugin) checkPatterns(rule, regexp)
        return normalizeFilters({...rule, plugin: rule.plugin ? pluginList(rule.plugin) : null})
      })

      return {
        rules,
        registry: f.registry ? asArray(f.registry).map(normalizePath) : null,
        token: f.token,
        forwardHeaders: headerList(f.forwardHeaders),
        proxyTarballs: f.proxyTarballs,
        entrypoint: f.entrypoint ? normalizePath(f.entrypoint) : null,
        base: f.base
      }
    })

  return {
    agent,
    regexp,
    performance: performanceOptions(config.performance),
    cache,
    firewall,
    log,
    server,
    warmup,
    warmupLimit,
    prefetch,
    refresh: config.refresh,
    popularity: config.popularity,
    packumentEncoding,
    zlib
  }
}

export const loadConfig = (file) => {
  assert.ok(file, 'cfg: config must be specified')

  return populate(typeof file === 'string'
    ? load(file)
    : file
  )
}
