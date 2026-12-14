import {httpError, BAD_REQUEST, NOT_FOUND, ACCESS_DENIED, METHOD_NOT_ALLOWED, NOT_MODIFIED, OK, FOUND} from '../http/index.js'
import {getPackument, checkTarball, checkPolicy} from './engine/api.js'
import {policyBatch} from './engine/packument.js'
import {time} from '../util.js'
import {gzip} from '../zip.js'
import {hasHit, hasKey, hasLocalKey, isNoCache, shareInFlight} from '../cache.js'
import {bindLogger, log} from '../logger.js'
import {isVersion} from '../semver.js'
import {defaults} from '../performance.js'
import {getBoundContext, getPipeline, isExtension} from './engine/common.js'
import {createWarmupQueue, warmupPipeline} from './warmup.js'

const acceptsGzip = encoding => {
  const match = encoding?.match(/(?:^|,)\s*gzip\s*(?:;\s*q\s*=\s*([\d.]+)\s*)?(?:,|$)/i)
  return match && (match[1] === undefined || Number(match[1]) > 0)
}

const warmupDepPackuments = async (ctx, queue, parent, deps, depth, limit, seen) => {
  const {registry, packumentPrefix, pipeline, traceId, clientIp} = parent
  // Skip prefetching if the parent didn't fit in cache.
  if (!await hasKey(ctx, packumentPrefix + parent.name)) return

  // All branches share one set, even if a cached parent expires.
  if (!seen) seen = new Set([parent.name])
  for (const name of deps) {
    if (seen.size >= limit) break
    if (seen.has(name)) continue
    seen.add(name)
    const key = packumentPrefix + name
    if (hasLocalKey(ctx, key) || hasHit(ctx, key)) continue
    const accepted = queue.add(ctx, key, async ctx => {
      if (hasHit(ctx, key) || await hasKey(ctx, key)) return
      const org = name.startsWith('@') ? name.split(/\/|%2f/i, 1)[0] : null
      const boundContext = {...parent, name, org}
      const hooks = warmupPipeline(ctx, pipeline, {name, registry, org, traceId, clientIp, logger: parent.logger})
      try {
        const depsLimit = depth > 1 && seen.size < limit ? limit : 0
        const result = await getPackument(ctx, {boundContext, depsLimit})
        if (result.deps?.length) await warmupDepPackuments(ctx, queue, boundContext, result.deps, depth - 1, limit, seen)
      } finally {
        if (hooks) await hooks
      }
    })
    if (!accepted) break
  }
}

// Bound outstanding packuments per request, including when the cache is disabled.
const bulkEntry = /^((?:@[a-z0-9._-]+(?:%2f|\/))?([a-z0-9._-]+))@([^@/]+)$/i

const checkBulk = async (ctx, res, data, {registry, rules, token}) => {
  if (!Array.isArray(data)) throw httpError(BAD_REQUEST)
  const bulkConcurrency = ctx.config?.performance?.bulkConcurrency || defaults.bulkConcurrency
  const pipeline = ctx.pipelines?.get(rules) || await getPipeline(rules)
  // Extensions see the requested version. Only built-ins can share a package lookup.
  const shared = !pipeline.some(step => isExtension(step) || step[1]?.age)
  const groups = shared && new Map()
  const jobs = []
  const items = data.map(entry => {
    const match = typeof entry === 'string' && bulkEntry.exec(entry)
    if (!match || match[2] === '.' || match[2] === '..') throw httpError(BAD_REQUEST)
    const [, name, , version] = match
    const item = {entry, name, version, policy: undefined}
    const group = shared && groups.get(name)
    if (group) group.push(item)
    else {
      const job = [item]
      if (shared) groups.set(name, job)
      jobs.push(job)
    }
    return item
  })

  // A slow registry occupies one slot. Each worker drains synchronous hits before waiting.
  let i = 0
  const work = async () => {
    let lookup, common
    try {
      while (i < jobs.length && !res.destroyed && !res.writableEnded) {
        const group = jobs[i++]
        const {name, version} = group[0]
        if (!lookup) lookup = policyBatch(ctx, pipeline)
        const bound = getBoundContext(ctx, {name, version, registry, rules, token}, pipeline, common)
        let result = lookup(bound, group)
        if (result.then) {
          result = await result
          lookup = common = undefined
        } else if (shared && !common) common = bound
        for (const item of group) item.policy = result.decisions.get(item.version)?.policy
      }
    } catch (error) {
      i = jobs.length
      throw error
    }
  }
  const workers = []
  while (i < jobs.length && workers.length < bulkConcurrency && !res.destroyed && !res.writableEnded) {
    workers.push(work())
  }
  await Promise.all(workers)
  const result = {}
  for (const item of items) result[item.entry] = item.policy
  return result
}

