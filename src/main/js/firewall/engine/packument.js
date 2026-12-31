import {maxPackageLength} from '../package.js'
import {stdPlugin} from '../plugins/std.js'
import {auditPlugin, auditPolicy} from '../plugins/audit.js'
import {groupRanges, nameGroup, negated, plainPattern} from './rules.js'
import {auditChecks, byVersion, getDirectiveList, validateVersions, isExtension} from './common.js'
import {responseHeaders} from '../../http/headers.js'
import {sendRequest} from '../../http/client.js'
import {BAD_GATEWAY, SERVICE_UNAVAILABLE, httpError, upstreamError} from '../../http/error.js'
import {bindLogger, infoEnabled, log} from '../../logger.js'
import {sha256, asArray, tryQueue, time, jsonBuffer, utf8} from '../../util.js'
import {prefixFor, shareInFlight, cached, isNoCache} from '../../cache.js'
import {semver, versionScan} from '../../semver.js'
import {inflatePackument} from '../../zip.js'
import {defaults} from '../../performance.js'

const record = value => value && typeof value === 'object' && !Array.isArray(value)
const validPackage = pkg => record(pkg?.versions) && record(pkg.time) && record(pkg['dist-tags'])

const parsePackument = (ctx, data, loaded, limit) => {
  if (ctx.round?.cancelled) throw httpError(SERVICE_UNAVAILABLE)
  if (limit && data.length > limit) throw upstreamError(ctx, 'oversized')
  // Plain JSON, custom codecs and independent plugin copies pay before parsing.
  if (loaded.charge && !loaded.charge.bytes) loaded.reserve(data.length)
  const source = JSON.parse(utf8.decode(data))
  if (!validPackage(source)) throw upstreamError(ctx)
  const parsed = validateVersions(source, ctx.cacheScope?.semver)
  if (loaded.charge) parsed.charge = loaded.charge
  loaded.parsed = parsed
  return parsed
}

// Check cached bytes too. Extensions get separate objects but can share decompression.
const readPackument = async (ctx, {buffer, headers}, name, loaded) => {
  const limits = ctx.config?.performance || defaults
  const encoding = headers['content-encoding']?.toLowerCase() ?? 'identity'
  if (limits.packumentMaxBytes && buffer.length > limits.packumentMaxBytes) throw upstreamError(ctx, 'oversized')
  if (encoding !== 'identity' && encoding !== 'gzip') throw upstreamError(ctx)
  try {
    const data = encoding === 'gzip' ? await shareInFlight(ctx, buffer, () =>
      time(ctx, ctx.inflater?.run || inflatePackument, `unzip packument ${name}`, buffer, loaded.reserve)) : buffer
    return parsePackument(ctx, data, loaded, limits.packumentMaxDecodedBytes)
  } catch (error) {
    if (error.statusCode === SERVICE_UNAVAILABLE || error.upstream) throw error
    throw upstreamError(ctx, error.code === 'ERR_BUFFER_TOO_LARGE' ? 'oversized' : 'invalid')
  }
}

const loadSource = async (ctx, {registry, authorization, packumentPrefix, name}, validate, loaded) => {
  loaded.raw = await cached(ctx, packumentPrefix + name, async () => {
    const limits = ctx.config?.performance || defaults
    const sources = asArray(registry)
    const fetch = r => sendRequest(ctx, {
      url: `${r}/${name}`,
      authorization,
      forwarded: ctx.forwarded,
      maxBytes: limits.packumentMaxBytes,
      maxDecodedBytes: limits.packumentMaxDecodedBytes,
      packument: true
    })
    // Share individual reads across overlapping lists. Selection and storage stay ordered per route.
    const request = r => {
      if (sources.length === 1 && ctx.cacheScope?.mirrors === false) return fetch(r)
      const prefix = sources.length === 1 ? packumentPrefix : prefixFor(ctx, 'packument', r, authorization)
      return shareInFlight(ctx, 'GET ' + prefix + name, () => fetch(r))
    }
    const reply = sources.length === 1 ? await request(sources[0]) : await tryQueue(request, ...sources.map(r => [r]))
    // A rule may hide a malformed release. Never retain incomplete metadata.
    if (validate || !isNoCache(ctx)) {
      await readPackument(ctx, reply, name, loaded)
      if (loaded.parsed.source.name !== name) throw upstreamError(ctx)
    }
    return reply
  }, undefined, () => loaded.parsed?.complete)
  return loaded
}

