import {isPolicyRange, semver} from '../../semver.js'
import {request} from '../../http/index.js'
import {cachePrefix, withCache} from '../../cache.js'
import {asArray, makeDeferred, setFnName, tryQueue} from '../../util.js'
import {logger} from '../../logger.js'

const severityOrder = ['critical', 'high', 'moderate', 'low', 'any' ]

export class InvalidAdvisoryRange extends Error {}

export const auditPlugin = async ({entry: {name, version}, options = {}, boundContext: {registry}}) => {
  options.any = options.any || options['*']
  const advisories = await getAdvisories(name, options.registry || registry)
  const vulns = advisories.filter(({vulnerable_versions}) => semver.satisfies(version, vulnerable_versions))
  const worst = Math.min(...vulns.map(({severity}) => severityOrder.indexOf(severity)))
  const directive = worst !== -1 && options[severityOrder.slice(worst).find(l => options[l])]

  return directive || false
}

auditPlugin.warmup = ({name, registry}) => {
  logger.debug('audit: warming up cache for', name)
  return getAdvisories(name, registry)
}

setFnName(auditPlugin, 'audit-plugin')

const getAdvisories = async (name, registry) => {
  const registries = asArray(registry)
  const args = registries.map(r => [name, r])

  return tryQueue(getAdvisoriesDebounced, ...args)
}

const queues = new Map()
const waiting = []
let available = 10

const getAdvisoriesDebounced = async (name, registry) =>
  withCache(cachePrefix('audit', registry) + name, () => {
    const {promise, resolve, reject} = makeDeferred()
    const batch = queues.get(registry) || []
    batch.push({name, resolve, reject})
    if (batch.length === 1) {
      queues.set(registry, batch)
      processQueue(batch, registry)
    }
    return promise
  }, 3600_000)

const processQueue = async (batch, registry) => {
  // Reserve one slot per batch. A different registry may release the next slot.
  if (available) available--
  else await new Promise(resolve => waiting.push(resolve))
  await new Promise(r => setTimeout(r, 5))
  queues.delete(registry)

  try {
    const names = batch.map(({name}) => name)
    logger.info('audit: fetching advisories for', names)
    const advisories = await getAdvisoriesBatch(names, registry)
    if (!advisories || typeof advisories !== 'object' || Array.isArray(advisories)) {
      throw new InvalidAdvisoryRange('Invalid audit response')
    }
    for (const {name, resolve, reject} of batch) {
      const entries = Object.prototype.hasOwnProperty.call(advisories, name) ? advisories[name] : []
      if (!Array.isArray(entries) || entries.some(entry => !isPolicyRange(entry?.vulnerable_versions))) {
        reject(new InvalidAdvisoryRange('Invalid version range in audit response'))
      } else {
        resolve(entries)
      }
    }
  } catch (e) {
    batch.forEach(({reject}) => reject(e))
  } finally {
    if (waiting.length) waiting.shift()()
    else available++
  }
}

export const getAdvisoriesBatch = async (batch = [], registry) => {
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
  const {body} = await request({
    method: 'POST',
    url: `${registry}/-/npm/v1/security/advisories/bulk`,
    data,
    headers,
    gzip: true
  })

  return JSON.parse(body)
}

export default auditPlugin
