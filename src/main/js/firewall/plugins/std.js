import {semver} from '../../semver.js'
import {setFnName} from '../../util.js'

export const stdPlugin = async ({rule, entry, boundContext = {}, options = rule}) => {
  const filter = options.filter || defaultFilter
  const matched = await filter({
    ...entry, ...boundContext, rule, // legacy filter contract
    entry, boundContext, options     // new recommended
  })

  return !!matched && options.policy
}

setFnName(stdPlugin, 'std-plugin')

export const defaultFilter = ({options: opts, boundContext: {org}, entry: { name, version, time, license, _npmUser, dependencies = {} }, now = Date.now()}) => {
  const matches = [
    matchByName(opts, name, version),
    matchByOrg(opts, org),
    matchByLicense(opts, license),
    matchByUsername(opts, _npmUser),
    matchByAge(opts, time, now),
    matchByDateRange(opts, time),
    matchByVersion(opts, version),
    matchByDepsCount(opts, Object.keys(dependencies).length)
  ]

  return opts.cond === 'or'
    ? matches.some(v => v === true)
    : !matches.some(v => v === false)
}

// Only rule strings define wildcards. Each star consumes at least one character.
const matchString = (pattern, value) => {
  if (!pattern.includes('*')) return pattern === value
  if (typeof value !== 'string') return false
  const parts = pattern.toLowerCase().split('*')
  value = value.toLowerCase()
  const last = parts.pop()
  if (!value.startsWith(parts[0]) || !value.endsWith(last)) return false
  let pos = parts[0].length
  for (let i = 1; i < parts.length; i++) {
    const next = value.indexOf(parts[i], pos + 1)
    if (next === -1) return false
    pos = next + parts[i].length
  }
  return pos < value.length - last.length
}

const testPattern = (pattern, value) => {
  if (pattern.global || pattern.sticky) pattern.lastIndex = 0
  return pattern.test(value)
}

export const matchByOrg = (opts, org) =>
  opts.org?.some(n => {
    if (!org) return false
    const bare = org[0] === '@' ? org.slice(1) : org
    if (n instanceof RegExp) return testPattern(n, bare) || testPattern(n, org)
    return matchString(n, n[0] === '@' ? org : bare)
  })

export const matchByName = (opts, name, version) =>
  opts.name?.some(n => {
    if (n instanceof RegExp) return testPattern(n, name)
    const at = n.indexOf('@', 1)
    if (at === -1) return matchString(n, name)
    return matchString(n.slice(0, at), name) && semver.satisfies(version, n.slice(at + 1))
  })

export const matchByAge = (opts, time, now) => {
  const day = 24 * 3600 * 1000

  return opts.age && time <= now - opts.age[0] * day && time >= now - (opts.age[1] * day || Infinity)
}

export const matchByDateRange = (opts, time) => opts.dateRange && time >= opts.dateRange[0] && time <= opts.dateRange[1]

export const matchByLicense = (opts, license) => opts.license?.includes(license?.toLowerCase())

export const matchByUsername = (opts, _npmUser) => opts.username?.includes(_npmUser?.name?.toLowerCase())

export const matchByVersion = (opts, version) => opts.version && semver.satisfies(version, opts.version)

export const matchByDepsCount = (opts, count) => opts.depsCount && count >= (opts.depsCount[0] ?? 0) && count <= (opts.depsCount[1] ?? Infinity)

export default stdPlugin