const release = (ctx, charge) => {
  if (!--charge.readers) ctx.cacheScope.budget.used -= charge.bytes
}

// Hold the charge through cache writes, async rules and rendering, including failures.
const withBudget = async (ctx, work) => {
  const budget = ctx.cacheScope.budget
  const charge = {bytes: 0, readers: 1}
  const reserve = bytes => {
    if (bytes > budget.limit - budget.used) {
      budget.rejected++
      throw httpError(SERVICE_UNAVAILABLE)
    }
    charge.bytes += bytes
    budget.used += bytes
    budget.peak = Math.max(budget.peak, budget.used)
  }
  const loaded = {charge, reserve}
  try {
    return await work(loaded)
  } finally {
    release(ctx, loaded.charge)
  }
}

export const loadPackument = (ctx, bound, validate = false) => ctx.cacheScope?.budget
  ? withBudget(ctx, loaded => loadSource(ctx, bound, validate, loaded))
  : loadSource(ctx, bound, validate, {})

// Rules can change in place. Keep one value snapshot per pipeline, never client credentials.
const snapshots = new WeakMap()
const copy = items => Array.isArray(items)
  ? items.map(v => v instanceof RegExp ? new RegExp(v.source, v.flags) : v)
  : items

const snapshot = ([, opts]) => {
  const rule = {
    ...opts, name: copy(opts.name), org: copy(opts.org), license: copy(opts.license),
    username: copy(opts.username), dateRange: copy(opts.dateRange)
  }
  rule[nameGroup] = groupRanges(rule)
  // Decision tables can outlive a snapshot. Share only the immutable public fields.
  rule.decision = Object.freeze({policy: rule.policy, pluginName: stdPlugin.name})
  return rule
}

const same = (value, saved) => {
  if (value === saved) return true
  if (!Array.isArray(value) || !Array.isArray(saved) || value.length !== saved.length) return false
  for (let i = 0; i < value.length; i++) {
    const v = value[i], s = saved[i]
    if (v instanceof RegExp) {
      if (!(s instanceof RegExp) || !plainPattern(v) || v.source !== s.source || v.flags !== s.flags) return false
    } else if (v !== s) return false
  }
  return true
}

const matches = (a, b) => {
  if (a.policy !== b.policy || a.cond !== b.cond || a.version !== b.version || a[negated] !== b[negated]) return false
  return same(a.name, b.name) && same(a.org, b.org) && same(a.license, b.license) &&
    same(a.username, b.username) && same(a.dateRange, b.dateRange)
}

const dynamic = ([, opts]) => opts.name?.some(p => !plainPattern(p)) ||
  opts.org?.some(p => !plainPattern(p)) || opts.dateRange?.some(d => !Number.isFinite(d))

const signature = ({policy, cond, version, [negated]: not, name, org, license, username, dateRange}) =>
  ({policy, cond, version, not, name, org, license, username, dateRange})

const serialize = (_, value) => value instanceof RegExp ? [value.source, value.flags] : value

// Only positive literal AND rules can be skipped by package name.
const indexRules = rules => {
  const steps = rules.map(rule => [stdPlugin, rule, rule])
  const names = new Map(), fallback = []
  for (const step of steps) {
    const rule = step[1]
    if (rule.cond === 'or' || rule[negated]?.name ||
        !rule.name?.every(p => typeof p === 'string' && !p.includes('*'))) {
      fallback.push(step)
      continue
    }
    // Names in a long list share the same first match until another rule mentions them.
    const hit = {step, before: fallback.length}, first = [hit]
    for (const pattern of rule.name) {
      const at = pattern.indexOf('@', 1)
      const name = at < 0 ? pattern : pattern.slice(0, at)
      const hits = names.get(name)
      if (!hits) names.set(name, first)
      else if (hits[hits.length - 1] === hit) continue
      else if (hits.length === 1) names.set(name, [hits[0], hit])
      else hits.push(hit)
    }
  }
  return (name, uniform) => {
    if (!uniform) return steps
    const hits = names.get(name)
    if (!hits) return fallback
    if (hits.length + fallback.length === steps.length) return steps
    // Merge in rule order without copying shared rules into every bucket.
    const selected = []
    let i = 0
    for (const {step, before} of hits) {
      while (i < before) selected.push(fallback[i++])
      selected.push(step)
    }
    while (i < fallback.length) selected.push(fallback[i++])
    return selected
  }
}

