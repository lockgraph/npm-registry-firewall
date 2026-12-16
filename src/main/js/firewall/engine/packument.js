import {createHash} from 'node:crypto'
import {maxPackageLength} from '../package.js'
import {stdPlugin} from '../plugins/std.js'
import {negated} from './rules.js'
import {byVersion, getDirectiveList, validateVersions, isExtension} from './common.js'
import {responseHeaders} from '../../http/headers.js'
import {sendRequest} from '../../http/client.js'
import {BAD_GATEWAY, SERVICE_UNAVAILABLE, httpError, upstreamError} from '../../http/error.js'
import {infoEnabled, log} from '../../logger.js'
import {asArray, tryQueue, time, jsonBuffer, utf8} from '../../util.js'
import {prefixFor, shareInFlight, cached, isNoCache} from '../../cache.js'
import {semver} from '../../semver.js'
import {inflatePackument} from '../../zip.js'
import {defaults} from '../../performance.js'

const record = value => value && typeof value === 'object' && !Array.isArray(value)
const validPackage = (pkg, name) => pkg?.name === name && record(pkg.versions) && record(pkg.time) && record(pkg['dist-tags'])

// Check cached bytes too. Extensions get separate objects but can share decompression.
const readPackument = async (ctx, {buffer, headers}, name) => {
  const limits = ctx.config?.performance || defaults
  const encoding = headers['content-encoding']?.toLowerCase() ?? 'identity'
  if (limits.packumentMaxBytes && buffer.length > limits.packumentMaxBytes) throw upstreamError(ctx, 'oversized')
  if (encoding !== 'identity' && encoding !== 'gzip') throw upstreamError(ctx)
  try {
    const data = encoding === 'gzip' ? await shareInFlight(ctx, buffer, () =>
      time(ctx, ctx.inflater?.run || inflatePackument, `unzip packument ${name}`, buffer)) : buffer
    if (limits.packumentMaxDecodedBytes && data.length > limits.packumentMaxDecodedBytes) throw upstreamError(ctx, 'oversized')
    const source = JSON.parse(utf8.decode(data))
    if (!validPackage(source, name)) throw upstreamError(ctx)
    return {source, keys: validateVersions(source, ctx.cacheScope?.semver)}
  } catch (error) {
    if (error.statusCode === SERVICE_UNAVAILABLE || error.upstream) throw error
    throw upstreamError(ctx, error.code === 'ERR_BUFFER_TOO_LARGE' ? 'oversized' : 'invalid')
  }
}

export const loadPackument = async (ctx, {registry, authorization, packumentPrefix, name}, validate = false) => {
  let parsed
  const raw = await cached(ctx, packumentPrefix + name, async () => {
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
    // Validate before cache admission. Store only the original bytes.
    if (validate || !isNoCache(ctx)) parsed = await readPackument(ctx, reply, name)
    return reply
  })
  return {raw, parsed}
}

// Rules can change in place. Keep one value snapshot per pipeline, never client credentials.
const snapshots = new WeakMap()
const copy = items => Array.isArray(items)
  ? items.map(v => v instanceof RegExp ? [v.source, v.flags] : v)
  : items
const snapshot = ([, opts]) => ({
  policy: opts.policy, cond: opts.cond, version: opts.version, not: opts[negated],
  name: copy(opts.name), org: copy(opts.org), license: copy(opts.license),
  username: copy(opts.username), dateRange: copy(opts.dateRange)
})

const same = (value, saved) => {
  if (value === saved) return true
  if (!Array.isArray(value) || !Array.isArray(saved) || value.length !== saved.length) return false
  for (let i = 0; i < value.length; i++) {
    const v = value[i], s = saved[i]
    if (v instanceof RegExp) {
      if (!Array.isArray(s) || v.source !== s[0] || v.flags !== s[1]) return false
    } else if (v !== s) return false
  }
  return true
}

const matches = (a, b) => {
  if (a.policy !== b.policy || a.cond !== b.cond || a.version !== b.version || a[negated] !== b.not) return false
  return same(a.name, b.name) && same(a.org, b.org) && same(a.license, b.license) &&
    same(a.username, b.username) && same(a.dateRange, b.dateRange)
}

