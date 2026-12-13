import {strict as assert} from 'node:assert'
import fs from 'node:fs'

import {getCtx} from './als.js'
import {asArray, genId, load, normalizePath, mergeDeep} from './util.js'
import {normalizeFilters, pluginList} from './firewall/engine/rules.js'

const populateExtra = (target) => {
  const preset = target.extends || target.preset
  const res = preset
    ? mergeDeep({}, ...asArray(preset).map(load), target)
    : target

  return {...res, _raw: {...target}}
}

const populate = (config) => {
  // assert.ok(config.firewall, 'cfg: firewall')

  const zlib = config.zlib || 'node:zlib'
  const warmup = config.warmup === true || config.warmup === undefined ? Number.POSITIVE_INFINITY : config.warmup | 0
  const {warmupLimit = 128} = config
  assert.ok(Number.isSafeInteger(warmupLimit) && warmupLimit >= 0, 'cfg: warmupLimit must be a nonnegative integer')
  const agent = config.agent
  const cache = config.cache && typeof config.cache.get !== 'function'
    ? {
      name: config.cache.name || genId(),
      dir: config.cache.dir,
      limit: config.cache.limit,
      memoryLimit: config.cache.memoryLimit,
      ttl: config.cache.ttl * 60_000,
      evictionTimeout: (config.cache.evictionTimeout || config.cache.ttl) * 60_000
    }
    : config.cache || null
  const log = config.log || {
    log: {
      level: 'info'
    }
  }
  const server = (({
    host = '127.0.0.1',
    port = 8080,
    base = '/',
    healthcheck = '/healthcheck',
    metrics = '/metrics',
    secure: _secure,
    entrypoint = `${_secure ? 'https' : 'http'}://${host}:${port}`,
    keepAliveTimeout = 61_000,
    headersTimeout = 62_000,
    requestTimeout = 30_000
  }) => {
    const secure = _secure
      ? {
        key: fs.readFileSync(_secure.key, 'utf8'),
        cert: fs.readFileSync(_secure.cert, 'utf8'),
      } : null

    return {
      secure,
      host,
      port,
      base,
      entrypoint,
      metrics,
      healthcheck,
      requestTimeout,
      headersTimeout,
      keepAliveTimeout,
    }
  })(populateExtra(config.server))

  const firewall = Object.entries(config.firewall)
    .map(([base, f]) => ({...populateExtra(f), base}))
    .map((f) => {
      assert.ok(f.registry, 'cfg: firewall.registry')

      const rules = asArray(f.rules || []).map(populateExtra).map(rule => {
        assert.ok(rule.policy || rule.plugin, 'cfg: firewall.rules.policy or firewall.rules.plugin')
        return normalizeFilters({...rule, plugin: rule.plugin ? pluginList(rule.plugin) : null})
      })

      return {
        rules,
        registry: f.registry ? asArray(f.registry).map(normalizePath) : null,
        token: f.token,
        entrypoint: f.entrypoint ? normalizePath(f.entrypoint) : null,
        base: f.base
      }
    })

  return {
    agent,
    cache,
    firewall,
    log,
    server,
    warmup,
    warmupLimit,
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

export const getConfig = () => getCtx().config