// The rules used after an asynchronous read must match the key chosen before it.
const staticPlan = ({pipeline, entrypoint}, base, depsLimit) => {
  let saved = snapshots.get(pipeline)
  if (saved?.rules.length !== pipeline.length) saved = undefined
  for (let i = 0; i < pipeline.length; i++) {
    const [plugin, opts] = pipeline[i]
    if (plugin !== stdPlugin || opts.filter || opts.age) return
    if (saved && !matches(opts, saved.rules[i])) saved = undefined
  }
  if (!saved) {
    if (pipeline.some(dynamic)) return
    const rules = pipeline.map(snapshot)
    const id = sha256(JSON.stringify(rules.map(signature), serialize))
    saved = {rules, id, select: indexRules(rules)}
    snapshots.set(pipeline, saved)
  }
  // Version checks never render URLs. The source key already scopes credentials and registries.
  if (base === undefined) return saved
  const view = saved.view
  if (view && view.base === base && view.entrypoint === entrypoint && view.depsLimit === depsLimit) return view
  const id = JSON.stringify([base, entrypoint, depsLimit, saved.id])
  saved.view = {base, entrypoint, depsLimit, id, policyId: saved.id, select: saved.select}
  return saved.view
}

// A synchronous batch shares the policy key. Source keys still include the registry and credentials.
export const policyBatch = (ctx, pipeline) => {
  const plan = staticPlan({pipeline})
  return (boundContext, group) => getPackument(ctx, {boundContext, depsLimit: 0, check: true, group}, plan)
}

const report = (ctx, result) => {
  if (!infoEnabled(ctx)) return result
  const emit = value => {
    for (const message of value.denied) log(ctx, 'info', message)
    return value
  }
  return result.then ? result.then(emit) : emit(result)
}

export const getPackument = (ctx, {boundContext, depsLimit, base, check = false, group, prefetch}, plan) => {
  const {name, version, packumentPrefix} = boundContext
  const key = packumentPrefix + name
  const slot = check ? 'policy' : base !== undefined ? 'view' : undefined
  plan = plan || slot && staticPlan(boundContext, base, depsLimit)
  const id = plan?.id
  // Only static plans can retain rendered responses or decision tables.
  const views = id && ctx.cacheScope?.views
  const hit = views?.get(key, id, slot)
  if (hit) {
    if (ctx.telemetry) ctx.telemetry.viewHits++
    return report(ctx, hit)
  }
  const select = check && !infoEnabled(ctx) && typeof version === 'string'
  const targets = select ? group?.map(item => item.version) || [version] : undefined
  const pending = id && id + (targets ? JSON.stringify([key, targets]) : key)
  const evaluate = async (loaded, retain) => {
    const result = await prepare(ctx, boundContext, loaded, {
      depsLimit, slot, targets: retain ? undefined : targets, group, plan, prefetch, transient: prefetch || slot && !retain
    })
    const stored = retain && views.set(key, loaded.raw, id, result, slot)
    if (stored && loaded.policy && views.canStorePolicy(key, loaded.raw, plan.policyId)) {
      views.set(key, loaded.raw, plan.policyId, loaded.policy(), 'policy')
    }
    if (pending && !check && result.body && isNoCache(ctx)) result.pendingKey = pending
    return result
  }
  const read = async loaded => {
    await loadSource(ctx, boundContext, false, loaded)
    if (!views || !targets) return evaluate(loaded, views)
    // Admission can fail at capacity. Only complete tables can be shared across versions.
    if (!views.canStorePolicy(key, loaded.raw, id)) return evaluate(loaded, false)
    return shareInFlight(ctx, id + key, () => evaluate(loaded, true))
  }
  const load = () => ctx.cacheScope?.budget ? withBudget(ctx, read) : read({})
  return report(ctx, pending ? shareInFlight(ctx, pending, load) : load())
}

const singleAudit = pipeline => pipeline.length === 1 && pipeline[0][0] === auditPlugin

const selectVersions = (parsed, targets, plan, pipeline) => {
  // A malformed tarball needs the full policy to decide whether to reject it.
  if (!targets || !parsed.complete || targets.length >= parsed.keys.length) return parsed.keys
  // A single package-wide audit makes the same lookup regardless of the selected versions.
  if (!plan && (!parsed.uniform || !singleAudit(pipeline))) return parsed.keys
  const keys = targets.filter(v => Object.prototype.hasOwnProperty.call(parsed.source.versions, v))
  // Even an unknown version must surface a failed audit.
  return keys.length || plan ? keys : parsed.keys
}