const viewKey = ({pipeline, entrypoint}, base, depsLimit) => {
  let saved = snapshots.get(pipeline)
  if (saved?.rules.length !== pipeline.length) saved = undefined
  for (let i = 0; i < pipeline.length; i++) {
    const [plugin, opts] = pipeline[i]
    if (plugin !== stdPlugin || opts.filter || opts.age) return
    if (saved && !matches(opts, saved.rules[i])) saved = undefined
  }
  if (!saved) {
    const rules = pipeline.map(snapshot)
    // JSON would collapse invalid dates and infinite bounds to null.
    if (rules.some(r => r.dateRange && !r.dateRange.every(Number.isFinite))) return
    const id = createHash('sha256').update(JSON.stringify(rules)).digest('hex')
    saved = {rules, id}
    snapshots.set(pipeline, saved)
  }
  // Version checks never render URLs. The source key already scopes credentials and registries.
  if (base === undefined) return saved.id
  const view = saved.view
  if (view && view.base === base && view.entrypoint === entrypoint && view.depsLimit === depsLimit) return view.id
  const id = JSON.stringify([base, entrypoint, depsLimit, saved.id])
  saved.view = {base, entrypoint, depsLimit, id}
  return id
}

// A synchronous batch shares the policy key. Source keys still include the registry and credentials.
export const policyBatch = (ctx, pipeline) => {
  const policyKey = viewKey({pipeline})
  return (boundContext, group) => getPackument(ctx, {boundContext, depsLimit: 0, check: true, group}, policyKey)
}

export const getPackument = (ctx, {boundContext, depsLimit, base, check = false, group}, policyKey) => {
  const {name, version, packumentPrefix} = boundContext
  const key = packumentPrefix + name
  const slot = check ? 'policy' : base !== undefined ? 'view' : undefined
  const id = policyKey || slot && viewKey(boundContext, base, depsLimit)
  const views = ctx.cacheScope?.views
  const report = result => {
    for (const message of result.denied) log(ctx, 'info', message)
    return result
  }
  const hit = id && views?.get(key, id, slot)
  if (hit) {
    if (ctx.telemetry) ctx.telemetry.viewHits++
    return report(hit)
  }
  // Static checks can select releases unless a retained table or denial log needs them all.
  const select = check && id && !views && !infoEnabled(ctx) && typeof version === 'string'
  const targets = select ? group?.map(item => item.version) || [version] : undefined
  const pending = id && id + (targets ? JSON.stringify([key, targets]) : key)
  const load = async () => {
    const loaded = await loadPackument(ctx, boundContext)
    const result = await prepare(ctx, boundContext, loaded, {depsLimit, slot, targets})
    if (id && (check || result.body)) views?.set(key, loaded.raw, id, result, slot)
    if (pending && !check && result.body && isNoCache(ctx)) result.pendingKey = pending
    return result
  }
  return (pending ? shareInFlight(ctx, pending, load) : load()).then(report)
}

const selectVersions = (parsed, targets, boundContext) => {
  const {keys, source} = parsed
  if (!targets || targets.length >= keys.length || !viewKey(boundContext)) return keys
  // A malformed tarball needs the full policy to decide whether to reject it.
  const {versions} = source
  if (parsed.complete === undefined) parsed.complete = keys.every(v => typeof versions[v].dist?.tarball === 'string')
  return parsed.complete ? targets.filter(v => Object.prototype.hasOwnProperty.call(versions, v)) : keys
}

// Missing, allowed by default and explicitly denied are distinct outcomes.
const decisionsFor = (versions, keys, results) => {
  const decisions = new Map()
  for (let i = 0; i < keys.length; i++) {
    const version = keys[i], rule = results[i]
    if (rule?.policy !== 'deny' && typeof versions[version].dist?.tarball !== 'string') throw httpError(BAD_GATEWAY)
    decisions.set(version, rule ? {policy: rule.policy, pluginName: rule.pluginName} : false)
  }
  return decisions
}

const prepare = async (ctx, boundContext, {raw, parsed: fresh}, {depsLimit, slot, targets}) => {
  const {headers} = raw
  const {registry, entrypoint, name} = boundContext
  // Share the admission check with other built-in policies waiting on the same bytes.
  const read = () => fresh ? Promise.resolve(fresh) : readPackument(ctx, raw, name)
  const parsed = await (boundContext.pipeline.some(isExtension) ? read() : shareInFlight(ctx, raw, read))
  const {source} = parsed
  const keys = selectVersions(parsed, targets, boundContext)
  const results = await getDirectiveList(ctx, {packument: source, boundContext, keys})
  const denied = slot && !ctx.cacheScope?.views && !infoEnabled(ctx) ? [] : deniedMessages(source.name, results, keys)
  if (slot === 'policy') return {decisions: decisionsFor(source.versions, keys, results), denied}
  if (!keys.length || results.length && results.every(rule => rule?.policy === 'deny')) {
    return {directives: byVersion(keys, results), denied}
  }
  const packument = patchPackument({packument: source, results, entrypoint, registry, keys})
  const deps = getDeps(packument, depsLimit, ctx.cacheScope?.semver)
  if (!slot) return {packument, directives: byVersion(keys, results), denied, deps}
  const body = jsonBuffer(packument)
  const etag = `W/"${createHash('sha256').update(body).digest('hex')}"`
  const plain = responseHeaders(headers, true)
  if (!plain) throw upstreamError(ctx)
  plain['content-length'] = body.length
  plain.etag = etag
  plain.vary = ctx.forwarded || plain.vary === '*' ? '*' : (plain.vary ? plain.vary + ', ' : '') + 'Accept-Encoding, Authorization'
  return {body, headers: plain, deps, denied}
}

