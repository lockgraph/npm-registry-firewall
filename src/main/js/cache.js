import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {asArray, getByteLength} from './util.js'
import {getCtx} from './als.js'
import {createFileCache} from './file-cache.js'

// Registry order determines fallback priority. Keep credentials out of storage keys.
export const cachePrefix = (kind, registry, authorization) => {
  // Only memoize configured sources. Never retain client credentials here.
  const prefixes = authorization == null && getCtx().cacheScope?.prefixes
  const source = JSON.stringify([kind, asArray(registry), authorization])
  if (prefixes && prefixes.has(source)) return prefixes.get(source)
  const prefix = `${kind}:${createHash('sha256').update(source).digest('hex')}:`
  if (prefixes) prefixes.set(source, prefix)
  return prefix
}

const voidCache = {
  add() {},
  get() {},
  has() {return false},
  del() {},
  size() {return 0},
  byteLength() {return 0}
}

export const isSplitCache = opts => opts && typeof opts.get !== 'function' &&
  (Object.prototype.hasOwnProperty.call(opts, 'packument') || Object.prototype.hasOwnProperty.call(opts, 'audit'))

const openStore = opts => {
  if (typeof opts?.get === 'function') return {cache: opts, custom: true}
  if (opts?.memoryLimit !== undefined && opts.dir === undefined) {
    throw new TypeError('cache.memoryLimit requires cache.dir')
  }
  return {cache: opts?.dir !== undefined ? createFileCache(opts) : opts?.ttl ? createCache(opts) : voidCache}
}

const closeStore = store => {
  if (!store.custom) return store.cache.close?.()
}

const combine = (select, caches) => {
  const facade = {}
  for (const method of ['has', 'get', 'add', 'del']) {
    facade[method] = (key, ...args) => select(key).cache[method](key, ...args)
  }
  const stores = [...new Set(Object.values(caches).filter(Boolean))]
  for (const metric of ['size', 'byteLength', 'memorySize', 'memoryByteLength']) {
    if (stores.some(store => store[metric])) {
      facade[metric] = () => stores.reduce((sum, store) => sum + (store[metric]?.() || 0), 0)
    }
  }
  return facade
}

export const createCacheScope = opts => {
  const split = isSplitCache(opts)
  const dir = store => !store?.get && store?.dir && resolve(store.dir)
  if (split && dir(opts.packument) && dir(opts.packument) === dir(opts.audit)) {
    throw new TypeError('Use separate cache directories for packument and audit')
  }
  const packument = openStore(split ? opts.packument : opts)
  let audit
  try {
    audit = split ? openStore(opts.audit) : packument
  } catch (error) {
    closeStore(packument)
    throw error
  }
  const select = key => split && key.startsWith('audit:') ? audit : packument
  const caches = Object.freeze({
    packument: packument.cache === voidCache ? undefined : packument.cache,
    audit: audit.cache === voidCache ? undefined : audit.cache
  })
  return {
    caches, select, split,
    cache: split ? combine(select, caches) : packument.cache,
    hits: new Map(),
    prefixes: new Map(),
    stop() {
      this.hits.clear()
      this.prefixes.clear()
      this.cache = voidCache
      this.caches = {}
      this.select = () => ({cache: voidCache})
      if (split) return Promise.all([closeStore(packument), closeStore(audit)]).then(() => {})
      return closeStore(packument)
    }
  }
}

// Calls made outside an app have an independent, explicitly initialized cache.
let standalone = createCacheScope()
const current = () => getCtx().cacheScope || standalone

export const getCache = opts => {
  const scope = current()
  if (opts && scope === standalone && scope.cache === voidCache) {
    standalone = createCacheScope(opts)
    return standalone.cache
  }
  return scope.cache
}

export const stopCache = () => {
  const scope = current()
  if (scope === standalone) standalone = createCacheScope()
  return scope.stop()
}

export const hasHit = name => current().hits.has(name)

// Skip local hits before queueing work. Custom cache lookups may be async.
export const hasLocalKey = name => {
  const {cache, custom} = current().select(name)
  return !custom && cache.has(name)
}

export const hasKey = name => getCache().has(name)

export const isNoCache = (kind = 'packument') => !current().caches[kind]

export const shareInFlight = (name, load) => {
  const scope = current()
  const hits = getCtx().round?.hits || scope.hits
  if (!hits.has(name)) hits.set(name, load(scope).finally(() => hits.delete(name)))
  return hits.get(name)
}

export const withCache = (name, cb, ttl) => shareInFlight(name, async scope => {
  const {cache, custom} = scope.select(name)
  const round = getCtx().round
  if (!round?.refresh && (!custom || await cache.has(name))) {
    const cached = await cache.get(name)
    if (cached != null) return cached
  }

  if (round?.cancelled) return
  const value = await cb()
  // A load can finish after its app has stopped.
  if (!round?.cancelled && scope.cache !== voidCache) {
    // Dedicated built-in stores have their own TTL. Shared stores retain the audit override.
    await cache.add(name, value, scope.split && !custom ? undefined : ttl)
  }
  return value
})

export const createCache = ({ttl, evictionTimeout = ttl, warmup, limit = Infinity}) => {
  const store = new Map()
  let totalByteLength = 0

  const timer = setInterval(() => {
    const now = Date.now()
    store.forEach(({validTill, key}) => {
      if (now >= validTill) cache.del(key)
    })
  }, evictionTimeout)

  const lookup = key => {
    const entry = store.get(key)
    if (!entry || entry.validTill > Date.now()) return entry
    cache.del(key)
  }

  const cache = {
    close() {
      clearInterval(timer)
      store.clear()
      totalByteLength = 0
    },
    add(key, value, _ttl) {
      const byteLength = getByteLength(value)
      const nextByteLength = totalByteLength - (store.get(key)?.byteLength || 0) + byteLength
      if (nextByteLength <= limit) {
        totalByteLength = nextByteLength
        store.set(key, {
          key,
          value,
          validTill: Date.now() + (_ttl || ttl),
          byteLength
        })
      }
      return value
    },
    has(key) {
      return !!lookup(key)
    },
    get(key) {
      return lookup(key)?.value ?? null
    },
    del(key) {
      totalByteLength -= store.get(key)?.byteLength || 0
      store.delete(key)
    },
    size() {
      return store.size
    },
    byteLength () {
      return totalByteLength
    },
    store,
    timer,
    ttl,
    warmup,
    evictionTimeout
  }

  return cache
}