// Missing, allowed by default and explicitly denied are distinct outcomes.
const decisionsFor = (parsed, keys, results, plan) => {
  const decisions = new Map()
  // Static rules cannot change tarballs already validated by validateVersions.
  const validate = !plan || !parsed.complete
  for (let i = 0; i < keys.length; i++) {
    const version = keys[i], rule = results[i]
    if (validate && rule?.policy !== 'deny' && typeof parsed.source.versions[version].dist?.tarball !== 'string') {
      throw httpError(BAD_GATEWAY)
    }
    if (!rule) decisions.set(version, false)
    else decisions.set(version, plan ? rule.options.decision : {policy: rule.policy, pluginName: rule.pluginName})
  }
  return decisions
}

// A release index proves membership and tarball validity, never the current audit policy.
const auditVersions = async (ctx, boundContext, index, {targets, group}) => {
  const {name, version, pipeline} = boundContext
  const options = pipeline[0][1]
  const checks = await auditChecks(ctx, boundContext, options)
  const decisions = new Map(), denied = []
  const logAll = infoEnabled(ctx)
  const keys = !logAll && targets && targets.length < index.size ? targets : index
  const only = !group && version
  const cache = versionScan(ctx.cacheScope.semver, keys.size ?? keys.length)
  for (const key of keys) {
    if (keys !== index && !index.has(key)) continue
    const policy = auditPolicy(checks, key, options, cache)
    if (logAll && policy === 'deny') denied.push(key)
    if (!only || only === key) decisions.set(key, policy && {policy, pluginName: auditPlugin.name})
  }
  return {decisions, denied: denied.length ? [denial(name, auditPlugin.name, denied)] : []}
}

const prepare = (ctx, boundContext, loaded, options) => {
  const {name, pipeline, packumentPrefix} = boundContext
  const {slot, plan} = options
  const views = slot === 'policy' && !plan && singleAudit(pipeline) && ctx.cacheScope?.views
  const index = views && views.versions(packumentPrefix + name, loaded.raw)
  if (index) return auditVersions(ctx, boundContext, index, options)
  return evaluateSource(ctx, boundContext, loaded, options, views)
}

// Readers join synchronously. The in-flight entry is removed before any reader resumes.
const sharedReads = new WeakSet()

const readSource = (ctx, {name, packumentPrefix}, loaded, extensions) => {
  const {raw, parsed: fresh} = loaded
  let started = false
  const read = () => {
    started = true
    return fresh ? Promise.resolve(fresh) : readPackument(ctx, raw, name, loaded)
  }
  const pending = extensions ? read() : shareInFlight(ctx, raw, read)
  if (!started) sharedReads.add(pending)
  // Metadata and version checks share the source until decompression settles.
  if (raw.headers['content-encoding'] && isNoCache(ctx)) {
    shareInFlight(ctx, packumentPrefix + name, () => Promise.resolve(raw), pending)
  }
  return pending
}

