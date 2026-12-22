import {policyRange, parsedVersion, matchSets} from '../../semver.js'
import {sendRequest} from '../../http/client.js'
import {httpError, SERVICE_UNAVAILABLE} from '../../http/error.js'
import {createSlots, defaults} from '../../performance.js'
import {prefixFor, isNoCache, cached} from '../../cache.js'
import {asArray, genId, makeDeferred, setFnName, tryQueue, utf8} from '../../util.js'
import {log} from '../../logger.js'

const severityOrder = ['critical', 'high', 'moderate', 'low']
const policies = ['deny', 'warn', 'allow']
const maxAdvisoryTerms = 256

export class InvalidAdvisoryRange extends Error {}

const cve = /^CVE-\d{4}-\d{4,}$/i
const ghsa = /^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i
const githubUrl = 'https://github.com/advisories/'

const isExcluded = (entry, ids) => {
  const hasGHSA = id => typeof id === 'string' && ghsa.test(id) && ids.has(id.toUpperCase())
  const hasCVE = id => typeof id === 'string' && cve.test(id) && ids.has(id.toUpperCase())
  const {id, url, cves} = entry
  if (hasGHSA(id) || hasGHSA(entry.github_advisory_id)) return true
  if (typeof url === 'string' && url.startsWith(githubUrl) && hasGHSA(url.slice(githubUrl.length))) return true
  // A single CVE cannot waive a grouped advisory.
  if (cves != null) return Array.isArray(cves) && cves.length > 0 && cves.every(hasCVE)
  return hasCVE(entry.cve ?? id)
}

// Each rule gets a private view of the shared, validated advisory response.
const select = Symbol('audit.select')
export const prepareAuditOptions = options => {
  if (options?.exclude === undefined || options[select]) return options
  const ids = new Set()
  for (const id of asArray(options.exclude)) {
    if (typeof id !== 'string' || !(cve.test(id) || ghsa.test(id))) {
      throw new TypeError('audit.exclude expects CVE or GHSA IDs')
    }
    ids.add(id.toUpperCase())
  }
  if (!ids.size) return {...options, exclude: undefined}
  const views = new WeakMap()
  const filter = checks => {
    if (!views.has(checks)) views.set(checks, checks.filter(({entry}) => !isExcluded(entry, ids)))
    return views.get(checks)
  }
  return {...options, [select]: filter}
}

// Keep parsed ranges only as long as their response lives, including during warmup.
const prepared = new WeakMap()
const prepare = entries => {
  if (prepared.has(entries)) return prepared.get(entries)
  let remaining = maxAdvisoryTerms
  if (!Array.isArray(entries) || entries.length > remaining) throw new InvalidAdvisoryRange('Invalid advisory list')
  if (!entries.length) return entries
  const checks = entries.map(entry => {
    const range = policyRange(entry?.vulnerable_versions)
    if (!range || range.count > remaining) throw new InvalidAdvisoryRange('Invalid or excessive advisory ranges')
    remaining -= range.count
    const rank = severityOrder.indexOf(entry.severity)
    return {entry, rank: rank < 0 ? severityOrder.length : rank, sets: range.sets}
  })
  prepared.set(entries, checks)
  return checks
}

export const auditPlugin = args => checkAudit({}, args)

export const auditAliases = new WeakSet()

export const loadChecks = async (ctx, name, registry, options) => {
  const filter = prepareAuditOptions(options)[select]
  const all = prepare(await getAdvisories(ctx, name, options.registry || registry))
  return filter ? filter(all) : all
}

export const checkAudit = async (ctx, {entry: {name, version}, options = {}, boundContext}, audits, cache = ctx.cacheScope?.semver) => {
  // Share one lookup across versions of this package, never across policy evaluations.
  if (name !== boundContext.name) audits = undefined
  let pending = audits?.get(options)
  if (!pending) {
    pending = loadChecks(ctx, name, boundContext.registry, options)
    audits?.set(options, pending)
  }
  return auditPolicy(await pending, version, options, cache)
}

export const auditPolicy = (checks, version, options, cache) => {
  if (!checks.length) return false
  const v = parsedVersion(version, cache)
  let worst = Infinity
  for (const {rank, sets} of checks) {
    if (rank < worst && matchSets(v, sets)) worst = rank
    if (!worst) break
  }
  if (worst === Infinity) return false
  for (let i = worst; i < severityOrder.length; i++) {
    const severity = severityOrder[i]
    if (options[severity]) return options[severity]
    const policy = policies.find(p => options[p] === severity)
    if (policy) return policy
  }
  return options.any || options['*'] || false
}

auditPlugin.warmup = args => warmAudit({}, args)

