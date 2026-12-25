import {clientAuth} from '../../http/headers.js'
import {normalizePath} from '../../util.js'
import {bindLogger, log} from '../../logger.js'
import {stdPlugin, matchEntry, metadataMismatch, testFilter, mayMatchName, packageMatches} from '../plugins/std.js'
import {prefixFor} from '../../cache.js'
import {fitsName, maxPackageLength} from '../package.js'
import {maxVersionLength, isVersion, parsedVersion, matchSets, rangeOverlap, versionScan} from '../../semver.js'
import {auditPlugin, checkAudit, loadChecks, auditPolicy, InvalidAdvisoryRange} from '../plugins/audit.js'
import {getPipeline} from './plugins.js'
import {negated, regexpMode} from './rules.js'
import {BAD_REQUEST, BAD_GATEWAY, REQUEST_TIMEOUT, INTERNAL_SERVER_ERROR, httpError, upstreamError} from '../../http/error.js'

export {getPipeline, normalizePipeline} from './plugins.js'

const getAuth = (token, auth) => token
  ? token?.startsWith('Bearer')
    ? token
    :`Bearer ${token}`
  : auth

const publicUrl = (ctx, base) => {
  const origin = ctx.config?.server?.entrypoint || ''
  const last = ctx.cacheScope?.lastUrl
  if (last && last.origin === origin && last.base === base) return last.url
  const url = normalizePath(origin + base)
  if (ctx.cacheScope) ctx.cacheScope.lastUrl = {origin, base, url}
  return url
}

export const getBoundContext = (ctx, opts, pipeline = ctx.pipelines?.get(opts.rules), shared) => {
  const {name, version} = opts
  if (!fitsName(name) || version?.length > maxVersionLength) throw httpError(BAD_REQUEST)
  const org = name.charAt(0) === '@' ? name.slice(0, (name.indexOf('/') + 1 || name.indexOf('%') + 1) - 1) : null
  if (shared) return {...shared, name, version, org}
  const {rules, plugins, registry, token, entrypoint: _entrypoint, req = {headers: {}, base: ''}} = opts
  if (!pipeline) return getPipeline(rules, {plugins, regexp: regexpMode(opts.regexp)})
    .then(steps => getBoundContext(ctx, opts, steps))
  const {logExtra} = ctx
  const authorization = getAuth(token, ctx.forwarded ? ctx.forwarded.authorization : clientAuth(req.headers))
  const packumentPrefix = prefixFor(ctx, 'packument', registry, authorization, !!token)
  const entrypoint = _entrypoint || publicUrl(ctx, req.base)

  return {
    registry, entrypoint, authorization, packumentPrefix, name, org, version, pipeline, rules,
    logger: pipeline.some(isExtension) ? bindLogger(ctx) : undefined,
    traceId: logExtra?.traceId, clientIp: logExtra?.clientIp
  }
}

export const isExtension = ([plugin, options]) => plugin === stdPlugin ? !!options.filter : plugin !== auditPlugin

// One compatibility scope per packument, even when a filter checks thousands of versions.
export const getDirectiveList = (ctx, args) => ctx.runExtension && !args.pipeline && args.boundContext?.pipeline?.some(isExtension)
  ? ctx.runExtension(ctx, evaluateAll, ctx, args)
  : evaluateAll(ctx, args)

export const validateVersions = (packument, cache) => {
  const keys = Object.keys(packument.versions)
  cache = versionScan(cache, keys.length)
  let uniform = true, complete = true
  for (const key of keys) {
    const entry = packument.versions[key]
    if (entry?.version !== key || !isVersion(key, cache)) throw httpError(BAD_GATEWAY)
    if (entry.name != null && (typeof entry.name !== 'string' || entry.name.length > maxPackageLength)) {
      throw httpError(BAD_GATEWAY)
    }
    if (entry.name !== packument.name) uniform = false
    if (typeof entry.dist?.tarball !== 'string') complete = false
  }
  return {source: packument, keys, uniform, complete}
}

// Only callers requesting a version-keyed result need a second lookup table.
export const byVersion = (keys, results) => {
  const directives = {}
  for (let i = 0; i < results.length; i++) directives[keys[i]] = results[i] && {...results[i]}
  return directives
}

export const getDirectives = async (ctx, {packument, rules, boundContext, keys}) => {
  keys = keys ?? validateVersions(packument, ctx.cacheScope?.semver).keys
  return byVersion(keys, await getDirectiveList(ctx, {packument, rules, boundContext, keys}))
}