const evaluateSource = async (ctx, boundContext, loaded, options, views) => {
  const {depsLimit, slot, targets, plan, prefetch, transient} = options
  const {raw} = loaded
  const {registry, entrypoint, name, packumentPrefix} = boundContext
  const extensions = !plan && boundContext.pipeline.some(isExtension)
  // Only extensions need a bound logger. Cached responses skip this scan entirely.
  if (extensions && !boundContext.logger) boundContext.logger = bindLogger(ctx)
  const pending = readSource(ctx, boundContext, loaded, extensions)
  const parsed = await pending
  if (parsed.charge && loaded.charge !== parsed.charge) {
    release(ctx, loaded.charge)
    loaded.charge = parsed.charge
    parsed.charge.readers++
  }
  // A custom provider may return the same object for different package keys.
  if (parsed.source.name !== name) throw upstreamError(ctx)
  if (views && parsed.complete && parsed.uniform) views.versions(packumentPrefix + name, raw, parsed.keys)
  const {source} = parsed
  const keys = selectVersions(parsed, targets, plan, boundContext.pipeline)
  const pipeline = plan?.select(name, parsed.uniform)
  const results = await getDirectiveList(ctx, {packument: source, boundContext, keys, pipeline, uniform: parsed.uniform})
  const denied = deniedMessages(ctx, source.name, results, keys, transient, plan)
  if (slot === 'policy') return {decisions: decisionsFor(parsed, keys, results, plan), denied}
  // Prefetch needs no rendered response. Incomplete or plugin-edited metadata still needs validation.
  if (prefetch && parsed.complete && !extensions) {
    return {deps: getDeps(source, depsLimit, ctx.cacheScope?.semver, keys, results), denied}
  }
  let blocked = 0
  for (const rule of results) if (rule?.policy === 'deny') blocked++
  if (blocked === keys.length) {
    return slot ? {denied} : {directives: byVersion(keys, results), denied}
  }
  // Only consume private JSON when removing fewer entries than we would copy.
  const exclusive = slot === 'view' && plan && blocked * 2 < keys.length && !sharedReads.has(pending)
  const packument = patchPackument({packument: source, results, entrypoint, registry, keys, exclusive})
  const deps = getDeps(packument, depsLimit, ctx.cacheScope?.semver)
  if (!slot) return {packument, directives: byVersion(keys, results), denied, deps}
  // Build the tarball table only after the rendered response fits in cache.
  if (plan && !transient && parsed.complete) {
    loaded.policy = () => ({decisions: decisionsFor(parsed, keys, results, plan), denied})
  }
  return render(ctx, raw.headers, packument, deps, denied)
}

const render = (ctx, headers, packument, deps, denied) => {
  const body = jsonBuffer(packument)
  const etag = `W/"${sha256(body)}"`
  const plain = responseHeaders(headers, true)
  if (!plain) throw upstreamError(ctx)
  plain['content-length'] = body.length
  plain.etag = etag
  plain.vary = ctx.forwarded || plain.vary === '*' ? '*' : (plain.vary ? plain.vary + ', ' : '') + 'Accept-Encoding, Authorization'
  return {body, headers: plain, deps, denied}
}

const isStable = version => !/^[^+]*-/.test(version)

// Keep the first release on ties. Invalid dates need the original stable sort.
const latestVersion = (keys, time, markers) => {
  if (keys.length === 1 && !markers.length) return keys[0]
  let latest, stable, latestTime = -Infinity, stableTime = -Infinity
  for (const version of keys) {
    const date = Date.parse(time[version])
    if (Number.isNaN(date)) return
    if (date > latestTime) {
      latest = version
      latestTime = date
    }
    if (date > stableTime && isStable(version)) {
      stable = version
      stableTime = date
    }
    if (markers.length && version.includes('-')) matchTags(markers, version, date)
  }
  return stable || latest
}

const matchTags = (markers, version, date) => {
  for (const item of markers) {
    if (date > item.date && version.includes(item.marker)) {
      item.date = date
      item.version = version
    }
  }
}

const byDate = (keys, time) => {
  if (keys.every(v => time[v] === undefined)) return keys
  return keys.map(v => ({v, date: Date.parse(time[v])}))
    .sort((a, b) => b.date - a.date)
    .map(item => item.v)
}

export const guessDistTags = (distTags, versions, time) => {
  const tags = {}
  const markers = []
  let latest = false
  for (const [tag, version] of Object.entries(distTags)) {
    const keep = typeof version === 'string' && Object.prototype.hasOwnProperty.call(versions, version)
    tags[tag] = keep ? version : undefined
    if (keep) continue
    if (tag === 'latest') latest = true
    else markers.push({tag, marker: `-${tag}.`, date: -Infinity})
  }
  if (!latest && !markers.length) return tags
  return restoreTags(tags, latest, markers, Object.keys(versions), time)
}

const restoreTags = (tags, latest, markers, keys, time) => {
  // A non-latest tag needs a "-tag." marker. Plain releases cannot restore it.
  if (markers.length && !keys.some(v => v.includes('-'))) markers.length = 0
  if (!latest && !markers.length) return tags
  const newest = latestVersion(keys, time, markers)
  const sorted = newest ? undefined : byDate(keys, time)
  if (latest) tags.latest = newest || sorted.find(isStable) || sorted[0]
  for (const {tag, marker, version} of markers) {
    tags[tag] = sorted ? sorted.find(v => v.includes(marker)) : version
  }
  return tags
}

