import {normalizePath} from '../../util.js'
import {bindLogger, log} from '../../logger.js'
import {stdPlugin, defaultFilter, testFilter, mayMatchName} from '../plugins/std.js'
import {prefixFor} from '../../cache.js'
import {isVersion} from '../../semver.js'
import {auditPlugin, checkAudit, loadChecks, auditPolicy, InvalidAdvisoryRange} from '../plugins/audit.js'
import {getPipeline} from './plugins.js'
import {BAD_GATEWAY, SERVICE_UNAVAILABLE, httpError} from '../../http/error.js'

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
  const org = name.charAt(0) === '@' ? name.slice(0, (name.indexOf('/') + 1 || name.indexOf('%') + 1) - 1) : null
  if (shared) return {...shared, name, version, org}
  const {rules, plugins, registry, token, entrypoint: _entrypoint, req = {headers: {}, base: ''}} = opts
  if (!pipeline) return getPipeline(rules, plugins).then(steps => getBoundContext(ctx, opts, steps))
  const {logExtra} = ctx
  const authorization = getAuth(token, req.headers['authorization'])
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
export const getDirectiveList = (ctx, args) => ctx.runExtension && args.boundContext?.pipeline?.some(isExtension)
  ? ctx.runExtension(ctx, evaluateAll, ctx, args)
  : evaluateAll(ctx, args)

export const validateVersions = (packument, cache) => {
  const keys = Object.keys(packument.versions)
  for (const key of keys) {
    if (packument.versions[key]?.version !== key || !isVersion(key, cache)) throw httpError(BAD_GATEWAY)
  }
  return keys
}

// Only callers requesting a version-keyed result need a second lookup table.
export const byVersion = (keys, results) => {
  const directives = {}
  for (let i = 0; i < results.length; i++) directives[keys[i]] = results[i]
  return directives
}

export const getDirectives = async (ctx, args) => {
  const keys = args.keys ?? validateVersions(args.packument, ctx.cacheScope?.semver)
  return byVersion(keys, await getDirectiveList(ctx, {...args, keys}))
}

const evaluateAll = async (ctx, {packument, rules, boundContext, keys}) => {
  let pipeline = boundContext?.pipeline || await getPipeline(rules)
  if (!pipeline.length) return []
  // Extensions may change entries or rules. Registry metadata can contain mixed names.
  if (pipeline.length > 1 && keys.length > 1 && typeof packument.name === 'string' &&
      pipeline.every(([plugin, opts]) => plugin === stdPlugin && !opts.filter) &&
      keys.every(key => packument.versions[key].name === packument.name)) {
    pipeline = pipeline.filter(([, opts]) => mayMatchName(opts, packument.name))
    if (!pipeline.length) return keys.map(() => false)
  }
  const needsTime = pipeline.some(step => isExtension(step) || step[1]?.age || step[1]?.dateRange)
  const run = {ctx, pipeline, boundContext}
  const [first, options, rule] = pipeline[0]
  let checks
  // Only the first rule is unconditional. Later lookups must respect short-circuiting.
  if (first === auditPlugin && keys.length && boundContext?.name &&
      keys.every(key => packument.versions[key].name === boundContext.name)) {
    try {
      checks = await loadChecks(ctx, boundContext.name, boundContext.registry, options)
    } catch (error) {
      failed(ctx, first, error)
      checks = []
    }
  }
  const results = keys.map(key => {
    if (checks) {
      const policy = auditPolicy(checks, key, options, ctx.cacheScope?.semver)
      if (policy) return {rule, options, pluginName: first.name, policy}
      if (pipeline.length === 1) return false
    }
    const entry = packument.versions[key]
    return evaluate(run, needsTime ? {...entry, time: Date.parse(packument.time[key])} : entry, checks ? 1 : 0)
  })
  return results.some(r => r?.then) ? Promise.all(results) : results
}

export const getDirective = async ({rules, entry, boundContext}) => {
  const pipeline = boundContext?.pipeline || await getPipeline(rules)
  return evaluate({ctx: {}, pipeline, boundContext, now: entry.now}, entry)
}

const failed = (ctx, plugin, error) => {
  if (plugin === auditPlugin && error?.statusCode === SERVICE_UNAVAILABLE) throw error
  if (error instanceof InvalidAdvisoryRange) throw httpError(BAD_GATEWAY)
  log(ctx, 'error', `Error in plugin ${plugin.name}`, error)
}

// Synchronous rules stay in the loop. Resume at the next rule only after an async miss.
const evaluate = (run, entry, start = 0) => {
  const {ctx, pipeline, boundContext = {}, now} = run
  for (let i = start; i < pipeline.length; i++) {
    const [plugin, options, rule] = pipeline[i]
    const pluginName = plugin.name
    const decision = value => {
      const policy = plugin === stdPlugin ? value && options.policy : value
      return policy && {rule, options, pluginName, policy}
    }
    try {
      let result
      if (plugin === stdPlugin) {
        result = options.filter
          ? testFilter({entry, options, boundContext, rule})
          : defaultFilter({entry, options, boundContext, now}, ctx.cacheScope?.semver)
      } else if (plugin === auditPlugin) {
        if (!run.audits) run.audits = new Map()
        result = checkAudit(ctx, {entry, options, boundContext}, run.audits)
      } else result = plugin({rule, entry, options, boundContext})
      if (typeof result?.then === 'function') {
        return Promise.resolve(result)
          .catch(error => failed(ctx, plugin, error))
          .then(value => decision(value) || evaluate(run, entry, i + 1))
      }
      const match = decision(result)
      if (match) return match
    } catch (error) {
      failed(ctx, plugin, error)
    }
  }
  return false
}

export const getPolicy = (directives, version) => directives[version]?.policy
