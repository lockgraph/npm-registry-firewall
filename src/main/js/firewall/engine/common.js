import {mapValuesAsync, normalizePath} from '../../util.js'
import {getCtx} from '../../als.js'
import {logger} from '../../logger.js'
import {getConfig} from '../../config.js'
import {cachePrefix} from '../../cache.js'
import {isVersion} from '../../semver.js'
import {InvalidAdvisoryRange} from '../plugins/audit.js'
import {getPipeline} from './plugins.js'
import {BAD_GATEWAY, httpError} from '../../http/error.js'

export {getPipeline, normalizePipeline} from './plugins.js'

const getAuth = (token, auth) => token
  ? token?.startsWith('Bearer')
    ? token
    :`Bearer ${token}`
  : auth

export const getBoundContext = async ({name, version, rules, plugins, registry, token, entrypoint: _entrypoint, req = {headers: {}, base: ''}}) => {
  const config = getConfig()
  const org = name.charAt(0) === '@' ? name.slice(0, (name.indexOf('/') + 1 || name.indexOf('%') + 1) - 1) : null
  const authorization = getAuth(token, req.headers['authorization'])
  const packumentPrefix = cachePrefix('packument', registry, authorization)
  const entrypoint = _entrypoint || normalizePath(`${config?.server?.entrypoint || ''}${req.base}`)
  const pipeline = getCtx().pipelines?.get(rules) || await getPipeline(rules, plugins)

  return { registry, entrypoint, authorization, packumentPrefix, name, org, version, pipeline, rules, logger }
}

export const getDirectives = ({packument, rules, boundContext}) =>
  mapValuesAsync(packument.versions, (entry, key) => {
    // Rules use entry.version, while directives are indexed by the registry key.
    if (entry?.version !== key || !isVersion(key)) throw httpError(BAD_GATEWAY)
    return getDirective({
      entry: {
        ...entry,
        time: Date.parse(packument.time[entry.version])
      },
      rules,
      boundContext
    })
  })

// `directive` is a matched `rule`
export const getDirective = async ({rules, entry, boundContext}) => {
  const pipeline = boundContext?.pipeline || await getPipeline(rules)

  for (const [plugin, options, rule] of pipeline) {
    const pluginName = plugin.name

    try {
      const policy = await plugin({rule, entry, options, boundContext})
      if (policy) return {rule, options, pluginName, policy}
    } catch (e) {
      if (e instanceof InvalidAdvisoryRange) throw httpError(BAD_GATEWAY)
      logger.error(`Error in plugin ${pluginName}`, e)
    }
  }
  return false
}

export const getPolicy = (directives, version) => directives[version]?.policy