export const advisory = ({registry, rules, token}) => async (ctx, req, res, next) => {
  const {routeParams: {name, version}} = req
  if (version) {
    const policy = await checkPolicy(ctx, {name, version, registry, rules, token})
    req.timed = true
    return res.json({[`${name}@${version}`]: policy})
  }
  const data = await req.json(ctx.config?.performance?.bulkMaxBytes || undefined)
  const result = await checkBulk(ctx, res, data, {registry, rules, token})
  if (res.destroyed || res.writableEnded) return
  req.timed = true
  res.json(result)
}

export const firewall = ({base, record, registry, rules, entrypoint, token, queue = createWarmupQueue()}) => async (ctx, req, res, next) => {
  const {routeParams: {name, org, archive}, method} = req
  req.timed = true

  if (method !== 'GET' && method !== 'HEAD') {
    return next(httpError(METHOD_NOT_ALLOWED))
  }

  let {version} = req.routeParams
  if (archive) {
    const prefix = name.slice(name.lastIndexOf('/') + 1) + '-'
    version = archive.slice(prefix.length)
    if (!archive.startsWith(prefix) || !isVersion(version, ctx.cacheScope?.semver)) return next(httpError(NOT_FOUND))
  }

  let boundContext = getBoundContext(ctx, {org, name, version, rules, registry, token, entrypoint, req})
  if (boundContext.then) boundContext = await boundContext
  const {depth, limit} = ctx.config.prefetch
  const prefetch = depth > 0 && !isNoCache(ctx)
  if (prefetch) warmupPipeline(ctx, boundContext.pipeline, boundContext)
  // Count the root once so a cycle back to it consumes no dependency slot.
  const depsLimit = prefetch && !version && limit ? limit + 1 : 0
  let result = getPackument(ctx, {boundContext, depsLimit, check: !!version, base: version ? undefined : base || ''})
  if (result.then) {
    result = await result
    if (res.destroyed || res.writableEnded) return
  }
  if (version) {
    const decision = result.decisions.get(version)
    if (decision === undefined) return next(httpError(NOT_FOUND))
    if (decision.policy === 'deny') return next(httpError(ACCESS_DENIED))
    if (decision.policy === 'warn') log(ctx, 'warn', `${name}@${version}`, 'warned by', decision.pluginName)

    const url = `${name}/-/${name.slice(name.indexOf('/') + 1)}-${version}.tgz`
    let tarball = checkTarball(ctx, {registry, url})
    if (tarball.then) tarball = await tarball
    return res.writeHead(FOUND, {Location: tarball}).end()
  }

  const {headers, body, deps} = result
  if (!body) {
    return next(httpError(NOT_FOUND))
  }

  if (record && (token || !req.headers.authorization)) record(ctx, base, name)

  const {etag, vary} = headers
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(NOT_MODIFIED, {etag, vary}).end()
    return
  }
  if (deps.length && !ctx.cacheScope?.views?.warm(boundContext, result, limit)) {
    const background = {...ctx, logExtra: {...ctx.logExtra, scope: 'prefetch'}}
    const parent = boundContext.logger ? {...boundContext, logger: bindLogger(background)} : boundContext
    warmupDepPackuments(background, queue, parent, deps, depth, depsLimit)
      .catch(e => log(background, 'warn', 'prefetch error', e.message, e.stack))
  }

  let response = result
  if (acceptsGzip(req.headers['accept-encoding'])) {
    response = result.gzip
    if (!response) {
      const buffer = await shareInFlight(ctx, 'gzip:' + etag, () => time(ctx, gzip, `gzip packument ${name}`, body))
      response = {body: buffer, headers: {...headers, 'content-encoding': 'gzip', 'content-length': buffer.length}}
      ctx.cacheScope?.views?.compress(boundContext.packumentPrefix + name, result, response)
    }
  }
  res.writeHead(OK, response.headers)
  res.end(method === 'GET' ? response.body : undefined)
}
