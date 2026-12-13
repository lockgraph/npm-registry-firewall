import {strict as assert} from 'node:assert'
import {lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs'
import {cachePrefix} from '../cache.js'
import {invoke} from '../extension.js'
import {log} from '../logger.js'

const maxPackageLength = 214
const maxPending = 64
const drainTimeout = 1000
export const isPackage = name => typeof name === 'string' && name.length <= maxPackageLength &&
  /^(?:@[a-z0-9._-]+\/)?[a-z0-9-][a-z0-9._-]*$/.test(name)

const read = (ctx, file, maxBytes) => {
  try {
    const stat = lstatSync(file)
    if (stat.isFile() && stat.size <= maxBytes) return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') log(ctx, 'warn', 'Cannot read popularity file', error.code)
  }
}

const save = (ctx, file, data) => {
  const tmp = file + '.' + process.pid + '.tmp'
  try {
    writeFileSync(tmp, JSON.stringify(data), {flag: 'wx', mode: 0o600})
    renameSync(tmp, file)
  } catch (error) {
    if (error.code !== 'EEXIST') {
      try { unlinkSync(tmp) } catch {}
    }
    log(ctx, 'warn', 'Cannot save popularity file', error.code)
  }
}

// Only validated package names can become upstream request paths.
const entries = (rows, limit, legacy = false) => {
  const result = new Map()
  if (Array.isArray(rows)) for (const row of rows.slice(0, limit)) {
    const {name, count} = legacy && typeof row === 'string' ? {name: row, count: 1} : row || {}
    if (isPackage(name) && Number.isSafeInteger(count) && count > 0) result.set(name, count)
  }
  return result
}

const rank = (hits, limit) => [...hits].sort((a, b) => b[1] - a[1]).slice(0, limit)
  .map(([name, count]) => ({name, count}))

const localStore = (app, ids, limit, file) => {
  // Bound reads by the hashed route keys and the maximum serialized entries.
  const previous = file && read(app, file, ids.size * (128 + (maxPackageLength + 48) * limit))
  const counts = new Map()
  for (const key of ids.values()) counts.set(key, entries(previous?.[key], limit, true))

  return {
    top: (key, n) => rank(counts.get(key), n),
    record(key, name) {
      const hits = counts.get(key)
      // Age counters in batches. A stream of one-off names cannot grow the table.
      if (!hits.has(name) && hits.size >= 2 * limit) {
        for (const [key, count] of hits) {
          if (count < 2) hits.delete(key)
          else hits.set(key, Math.floor(count / 2))
        }
        if (hits.size >= 2 * limit) return
      }
      hits.set(name, Math.min(Number.MAX_SAFE_INTEGER, (hits.get(name) || 0) + 1))
    },
    stop() {
      if (file) save(app, file, Object.fromEntries([...counts].map(([key, hits]) => [key, rank(hits, limit)])))
      counts.clear()
    }
  }
}

export const createPopularity = ({firewall, warmup, popularity}, provider = popularity?.provider, app = {}) => {
  const {popular = 0, history} = warmup
  assert.ok(Number.isSafeInteger(popular) && popular >= 0, 'Invalid warmup.popular')
  if (popularity === undefined && !provider && !popular && history === undefined) return
  assert.ok(popularity === undefined || popularity && typeof popularity === 'object' && !Array.isArray(popularity), 'Invalid popularity')
  const {limit = popular || 100, file = history} = popularity || {}
  assert.ok(Number.isSafeInteger(limit) && limit > 0, 'Invalid popularity.limit')
  assert.ok(file === undefined || !provider && typeof file === 'string' && file.trim(), 'Invalid popularity.file')
  if (provider) assert.ok(typeof provider.record === 'function' && typeof provider.top === 'function', 'Invalid popularity provider')

  const ids = new Map(firewall.map(({base, registry, token}) =>
    [base, cachePrefix('history', [base, ...registry], token)]))
  const store = provider || localStore(app, ids, limit, file)
  const pending = new Set()
  let warned = false
  const warn = ctx => {
    if (!warned) log(ctx, 'warn', 'Popularity provider failed to record a request')
    warned = true
  }

  return {
    async top(ctx, base, n = limit) {
      assert.ok(Number.isSafeInteger(n) && n >= 0, 'Invalid popularity limit')
      const key = ids.get(base)
      if (!key || !n) return []
      n = Math.min(n, limit)
      if (!provider) return store.top(key, n)
      return rank(entries(await invoke(ctx, () => provider.top(key, n)), n), n)
    },
    record(ctx, base, name) {
      const key = ids.get(base)
      if (!key || !isPackage(name) || pending.size >= maxPending) return
      if (!provider) return store.record(key, name)
      try {
        const result = invoke(ctx, () => provider.record(key, name))
        if (result?.then) {
          const task = Promise.resolve(result).catch(() => warn(ctx)).finally(() => pending.delete(task))
          pending.add(task)
        }
      } catch {
        warn(ctx)
      }
    },
    async stop() {
      if (!ids.size) return
      ids.clear()
      if (!provider) return store.stop()
      if (!pending.size) return
      let timer
      const timeout = new Promise(resolve => { timer = setTimeout(resolve, drainTimeout) })
      await Promise.race([Promise.allSettled(pending), timeout])
      clearTimeout(timer)
    }
  }
}
