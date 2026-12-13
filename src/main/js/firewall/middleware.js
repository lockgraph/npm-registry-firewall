import {createHash} from 'node:crypto'
import {httpError, NOT_FOUND, ACCESS_DENIED, METHOD_NOT_ALLOWED, NOT_MODIFIED, OK, FOUND} from '../http/index.js'
import {getPolicy, getPackument, checkTarball, assertPolicy} from './engine/api.js'
import {dropNullEntries, time, jsonBuffer} from '../util.js'
import {gzip} from '../zip.js'
import {hasHit, hasKey, hasLocalKey, isNoCache, shareInFlight} from '../cache.js'
import {logger} from '../logger.js'
import {getConfig} from '../config.js'
import {isVersion} from '../semver.js'
import {getBoundContext} from './engine/common.js'
import {createWarmupQueue} from './warmup.js'

const acceptsGzip = encoding => {
  const match = encoding?.match(/(?:^|,)\s*gzip\s*(?:;\s*q\s*=\s*([\d.]+)\s*)?(?:,|$)/i)
  return match && (match[1] === undefined || Number(match[1]) > 0)
}

const warmupPlugin = async (plugin, opts, options) => {
  try {
    await plugin.warmup({...opts, ...options})
  } catch (e) {
    logger.error(`Error in plugin ${plugin.name} warmup`, e?.message || String(e))
  }
}

const warmupPipeline = (pipeline, opts) => {
  const tasks = []
  for (const [plugin, options, rule] of pipeline) {
    if (plugin.warmup) tasks.push(warmupPlugin(plugin, opts, options === rule ? undefined : options))
  }
  if (tasks.length) return Promise.all(tasks)
}

const warmupDepPackuments = async (queue, parent, deps, depth, limit, seen) => {
  const {registry, authorization, packumentPrefix, entrypoint, pipeline, rules} = parent
  // Skip prefetching if the parent didn't fit in cache.
  if (!await hasKey(packumentPrefix + parent.name)) return

  // All branches share one set, even if a cached parent expires.
  if (!seen) seen = new Set([parent.name])
  for (const name of deps) {
    if (seen.size >= limit) break
    if (seen.has(name)) continue
    seen.add(name)
    const key = packumentPrefix + name
    if (hasHit(key) || hasLocalKey(key)) continue
    const accepted = queue.add(key, async () => {
      if (hasHit(key) || await hasKey(key)) return
      const org = name.startsWith('@') ? name.split(/\/|%2f/i, 1)[0] : null
      const boundContext = {registry, authorization, packumentPrefix, entrypoint, name, org, pipeline, rules, logger}
      const hooks = warmupPipeline(pipeline, {name, registry, org})
      try {
        const depsLimit = depth > 1 && seen.size < limit ? limit : 0
        const result = await getPackument({boundContext, depsLimit})
        if (result.deps?.length) await warmupDepPackuments(queue, boundContext, result.deps, depth - 1, limit, seen)
      } finally {
        if (hooks) await hooks
      }
    })
    if (!accepted) break
  }
}

export const advisory =  ({registry, rules, token}) => async (req, res, next) => {
  const {routeParams: {name, version}} = req
  const data = version
    ? [`${name}@${version}`]
    : await req.json()

  const result = Object.fromEntries(await Promise.all(data.map(async entry => {
    const atSepPos = entry.indexOf('@', 1)
    const name = entry.slice(0, atSepPos)
    const version = entry.slice(atSepPos + 1)

    return [entry, await assertPolicy({name, version, registry, rules, token})]
  })))

  req.timed = true
  res.json(result)
}

export const firewall = ({registry, rules, entrypoint, token, queue = createWarmupQueue()}) => async (req, res, next) => {
  const {routeParams: {name, org, archive}, method} = req
  req.timed = true

  if (method !== 'GET' && method !== 'HEAD') {
    return next(httpError(METHOD_NOT_ALLOWED))
  }

  let {version} = req.routeParams
  if (archive) {
    const prefix = name.slice(name.lastIndexOf('/') + 1) + '-'
    version = archive.slice(prefix.length)
    if (!archive.startsWith(prefix) || !isVersion(version)) return next(httpError(NOT_FOUND))
  }

  const boundContext = await getBoundContext({org, name, version, rules, registry, token, entrypoint, req})
  const {warmup, warmupLimit} = getConfig()
  const prefetch = warmup > 0 && !isNoCache()
  if (prefetch) warmupPipeline(boundContext.pipeline, boundContext)
  // Count the root once so a cycle back to it consumes no dependency slot.
  const depsLimit = prefetch && !version && warmupLimit ? warmupLimit + 1 : 0
  const {packument, headers, deps, directives} = await getPackument({boundContext, depsLimit})

  if (version) {
    const policy = getPolicy(directives, version)
    if (policy === 'deny') return next(httpError(ACCESS_DENIED))
    if (!packument?.versions[version]) return next(httpError(NOT_FOUND))
    if (policy === 'warn') logger.warn(`${name}@${version}`, 'warned by', directives[version].pluginName)

    const url = `${name}/-/${name.slice(name.indexOf('/') + 1)}-${version}.tgz`
    const tarball = await checkTarball({registry, url})
    return res.writeHead(FOUND, {Location: tarball}).end()
  }

  if (!packument) {
    return next(httpError(NOT_FOUND))
  }

  // The weak validator describes the rewritten JSON across both encodings.
  const body = jsonBuffer(packument)
  const etag = `W/"${createHash('sha256').update(body).digest('hex')}"`
  const vary = headers.vary === '*' ? '*' : [headers.vary, 'Accept-Encoding', 'Authorization'].filter(Boolean).join(', ')
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(NOT_MODIFIED, {etag, vary}).end()
    return
  }
  if (deps.length) warmupDepPackuments(queue, boundContext, deps, warmup, depsLimit)
    .catch(e => logger.warn('warmup error', e.message, e.stack))

  // Packument request
  const isGzip = acceptsGzip(req.headers['accept-encoding'])
  const buffer = isGzip
    ? await shareInFlight('gzip:' + etag, () => time(gzip, `gzip packument ${name}`)(body))
    : body

  res.writeHead(OK, dropNullEntries({
    ...headers,
    'content-length': buffer.length,
    'transfer-encoding': null,
    'content-encoding': isGzip ? 'gzip' : null,
    etag,
    vary,
  }))

  res.end(method === 'GET' ? buffer : undefined)
}
