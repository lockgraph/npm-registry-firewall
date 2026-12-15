import {createHash} from 'node:crypto'
import {maxPackageLength} from '../package.js'
import {stdPlugin} from '../plugins/std.js'
import {negated} from './rules.js'
import {byVersion, getDirectiveList, validateVersions, isExtension} from './common.js'
import {sendRequest} from '../../http/client.js'
import {BAD_GATEWAY, httpError} from '../../http/error.js'
import {infoEnabled, log} from '../../logger.js'
import {asArray, tryQueue, time, jsonBuffer, dropNullEntries} from '../../util.js'
import {prefixFor, shareInFlight, cached} from '../../cache.js'
import {semver} from '../../semver.js'
import {inflatePackument} from '../../zip.js'

// Each extension gets its own parsed object, even when decompression is shared.
const readPackument = async (ctx, buffer, name, encoding) => {
  // Cached entries may have been written under different limits.
  const limits = ctx.config?.performance
  if (limits?.packumentMaxBytes && buffer.length > limits.packumentMaxBytes) throw httpError(BAD_GATEWAY)
  const max = limits?.packumentMaxDecodedBytes
  if (!encoding || encoding === 'identity') {
    if (max && buffer.length > max) throw httpError(BAD_GATEWAY)
    return JSON.parse(buffer.toString('utf8'))
  }
  const text = await shareInFlight(ctx, buffer, async () => {
    let data
    try {
      data = await time(ctx, ctx.inflater?.run || inflatePackument, `unzip packument ${name}`, buffer)
    } catch (error) {
      if (error.code === 'ERR_BUFFER_TOO_LARGE') throw httpError(BAD_GATEWAY)
      throw error
    }
    if (max && data.length > max) throw httpError(BAD_GATEWAY)
    return data.toString('utf8')
  })
  return JSON.parse(text)
}

export const loadPackument = async (ctx, {registry, authorization, packumentPrefix, name}, validate = false) => {
  let source
  const raw = await cached(ctx, packumentPrefix + name, async () => {
    const limits = ctx.config?.performance
    const sources = asArray(registry)
    const fetch = r => sendRequest(ctx, {
      url: `${r}/${name}`,
      authorization,
      forwarded: ctx.forwarded,
      maxBytes: limits?.packumentMaxBytes,
      maxDecodedBytes: limits?.packumentMaxDecodedBytes,
      packument: true
    })
    // Share individual reads across overlapping lists. Selection and storage stay ordered per route.
    const request = r => {
      if (sources.length === 1 && ctx.cacheScope?.mirrors === false) return fetch(r)
      const prefix = sources.length === 1 ? packumentPrefix : prefixFor(ctx, 'packument', r, authorization)
      return shareInFlight(ctx, 'GET ' + prefix + name, () => fetch(r))
    }
    const reply = sources.length === 1 ? await request(sources[0]) : await tryQueue(request, ...sources.map(r => [r]))
    // Check decoded size before admission. Only the loader reuses this parsed object.
    if (validate || limits?.packumentMaxDecodedBytes) {
      source = await readPackument(ctx, reply.buffer, name, reply.headers['content-encoding'])
      if (validate && (source.name !== name || !source.versions || !source.time || !source['dist-tags'])) throw Error('Invalid packument')
    }
    return reply
  })
  return {raw, source}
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
  const load = async () => {
    const loaded = await loadPackument(ctx, boundContext)
    const result = await prepare(ctx, boundContext, loaded, {depsLimit, slot, targets})
    if (id && (check || result.body)) views?.set(key, loaded.raw, id, result, slot)
    return result
  }
  const pending = targets ? JSON.stringify([key, targets]) : key
  return (id ? shareInFlight(ctx, id + pending, load) : load()).then(report)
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

const prepare = async (ctx, boundContext, {raw, source: fresh}, {depsLimit, slot, targets}) => {
  const {buffer, headers} = raw
  const {registry, entrypoint, name} = boundContext
  const read = async () => {
    const source = fresh ?? await readPackument(ctx, buffer, name, headers['content-encoding'])
    if (!source?.versions || !source.time || !source['dist-tags']) throw httpError(BAD_GATEWAY)
    return {source, keys: validateVersions(source, ctx.cacheScope?.semver)}
  }
  // Built-ins only read the source. Never share decisions that depend on the request.
  const parsed = boundContext.pipeline.some(isExtension) ? await read() : await shareInFlight(ctx, raw, read)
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
  const vary = ctx.forwarded || headers.vary === '*' ? '*' : [headers.vary, 'Accept-Encoding', 'Authorization'].filter(Boolean).join(', ')
  const plain = dropNullEntries({
    ...headers, 'content-length': body.length, 'transfer-encoding': null, 'content-encoding': null, etag, vary
  })
  return {body, headers: plain, deps, denied}
}

const isStable = version => !/^[^+]*-/.test(version)

// Keep the first release on ties. Invalid dates need the original stable sort.
const latestVersion = (keys, time) => {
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

export const patchPackument = ({packument, directives, entrypoint, registry,
  keys = Object.keys(packument.versions), results = keys.map(key => directives[key])}) => {
  const versions = {}
  const registries = asArray(registry)
  for (let i = 0; i < keys.length; i++) {
    if (results[i]?.policy === 'deny') continue
    const v = packument.versions[keys[i]]
    let tarball = v.dist.tarball
    for (const r of registries) tarball = tarball.replace(r, entrypoint)
    versions[v.version] = {...v, dist: {...v.dist, tarball}}
  }
  const time = {created: packument.time.created, modified: packument.time.modified}
  for (const key of Object.keys(packument.time)) {
    if (Object.prototype.hasOwnProperty.call(versions, key)) time[key] = packument.time[key]
  }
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
