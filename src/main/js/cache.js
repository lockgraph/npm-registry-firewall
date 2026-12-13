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

export const createCacheScope = opts => {
  const custom = typeof opts?.get === 'function'
  if (!custom && opts?.memoryLimit !== undefined && opts.dir === undefined) {
    throw new TypeError('cache.memoryLimit requires cache.dir')
  }
  const cache = custom ? opts
    : opts?.dir !== undefined ? createFileCache(opts)
    : opts?.ttl ? createCache(opts) : voidCache
  return {
    cache,
    custom,
    hits: new Map(),
    prefixes: new Map(),
    stop() {
      this.hits.clear()
      this.prefixes.clear()
      this.cache = voidCache
      if (!custom && cache !== voidCache) return cache.close()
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
  const {cache, custom} = current()
  return !custom && cache.has(name)
}

export const hasKey = name => getCache().has(name)

export const isNoCache = () => getCache() === voidCache

export const shareInFlight = (name, load) => {
  const scope = current()
  const {hits} = scope
  if (!hits.has(name)) hits.set(name, load(scope).finally(() => hits.delete(name)))
  return hits.get(name)
}

export const withCache = (name, cb, ttl) => shareInFlight(name, async scope => {
  const {cache} = scope
  if (!scope.custom || await cache.has(name)) {
    const cached = await cache.get(name)
    if (cached != null) return cached
  }

  const value = await cb()
  // A load can finish after its app has stopped.
  if (scope.cache === cache) await cache.add(name, value, ttl)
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
