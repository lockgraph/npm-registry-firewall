import {httpError, BAD_REQUEST, NOT_FOUND, ACCESS_DENIED, METHOD_NOT_ALLOWED, NOT_MODIFIED, OK, FOUND} from '../http/index.js'
import {getPackument, checkTarball, checkPolicy} from './engine/api.js'
import {policyBatch} from './engine/packument.js'
import {time} from '../util.js'
import {sendRequest} from '../http/client.js'
import {acceptsGzip, downloadEncoding} from '../http/headers.js'
import {gzip} from '../zip.js'
import {hasHit, hasKey, hasLocalKey, isNoCache, shareInFlight} from '../cache.js'
import {bindLogger, log} from '../logger.js'
import {isVersion, maxVersionLength} from '../semver.js'
import {encodedPackageLength, fitsName} from './package.js'
import {defaults} from '../performance.js'
import {getBoundContext, getPipeline, isExtension} from './engine/common.js'
import {createWarmupQueue, warmupPipeline} from './warmup.js'

const warmupDepPackuments = async (ctx, parent, deps, depth, traversal) => {
  const {queue, limit, seen} = traversal
  const {registry, packumentPrefix, pipeline, traceId, clientIp} = parent
  // Skip prefetching if the parent didn't fit in cache.
  if (!await hasKey(ctx, packumentPrefix + parent.name)) return

  // All branches share one set, even if a cached parent expires.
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
        const result = await getPackument(ctx, {boundContext, depsLimit, prefetch: true})
        if (result.deps?.length) await warmupDepPackuments(ctx, boundContext, result.deps, depth - 1, traversal)
      } finally {
        if (hooks) await hooks
      }
    })
    if (!accepted) break
  }
}

const maxEntryLength = encodedPackageLength + 1 + maxVersionLength
const plainEntry = /^[a-z0-9._-]+@[^@/]+$/i
const scopedEntry = /^(@[a-z0-9._-]+)(?:%2f|\/)([a-z0-9._-]+)@([^@/]+)$/i

const parseEntry = entry => {
  if (typeof entry !== 'string' || entry.length > maxEntryLength) throw httpError(BAD_REQUEST)
  if (entry[0] === '@') {
    const match = scopedEntry.exec(entry)
    if (!match || match[2] === '.' || match[2] === '..') throw httpError(BAD_REQUEST)
    return {entry, name: match[1] + '/' + match[2], version: match[3], policy: undefined}
  }
  if (!plainEntry.test(entry)) throw httpError(BAD_REQUEST)
  const at = entry.indexOf('@')
  const name = entry.slice(0, at)
  if (name === '.' || name === '..') throw httpError(BAD_REQUEST)
  return {entry, name, version: entry.slice(at + 1), policy: undefined}
}