const isStable = version => !/^[^+]*-/.test(version)

// Keep the first release on ties. Invalid dates need the original stable sort.
const latestVersion = (keys, time) => {
  if (keys.length === 1) return keys[0]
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
  }
  return stable || latest
}

const byDate = (keys, time) => {
  if (keys.every(v => time[v] === undefined)) return keys
  return keys.map(v => ({v, date: Date.parse(time[v])}))
    .sort((a, b) => b.date - a.date)
    .map(item => item.v)
}

export const guessDistTags = (distTags, versions, time) => {
  const tags = {}
  const missing = []
  for (const [tag, version] of Object.entries(distTags)) {
    const keep = typeof version === 'string' && Object.prototype.hasOwnProperty.call(versions, version)
    tags[tag] = keep ? version : undefined
    if (!keep) missing.push(tag)
  }
  if (!missing.length) return tags
  return restoreTags(tags, missing, Object.keys(versions), time)
}

const restoreTags = (tags, missing, keys, time) => {
  // A non-latest tag needs a "-tag." marker. Plain releases cannot restore it.
  const markers = missing.filter(tag => tag !== 'latest')
  if (markers.length && !keys.some(v => v.includes('-'))) markers.length = 0
  const latest = missing.includes('latest')
  if (!markers.length) {
    if (!latest) return tags
    tags.latest = latestVersion(keys, time)
    if (tags.latest) return tags
  }
  const sorted = byDate(keys, time)
  if (latest) tags.latest = sorted.find(isStable) || sorted[0]
  for (const tag of markers) {
    const marker = `-${tag}.`
    tags[tag] = sorted.find(v => v.includes(marker))
  }
  return tags
}

// A single remaining release needs no scan to preserve timestamp order for the ETag.
const releaseTimes = (source, versions, only) => {
  const time = {created: source.created, modified: source.modified}
  if (only) {
    if (Object.prototype.hasOwnProperty.call(source, only)) time[only] = source[only]
    return time
  }
  for (const key of Object.keys(source)) {
    if (Object.prototype.hasOwnProperty.call(versions, key)) time[key] = source[key]
  }
  return time
}

export const patchPackument = ({packument, directives, entrypoint, registry,
  keys = Object.keys(packument.versions), results = keys.map(key => directives[key])}) => {
  const versions = {}
  const registries = asArray(registry)
  let count = 0, only
  for (let i = 0; i < keys.length; i++) {
    if (results[i]?.policy === 'deny') continue
    const v = packument.versions[keys[i]]
    let tarball = v.dist?.tarball
    if (typeof tarball !== 'string') throw httpError(BAD_GATEWAY)
    for (const r of registries) tarball = tarball.replace(r, entrypoint)
    versions[v.version] = {...v, dist: {...v.dist, tarball}}
    only = v.version
    count++
  }
  const time = releaseTimes(packument.time, versions, count === 1 ? only : undefined)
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
const dependencySources = (versions, cache) => {
  let latest, major, previous, other
  const newer = (a, b) => !b || semver.compare(a.version, b.version, cache) > 0
  for (const key of Object.keys(versions)) {
    const entry = versions[key]
    const {version} = entry
    if (!isStable(version)) continue
    if (newer(entry, latest)) {
      if (latest && !version.startsWith(major)) other = latest
      previous = latest
      latest = entry
      major = version.slice(0, version.indexOf('.') + 1)
    } else if (!version.startsWith(major)) {
      if (newer(entry, other)) other = entry
    } else if (newer(entry, previous)) previous = entry
  }
  return [latest, other || previous]
}

export const getDeps = (packument, limit = Infinity, cache) => {
  if (!limit) return []
  const names = new Set()
  for (const release of dependencySources(packument.versions, cache)) {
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

const deniedMessages = (name, results, keys) => {
  const denied = new Map()
  for (let i = 0; i < results.length; i++) {
    const directive = results[i]
    if (directive?.policy !== 'deny') continue
    const key = directive.pluginName || 'anonymous'
    if (!denied.has(key)) denied.set(key, [])
    denied.get(key).push(keys[i])
  }
  return Array.from(denied, ([plugin, versions]) => `denied ${name} versions: ${versions.join(',')} by ${plugin}`)
}