// Only synchronous AND rules can require a range across the entire package.
const pruneRanges = (run, keys, cache) => {
  const {pipeline} = run
  const configured = cache?.configured
  if (!configured?.size || pipeline.length < 2) return
  const ranges = pipeline.map(([, {cond, version, name, [negated]: not}]) => {
    if (cond === 'or') return
    if (version && !not?.version) return configured.get(version)
    if (not?.name) return
    const single = name?.length === 1 && name[0]
    const at = typeof single === 'string' ? single.indexOf('@', 1) : -1
    if (at > 0) return configured.get(single.slice(at + 1))
  })
  const count = ranges.filter(Boolean).length
  if (!count) return
  run.ranges = ranges
  // Finding both extrema costs up to two comparisons per release.
  if (count <= 2 || keys.length === 1) return
  const overlaps = rangeOverlap(keys, cache)
  const keep = ranges.map(range => !range || overlaps(range))
  if (keep.every(Boolean)) return
  const retained = (_, i) => keep[i]
  run.pipeline = pipeline.filter(retained)
  run.matched = run.matched?.filter(retained)
  run.ranges = run.pipeline.length > 1 ? ranges.filter(retained) : undefined
}

const planRules = (ctx, pipeline, {boundContext, packument, keys, uniform}) => {
  const extensions = pipeline.some(isExtension)
  const {versions} = packument
  const name = boundContext?.name || packument.name
  // Extensions may change entries or rules. Registry metadata can contain mixed names.
  const audit = pipeline.some(([plugin]) => plugin === auditPlugin)
  const standard = !extensions && !audit
  const checkPackage = !extensions && (keys.length > 1 || pipeline.length > 1) &&
    pipeline.some(([plugin, opts]) => plugin === stdPlugin && (opts.name || opts.org))
  if (uniform === undefined) uniform = typeof name === 'string' && keys.every(key => versions[key].name === name)
  let matched
  if (uniform && checkPackage) {
    // Keep matches only for synchronous rules. Options can change while an audit is pending.
    if (standard) matched = []
    pipeline = pipeline.filter(([plugin, opts]) => {
      if (plugin !== stdPlugin) return true
      if (!standard) return mayMatchName(opts, name)
      const match = (opts.name || opts.org) && packageMatches(opts, name, boundContext?.org)
      if (opts.cond !== 'or' && (match?.name === false || match?.org === false)) return false
      matched.push(match)
      return true
    })
  }
  // Extensions may mutate metadata. Only a leading audit can be batched in that case.
  const auditEnd = extensions ? 1 : pipeline.length
  const cache = versionScan(ctx.cacheScope?.semver, keys.length)
  const run = {ctx, cache, pipeline, boundContext, matched, standard, auditEnd: 0}
  if (standard) {
    pruneRanges(run, keys, cache)
    // Standard rules have a fixed policy. Only public directives need independent objects.
    run.decisions = []
  }
  run.timed = extensions || run.pipeline.some(([, opts]) => opts?.age || opts?.dateRange)
  if (audit && uniform && boundContext?.name) run.auditEnd = auditEnd
  return run
}

export const auditChecks = async (ctx, {name, registry}, options) => {
  try {
    return await loadChecks(ctx, name, registry, options)
  } catch (error) {
    failed(ctx, auditPlugin, error)
    return []
  }
}

const applyAudit = async ({ctx, cache, boundContext}, [plugin, options, rule], keys, results) => {
  const checks = await auditChecks(ctx, boundContext, options)
  if (!checks.length) return
  let directive
  for (let j = 0; j < keys.length; j++) {
    if (results[j]) continue
    const policy = auditPolicy(checks, keys[j], options, cache)
    if (!policy) continue
    if (directive?.policy !== policy) directive = {rule, options, pluginName: plugin.name, policy}
    results[j] = directive
  }
}

// Synchronous rules share one lazy timestamp per release. Plugins get a copy.
const timedEntry = (run, entry, time) => {
  if (!run.standard) return {...entry, time: Date.parse(time)}
  run.time = typeof time === 'string' ? time : Date.parse(time)
  if (!run.timestamp) run.timestamp = () => {
    if (typeof run.time === 'string') run.time = Date.parse(run.time)
    return run.time
  }
  return entry
}

// Only release-specific predicates remain once the package matches a static AND rule.
const applySingle = (run, keys, versions, results) => {
  const step = run.pipeline[0], opts = step[1]
  const match = run.matched?.[0]
  if (opts.name && match?.name !== true || opts.org && match?.org !== true) return false
  const {cache} = run
  const sets = cache?.configured.get(opts.version)
  if (opts.version !== undefined && !sets) return false
  const invert = !!opts[negated]?.version
  const mismatch = metadataMismatch(opts)
  const hit = decision(step, true, run.decisions, 0) || false
  if (!sets && !mismatch) return results.fill(hit, 1)
  for (let i = 1; i < keys.length; i++) {
    if (sets && matchSets(parsedVersion(keys[i], cache), sets) === invert) continue
    if (mismatch?.(versions[keys[i]])) continue
    results[i] = hit
  }
  return results
}