// A single remaining release needs no scan to preserve timestamp order for the ETag.
const releaseTimes = (source, versions, only, exclusive) => {
  const time = {created: source.created, modified: source.modified}
  if (only) {
    if (Object.prototype.hasOwnProperty.call(source, only)) time[only] = source[only]
    return time
  }
  const keys = Object.keys(source)
  // Reuse only if the timestamps are already in response order.
  const ordered = keys[0] === 'created' && keys[1] === 'modified'
  const reuse = exclusive && (ordered || !('created' in source) && !('modified' in source))
  for (let i = ordered ? 2 : 0; i < keys.length; i++) {
    const key = keys[i]
    const keep = Object.prototype.hasOwnProperty.call(versions, key)
    if (reuse) {
      if (!keep) delete source[key]
    } else if (keep) time[key] = source[key]
  }
  return reuse ? source : time
}

export const patchPackument = ({packument, directives, entrypoint, registry, exclusive,
  keys = Object.keys(packument.versions), results = keys.map(key => directives[key])}) => {
  const versions = exclusive ? packument.versions : {}
  const registries = asArray(registry)
  let count = 0, only
  for (let i = 0; i < keys.length; i++) {
    if (results[i]?.policy === 'deny') {
      if (exclusive) delete versions[keys[i]]
      continue
    }
    const v = packument.versions[keys[i]]
    let tarball = v.dist?.tarball
    if (typeof tarball !== 'string') throw httpError(BAD_GATEWAY)
    for (const r of registries) tarball = tarball.replace(r, entrypoint)
    if (exclusive) v.dist.tarball = tarball
    else versions[v.version] = {...v, dist: {...v.dist, tarball}}
    only = v.version
    count++
  }
  const time = releaseTimes(packument.time, versions, count === 1 ? only : undefined, exclusive)
  const distTags = guessDistTags(packument['dist-tags'], versions, time)
  const latestEntry = versions[distTags.latest]

  return {
    ...packument,
    author: latestEntry?.author,
    license: latestEntry?.license,
    maintainer: latestEntry?.maintainer,
    'dist-tags': distTags,
    time,
    versions
  }
}

// Find the latest stable release, then prefer a second major over a second patch.
const dependencySources = (versions, cache, keys = Object.keys(versions), results) => {
  cache = versionScan(cache, keys.length)
  let latest, major = '', previous, other
  const newer = (a, b) => !b || semver.compare(a.version, b.version, cache) > 0
  for (let i = 0; i < keys.length; i++) {
    const entry = versions[keys[i]]
    const {version} = entry
    if (results?.[i]?.policy === 'deny' || !isStable(version)) continue
    const sameMajor = version.startsWith(major)
    if (newer(entry, latest)) {
      if (!sameMajor) other = latest
      previous = latest
      latest = entry
      major = version.slice(0, version.indexOf('.') + 1)
    } else if (!sameMajor) {
      if (newer(entry, other)) other = entry
    } else if (newer(entry, previous)) previous = entry
  }
  return [latest, other || previous]
}

export const getDeps = (packument, limit = Infinity, cache, keys, results) => {
  if (!limit) return []
  const names = new Set()
  for (const release of dependencySources(packument.versions, cache, keys, results)) {
    const deps = release?.dependencies
    if (!deps || typeof deps !== 'object' || Array.isArray(deps)) continue
    for (const name in deps) {
      if (name.length > maxPackageLength || !Object.prototype.hasOwnProperty.call(deps, name)) continue
      names.add(name)
      if (names.size >= limit) return [...names]
    }
  }
  return [...names]
}

const denial = (name, plugin, versions) => `denied ${name} versions: ${versions.join(',')} by ${plugin}`

const deniedMessages = (ctx, name, results, keys, transient, plan) => {
  if (!results.length || transient && !infoEnabled(ctx)) return []
  if (plan) {
    const denied = keys.filter((_, i) => results[i]?.policy === 'deny')
    return denied.length ? [denial(name, stdPlugin.name, denied)] : []
  }
  const denied = new Map()
  for (let i = 0; i < results.length; i++) {
    const directive = results[i]
    if (directive?.policy !== 'deny') continue
    const key = directive.pluginName || 'anonymous'
    if (!denied.has(key)) denied.set(key, [])
    denied.get(key).push(keys[i])
  }
  return Array.from(denied, ([plugin, versions]) => denial(name, plugin, versions))
}
