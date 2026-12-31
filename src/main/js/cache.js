import {Buffer} from 'node:buffer'
import {resolve} from 'node:path'
import {sha256, asArray, getByteLength} from './util.js'
import {invoke} from './extension.js'
import {createFileCache} from './file-cache.js'
import {createSemverCache} from './semver.js'

// Registry order determines fallback priority. Keep credentials out of storage keys.
export const cachePrefix = (kind, registry, authorization) => prefixFor({}, kind, registry, authorization)

export const prefixFor = (ctx, kind, registry, authorization, fixedToken = false) => {
  // Only memoize configured sources. Never retain client credentials here.
  const sources = asArray(registry)
  const forwarded = kind === 'packument' && ctx.forwarded
  const prefixes = !forwarded && (authorization == null || fixedToken) && ctx.cacheScope?.prefixes
  const key = prefixes && (sources.length === 1 ? kind + ':' + sources[0] : JSON.stringify([kind, sources]))
  const saved = key && prefixes.get(key)
  if (saved && saved.authorization === authorization) return saved.prefix
  const source = JSON.stringify(forwarded ? [kind, sources, authorization, forwarded] : [kind, sources, authorization])
  const prefix = `${kind}:${sha256(source)}:`
  if (key) prefixes.set(key, {authorization, prefix})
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

const readCustom = async (cache, name) => await cache.has(name) ? cache.get(name) : null

const openStore = (app, opts) => {
  if (typeof opts?.get === 'function') return {
    cache: opts, custom: true,
    read: (ctx, name) => invoke(ctx, readCustom, opts, name),
    write: (ctx, name, value, ttl) => invoke(ctx, () => opts.add(name, value, ttl))
  }
  if (opts?.memoryLimit !== undefined && opts.dir === undefined) {
    throw new TypeError('cache.memoryLimit requires cache.dir')
  }
  if (opts?.dir !== undefined) {
    const cache = createFileCache(opts, app)
    return {cache, read: cache.read, write: cache.write}
  }
  return {cache: opts?.ttl ? createCache(opts) : voidCache}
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

export const createCacheScope = (opts, app = {}) => {
  const split = isSplitCache(opts)
  const dir = store => !store?.get && store?.dir && resolve(store.dir)
  if (split && dir(opts.packument) && dir(opts.packument) === dir(opts.audit)) {
    throw new TypeError('Use separate cache directories for packument and audit')
  }
  const packument = openStore(app, split ? opts.packument : opts)
  let audit
  try {
    audit = split ? openStore(app, opts.audit) : packument
  } catch (error) {
    closeStore(packument)
    throw error
  }
  const select = key => split && key.startsWith('audit:') ? audit : packument
  const caches = Object.freeze({
    packument: packument.cache === voidCache ? undefined : packument.cache,
    audit: audit.cache === voidCache ? undefined : audit.cache
  })
  const limit = app.config?.performance?.packumentBudgetBytes
  return {
    caches, select, split,
    budget: limit ? {limit, used: 0, peak: 0, rejected: 0} : null,
    mirrors: app.config?.firewall?.some(route => route.registry.length > 1),
    semver: createSemverCache(app.config?.performance),
    views: packument.custom ? undefined : packument.cache.views,
    cache: split ? combine(select, caches) : packument.cache,
    hits: new Map(),
    writers: app.config?.refresh || typeof app.config?.warmup === 'object' ? new Map() : undefined,
    prefixes: new Map(),
    stop() {
      this.hits.clear()
      this.writers?.clear()
      this.prefixes.clear()
      this.semver.versions.clear()
      this.semver.ranges.clear()
      this.semver.configured.clear()
      this.lastUrl = undefined
      this.views = undefined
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
const current = ctx => ctx.cacheScope || standalone

export const getCache = (opts, ctx = {}) => {
  const scope = current(ctx)
  if (opts && scope === standalone && scope.cache === voidCache) {
    standalone = createCacheScope(opts)
    return standalone.cache
  }
  return scope.cache
}

export const stopCache = (ctx = {}) => {
  const scope = current(ctx)
  if (scope === standalone) standalone = createCacheScope()
  return scope.stop()
}

export const hasHit = (ctx, name) => current(ctx).hits.has(name)

// Skip local hits before queueing work. Custom cache lookups may be async.
export const hasLocalKey = (ctx, name) => {
  const {cache, custom} = current(ctx).select(name)
  return !custom && cache.has(name)
}

export const hasKey = (ctx, name) => {
  const {cache, custom} = current(ctx).select(name)
  return custom ? invoke(ctx, () => cache.has(name)) : cache.has(name)
}

export const isNoCache = (ctx, kind = 'packument') => !current(ctx).caches[kind]

export const shareInFlight = (ctx, name, load, until) => {
  const scope = current(ctx)
  const hits = ctx.round?.hits || scope.hits
  const pending = hits.get(name)
  if (pending) {
    if (!until && ctx.telemetry) ctx.telemetry.joins++
    return pending
  }
  const work = load(scope)
  hits.set(name, work)
  const done = () => hits.delete(name)
  const lifetime = until || work
  lifetime.then(done, done)
  return work
}

// A small slice can pin a whole allocator slab for the cache TTL.
const detach = (value, key) => {
  const bytes = value[key]
  if (Buffer.isBuffer(bytes) && bytes.buffer.byteLength > bytes.length) {
    value[key] = Buffer.alloc(bytes.length)
    value[key].set(bytes)
  }
}

const writeMemory = (cache, name, value, ttl) => {
  cache.add(name, value, ttl)
  if (value?.buffer && cache.store.get(name)?.value === value) detach(value, 'buffer')
}

const recordLookup = (telemetry, value) => {
  if (!telemetry) return
  if (value == null) telemetry.misses++
  else telemetry.hits++
}

// Client and background loads run independently. Keep the write order until both settle.
const beginWrite = (writers, name) => {
  if (!writers) return
  let slot = writers.get(name)
  if (!slot) writers.set(name, slot = {active: 0, version: 0})
  slot.active++
  return slot
}

const fill = async (ctx, scope, {cache, write}, {name, cb, ttl, accept}) => {
  const slot = beginWrite(scope.writers, name)
  const version = slot && ++slot.version
  const previous = slot?.pending
  try {
    const value = await cb()
    if (accept && !accept()) return value
    // A provider may already be writing the earlier result.
    if (previous) await previous.catch(() => {})
    if (ctx.round?.cancelled || scope.cache === voidCache || slot?.version !== version) return value
    if (write) {
      const pending = Promise.resolve(write(ctx, name, value, ttl))
      if (slot) slot.pending = pending
      await pending
    } else writeMemory(cache, name, value, ttl)
    return value
  } finally {
    if (slot && !--slot.active) scope.writers.delete(name)
  }
}

export const cached = (ctx, name, cb, ttl, accept) => shareInFlight(ctx, name, async scope => {
  const store = scope.select(name)
  const {cache, read, custom} = store
  const {round, telemetry} = ctx
  if (cache === voidCache) return round?.cancelled ? undefined : cb()
  if (!round?.refresh) {
    const hit = read ? await read(ctx, name) : cache.get(name)
    recordLookup(telemetry, hit)
    if (hit != null) return hit
  }
  if (round?.cancelled) return
  // Dedicated built-in stores have their own TTL. Shared stores retain the audit override.
  return fill(ctx, scope, store, {name, cb, accept, ttl: scope.split && !custom ? undefined : ttl})
})

// Charge every version even when several share a decision. Avoid stacking the entire map.
const viewBytes = view => {
  const {decisions, denied} = view.result
  if (!decisions) return getByteLength(view)
  let bytes = getByteLength([view.id, denied])
  const costs = new Map()
  decisions.forEach((value, version) => {
    if (!costs.has(value)) costs.set(value, getByteLength(value))
    bytes += version.length * 2 + costs.get(value)
  })
  return bytes
}

export const createCache = ({ttl, evictionTimeout = ttl, warmup, limit = Infinity}) => {
  const store = new Map()
  let totalByteLength = 0
  let generation = 0

  // Node turns an overflowing timer delay into a 1 ms interval.
  evictionTimeout = Math.min(evictionTimeout, 2 ** 31 - 1)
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

  const reserve = (entry, bytes, response) => {
    if (totalByteLength + bytes > limit) return false
    if (response) detach(response, 'body')
    entry.byteLength += bytes
    totalByteLength += bytes
    return true
  }

  const cache = {
    // At most one rendered response, decision table and release index per source.
    views: !Number.isFinite(limit) ? undefined : {
      versions(key, source, keys) {
        const entry = lookup(key)
        if (!entry || entry.value !== source) return
        if (keys?.length && !entry.versions) {
          const bytes = keys.reduce((sum, key) => sum + key.length * 2, 0)
          if (reserve(entry, bytes)) entry.versions = new Set(keys)
        }
        return entry.versions
      },
      get(key, id, slot = 'view') {
        const view = lookup(key)?.[slot]
        if (view?.id === id) return view.result
      },
      canStorePolicy(key, source, id) {
        const entry = lookup(key)
        return entry?.value === source && !entry.policy && totalByteLength + id.length * 2 <= limit
      },
      set(key, source, id, result, slot = 'view') {
        const entry = lookup(key)
        if (!entry || entry.value !== source) return
        // A hidden package must not displace a visible response for another profile.
        const previous = entry[slot]
        if (previous && (!result.body || previous.result.body)) return
        const view = {id, result}
        if (result.deps?.length) Object.assign(view, {generation: -1, warmUntil: 0})
        const bytes = viewBytes(view) - (previous ? viewBytes(previous) : 0)
        if (!reserve(entry, bytes, result)) return
        entry[slot] = view
        return true
      },
      // A warm dependency list stays warm until the earliest expiry or a removal.
      warm({packumentPrefix, name}, result, limit) {
        const view = store.get(packumentPrefix + name)?.view
        if (view?.result !== result) return false
        const now = Date.now()
        if (view.generation === generation && view.warmUntil > now) return true
        let until = Infinity
        for (const dep of result.deps) {
          if (dep === name) continue
          if (limit === 0) break
          limit--
          const entry = store.get(packumentPrefix + dep)
          if (!entry || entry.validTill <= now) return false
          until = Math.min(until, entry.validTill)
        }
        view.generation = generation
        view.warmUntil = until
        return true
      },
      compress(key, result, gzip) {
        const entry = lookup(key)
        if (entry?.view?.result === result && !result.gzip && reserve(entry, getByteLength(gzip), gzip)) result.gzip = gzip
      }
    },
    close() {
      clearInterval(timer)
      store.clear()
      totalByteLength = 0
    },
    add(key, value, _ttl) {
      // Empty advisory lists still retain their cache keys.
      const byteLength = getByteLength(value) || getByteLength(key) || 1
      const previous = store.get(key)
      const nextByteLength = totalByteLength - (previous?.byteLength || 0) + byteLength
      if (nextByteLength <= limit) {
        if (previous) generation++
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
      if (store.delete(key)) generation++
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