const applyRules = (run, {packument, keys, pipeline}, results, start, end) => {
  const {versions} = packument
  const single = pipeline && !run.timed && keys.length > 1 &&
    run.pipeline.length === 1 && run.pipeline[0][1].cond !== 'or'
  for (let j = 0; j < keys.length; j++) {
    if (results[j]) continue
    const key = keys[j], entry = versions[key]
    results[j] = evaluate(run, run.timed ? timedEntry(run, entry, packument.time[key]) : entry, start, end)
    // The first release resolves deferred package predicates in normal rule order.
    if (!j && single && applySingle(run, keys, versions, results)) return
  }
}

const evaluateAll = async (ctx, args) => {
  const {rules, boundContext, keys} = args
  const steps = args.pipeline || boundContext?.pipeline || await getPipeline(rules)
  if (!steps.length || !keys.length) return []
  const run = planRules(ctx, steps, args)
  const {pipeline, auditEnd} = run
  const results = new Array(keys.length).fill(false)
  const apply = (start, end) => applyRules(run, args, results, start, end)

  // Pause the built-in pipeline once per audit, never once per release.
  let start = 0
  for (let i = 0; i < auditEnd; i++) {
    if (pipeline[i][0] !== auditPlugin) continue
    if (i > start) apply(start, i)
    if (i && results.every(Boolean)) return results
    await applyAudit(run, pipeline[i], keys, results)
    start = i + 1
  }
  if (start < pipeline.length) apply(start, pipeline.length)
  return !run.decisions && results.some(r => r?.then) ? Promise.all(results) : results
}

export const getDirective = async ({rules, entry, boundContext}) => {
  const pipeline = boundContext?.pipeline || await getPipeline(rules)
  return evaluate({ctx: {}, pipeline, boundContext, now: entry.now}, entry)
}

const failed = (ctx, plugin, error) => {
  if (plugin === auditPlugin && (error?.statusCode >= INTERNAL_SERVER_ERROR || error?.statusCode === REQUEST_TIMEOUT)) throw error
  if (error instanceof InvalidAdvisoryRange) throw upstreamError(ctx)
  log(ctx, 'error', `Error in plugin ${plugin.name}`, error)
}

const runRule = (run, entry, [plugin, options, rule], matched) => {
  const {ctx, boundContext = {}} = run
  if (plugin === stdPlugin) return options.filter
    ? testFilter({entry, options, boundContext, rule})
    : matchEntry(run, entry, options, run.cache, matched)
  if (plugin !== auditPlugin) return plugin({rule, entry, options, boundContext})
  if (!run.audits) run.audits = new Map()
  return checkAudit(ctx, {entry, options, boundContext}, run.audits, run.cache)
}

const decision = ([plugin, options, rule], value, saved, index) => {
  const policy = plugin === stdPlugin ? value && options.policy : value
  if (policy && saved?.[index]?.policy === policy) return saved[index]
  const result = policy && {rule, options, pluginName: plugin.name, policy}
  if (saved) saved[index] = result
  return result
}

// Keep promise continuations out of the synchronous loop, including range misses.
const resume = async (result, step, run, entry, {start, end}) => {
  let value
  try {
    value = await result
  } catch (error) {
    failed(run.ctx, step[0], error)
  }
  return decision(step, value) || evaluate(run, entry, start, end)
}

const evaluate = (run, entry, start = 0, end = run.pipeline.length) => {
  const {ctx, pipeline} = run
  const version = run.ranges && parsedVersion(entry.version, run.cache)
  for (let i = start; i < end; i++) {
    const matched = run.matched?.[i]
    // Remember consecutive package-wide misses as later releases reach more rules.
    if (matched?.skip) {
      i = matched.last ?? i
      while (i + 1 < end && run.matched[i + 1]?.skip) i++
      matched.last = i
      continue
    }
    if (run.ranges?.[i] && !matchSets(version, run.ranges[i])) continue
    const step = pipeline[i]
    try {
      const result = runRule(run, entry, step, matched)
      if (!result) continue
      if (typeof result.then === 'function') return resume(result, step, run, entry, {start: i + 1, end})
      const match = decision(step, result, run.decisions, i)
      if (match) return match
    } catch (error) {
      failed(ctx, step[0], error)
    }
  }
  return false
}

export const getPolicy = (directives, version) => directives[version]?.policy