export const warmAudit = (ctx, {name, registry}) => {
  if (isNoCache(ctx, 'audit')) return
  log(ctx, 'debug', 'audit: warming up cache for', name)
  return getAdvisories(ctx, name, registry)
}

setFnName(auditPlugin, 'audit-plugin')

const getAdvisories = async (ctx, name, registry) => {
  const registries = asArray(registry)
  const args = registries.map(r => [ctx, name, r])

  return tryQueue(getAdvisoriesDebounced, ...args)
}

// Collect names per registry. Only dispatched batches occupy a network slot.
export const createAuditQueue = ({auditConcurrency, auditBatchSize, auditBatchDelay, auditQueueSize} = defaults) => {
  const open = new Map()
  const ready = new Set()
  const limit = Math.min(auditBatchSize, auditQueueSize)
  let queued = 0, stopped = false

  const slots = createSlots(auditConcurrency, ready, batch => {
    queued -= batch.items.length
    processBatch(batch).finally(() => slots.release())
  })
  const flush = batch => {
    clearTimeout(batch.timer)
    open.delete(batch.key)
    ready.add(batch)
    slots.drain()
  }
  const cancel = round => {
    for (const batch of [...open.values(), ...ready]) {
      if (round && batch.ctx.round !== round) continue
      clearTimeout(batch.timer)
      if (!ready.delete(batch)) open.delete(batch.key)
      queued -= batch.items.length
      for (const item of batch.items) item.reject(httpError(SERVICE_UNAVAILABLE))
    }
  }
  return {
    slots,
    stats: () => ({active: slots.active, queued, concurrency: slots.limit, capacity: auditQueueSize}),
    add(ctx, registry, name) {
      const {round} = ctx
      if (stopped || round?.cancelled || queued >= auditQueueSize) throw httpError(SERVICE_UNAVAILABLE)
      // A warmup timeout must never cancel a client's advisory POST.
      const key = round ? 'warmup:' + registry : registry
      let batch = open.get(key)
      if (!batch) {
        batch = {ctx, key, registry, items: []}
        open.set(key, batch)
      }
      const {promise, resolve, reject} = makeDeferred()
      batch.items.push({name, resolve, reject, traceId: ctx.logExtra?.traceId})
      queued++
      if (!auditBatchDelay || batch.items.length === limit) flush(batch)
      else if (!batch.timer) batch.timer = setTimeout(flush, auditBatchDelay, batch)
      return promise
    },
    cancel,
    stop() {
      stopped = true
      cancel()
    }
  }
}

const standalone = createAuditQueue()
const getAdvisoriesDebounced = (ctx, name, registry) =>
  cached(ctx, prefixFor(ctx, 'audit', registry) + name, () =>
    (ctx.auditQueue || standalone).add(ctx, registry, name), 3600_000)

const processBatch = async ({ctx, registry, items: batch}) => {
  try {
    const names = batch.map(({name}) => name)
    if (batch.length > 1) {
      const traceIds = [...new Set(batch.map(item => item.traceId).filter(Boolean))]
      if (traceIds.length > 1) {
        const logExtra = {appId: ctx.logExtra?.appId, scope: 'audit', traceId: genId(), traceIds}
        ctx = {...ctx, logExtra}
      }
    }
    log(ctx, 'info', 'audit: fetching advisories for', names)
    const advisories = await fetchBatch(ctx, names, registry)
    if (!advisories || typeof advisories !== 'object' || Array.isArray(advisories)) {
      throw new InvalidAdvisoryRange('Invalid audit response')
    }
    for (const {name, resolve, reject} of batch) {
      const entries = Object.prototype.hasOwnProperty.call(advisories, name) ? advisories[name] : []
      try {
        prepare(entries)
        resolve(entries)
      } catch (e) {
        reject(e)
      }
    }
  } catch (e) {
    batch.forEach(({reject}) => reject(e))
  }
}

export const fetchBatch = async (ctx, batch = [], registry) => {
  const data = JSON.stringify(batch.reduce((m, name) => {
    m[name] = ['0.0.0']
    return m
  }, {}))
  const headers = {
    'user-agent': 'npm/8.5.0 node/v16.14.2 darwin x64 workspaces/false',
    'npm-command': 'audit',
    'content-type': 'application/json',
    accept: '*/*'
  }
  const maxBytes = ctx.config?.performance?.auditMaxBytes ?? defaults.auditMaxBytes
  const {buffer} = await sendRequest(ctx, {
    maxBytes, maxDecodedBytes: maxBytes,
    method: 'POST',
    url: `${registry}/-/npm/v1/security/advisories/bulk`,
    data,
    headers,
    gzip: true
  })

  try {
    return JSON.parse(utf8.decode(buffer))
  } catch {
    throw new InvalidAdvisoryRange('Invalid audit JSON')
  }
}

export default auditPlugin