// Bound outstanding packuments per request, including when the cache is disabled.
const checkBulk = async (ctx, res, data, {registry, rules, token}) => {
  const {bulkConcurrency = defaults.bulkConcurrency, bulkMaxEntries = defaults.bulkMaxEntries} = ctx.config?.performance || {}
  if (!Array.isArray(data) || data.length > bulkMaxEntries) throw httpError(BAD_REQUEST)
  const pipeline = ctx.pipelines?.get(rules) || await getPipeline(rules)
  // Extensions see the requested version. Only built-ins can share a package lookup.
  const shared = !pipeline.some(step => isExtension(step) || step[1]?.age)
  const groups = shared && new Map()
  const jobs = []
  const entries = shared && data.length > 1 ? [...new Set(data)] : data
  let last
  const items = entries.map(entry => {
    const item = parseEntry(entry)
    const {name, version} = item
    if (!fitsName(name) || version.length > maxVersionLength) throw httpError(BAD_REQUEST)
    if (!shared) jobs.push([item])
    else {
      // Consecutive versions of one package need only one map lookup.
      if (last?.[0].name !== name) last = groups.get(name)
      if (!last) {
        last = []
        groups.set(name, last)
        jobs.push(last)
      }
      last.push(item)
    }
    return item
  })

  // A slow registry occupies one slot. Each worker drains synchronous hits before waiting.
  let i = 0
  const work = async lookup => {
    let common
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
  // Share only the synchronous start. Custom loggers and stores can change rules on lookup.
  const reuse = shared && !ctx.logger && (ctx.cacheScope?.views || isNoCache(ctx))
  let initial
  while (i < jobs.length && workers.length < bulkConcurrency && !res.destroyed && !res.writableEnded) {
    if (reuse && !initial) initial = policyBatch(ctx, pipeline)
    workers.push(work(initial))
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
  const encoding = req.headers?.['content-encoding']
  if (encoding && encoding.toLowerCase() !== 'identity') throw httpError(BAD_REQUEST)
  const data = await req.json(ctx.config?.performance?.bulkMaxBytes || defaults.bulkMaxBytes)
  const result = await checkBulk(ctx, res, data, {registry, rules, token})
  if (res.destroyed || res.writableEnded) return
  req.timed = true
  res.json(result)
}

const serveTarball = async (ctx, {name, version, registry, authorization}, decisions, res, {next, req, proxyTarballs}) => {
  const decision = decisions.get(version)
  if (decision === undefined) return next(httpError(NOT_FOUND))
  if (decision.policy === 'deny') return next(httpError(ACCESS_DENIED))
  if (decision.policy === 'warn') log(ctx, 'warn', `${name}@${version}`, 'warned by', decision.pluginName)

  const url = `${name}/-/${name.slice(name.indexOf('/') + 1)}-${version}.tgz`
  const forwarded = proxyTarballs && authorization ? {...ctx.forwarded, authorization} : ctx.forwarded
  const download = proxyTarballs ? downloadEncoding(req.headers) : undefined
  let tarball = checkTarball(ctx, {registry, url, forwarded, download}, res)
  if (tarball.then) tarball = await tarball
  if (proxyTarballs) {
    return sendRequest(ctx, {url: tarball, method: req.method, forwarded, download, followRedirects: true, streamTo: res, tarball: true})
  }
  return res.writeHead(FOUND, {Location: tarball}).end()
}

const prefetchDeps = (ctx, boundContext, result, queue, {depth, limit}) => {
  if (ctx.cacheScope?.views?.warm(boundContext, result, limit)) return
  const background = {...ctx, logExtra: {...ctx.logExtra, scope: 'prefetch'}}
  const parent = boundContext.logger ? {...boundContext, logger: bindLogger(background)} : boundContext
  const traversal = {queue, limit: limit + 1, seen: new Set([parent.name])}
  warmupDepPackuments(background, parent, result.deps, depth, traversal)
    .catch(e => log(background, 'warn', 'prefetch error', e.message, e.stack))
}

const compress = async (ctx, packumentPrefix, name, result) => {
  const {headers, body} = result
  const buffer = await shareInFlight(ctx, 'gzip:' + headers.etag, () => time(ctx, gzip, `gzip packument ${name}`, body))
  const response = {body: buffer, headers: {...headers, 'content-encoding': 'gzip', 'content-length': buffer.length}}
  ctx.cacheScope?.views?.compress(packumentPrefix + name, result, response)
  return response
}

const archiveVersion = (ctx, name, archive) => {
  const prefix = name.slice(name.lastIndexOf('/') + 1) + '-'
  if (!archive.startsWith(prefix)) return
  const version = archive.slice(prefix.length)
  if (isVersion(version, ctx.cacheScope?.semver)) return version
}

const lookup = (ctx, boundContext, {version, depth, limit}, base) => {
  const prefetch = depth > 0 && !isNoCache(ctx)
  if (prefetch) warmupPipeline(ctx, boundContext.pipeline, boundContext)
  // Count the root once so a cycle back to it consumes no dependency slot.
  const depsLimit = prefetch && !version && limit ? limit + 1 : 0
  return getPackument(ctx, {boundContext, depsLimit, check: !!version, base: version ? undefined : base || ''})
}

export const firewall = ({base, record, registry, rules, entrypoint, token, proxyTarballs, queue = createWarmupQueue()}) => {
  const metadata = (ctx, options, res, result, boundContext) => {
    const {req, name} = options
    if (record && !ctx.forwarded && (token || !req.headers.authorization)) record(ctx, base, name)
    const {etag, vary} = result.headers
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(NOT_MODIFIED, {etag, vary}).end()
      return
    }
    if (result.deps.length) prefetchDeps(ctx, boundContext, result, queue, options)
    if (!acceptsGzip(req.headers['accept-encoding'])) return result
    if (result.gzip) return result.gzip
    const response = compress(ctx, boundContext.packumentPrefix, name, result)
    // Keep the plain response available to late arrivals only while gzip is running.
    if (result.pendingKey) {
      result.gzip = response
      shareInFlight(ctx, result.pendingKey, () => Promise.resolve(result), response)
    }
    return response
  }

  return async (ctx, req, res, next) => {
    const {routeParams: {name, org, archive}, method} = req
    req.timed = true

    if (method !== 'GET' && method !== 'HEAD') {
      return next(httpError(METHOD_NOT_ALLOWED))
    }

    const version = archive ? archiveVersion(ctx, name, archive) : req.routeParams.version
    if (archive && !version) return next(httpError(NOT_FOUND))

    const options = {org, name, version, rules, registry, token, entrypoint, req}
    let boundContext = getBoundContext(ctx, options)
    if (boundContext.then) boundContext = await boundContext
    // Use the same prefetch budget before and after the registry read.
    options.depth = ctx.config.prefetch.depth
    options.limit = ctx.config.prefetch.limit
    let result = lookup(ctx, boundContext, options, base)
    if (result.then) {
      result = await result
      if (res.destroyed || res.writableEnded) return
    }
    if (version) return serveTarball(ctx, boundContext, result.decisions, res, {next, req, proxyTarballs})
    if (!result.body) return next(httpError(NOT_FOUND))

    let response = metadata(ctx, options, res, result, boundContext)
    if (!response) return
    if (response.then) response = await response
    res.writeHead(OK, response.headers)
    res.end(method === 'GET' ? response.body : undefined)
  }
}
