import {semver} from '../../semver.js'
import {setFnName} from '../../util.js'

export const testFilter = ({rule, entry, boundContext = {}, options = rule}) => {
  const filter = options.filter || defaultFilter
  return filter({
    ...entry, ...boundContext, rule, // legacy filter contract
    entry, boundContext, options     // new recommended
  })
}

export const stdPlugin = async args => !!await testFilter(args) && (args.options || args.rule).policy

setFnName(stdPlugin, 'std-plugin')

export const defaultFilter = ({options: opts, boundContext: {org}, entry: { name, version, time, license, _npmUser }, now}, cache, nameMatch) => {
  // Absent predicates return undefined. Only an explicit true (OR) or false (AND) decides early.
  const decisive = opts.cond === 'or'
  if ((nameMatch ?? matchByName(opts, name, version, cache)) === decisive ||
      matchByOrg(opts, org) === decisive ||
      matchByLicense(opts, license) === decisive ||
      matchByUsername(opts, _npmUser) === decisive) return decisive
  if (matchByAge(opts, time, now) === decisive ||
      matchByDateRange(opts, time) === decisive ||
      matchByVersion(opts, version, cache) === decisive) return decisive
  return !decisive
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

// A package-wide check stops at regexes or matching name@range predicates.
export const matchPackageName = (opts, name) => checkName(opts, name, true)
export const mayMatchName = (opts, name) => opts.cond === 'or' || matchPackageName(opts, name) !== false
export const matchByName = (opts, name, version, cache) => checkName(opts, name, false, version, cache)

const matchName = (pattern, name, packageOnly, version, cache) => {
  if (pattern instanceof RegExp) return packageOnly ? undefined : testPattern(pattern, name)
  const at = pattern.indexOf('@', 1)
  if (at < 0) return matchString(pattern, name)
  if (!matchString(pattern.slice(0, at), name)) return false
  if (!packageOnly) return semver.satisfies(version, pattern.slice(at + 1), cache)
}

const checkName = (opts, name, packageOnly, version, cache) => {
  if (!opts.name) return
  for (const pattern of opts.name) {
    const match = matchName(pattern, name, packageOnly, version, cache)
    if (match !== false) return match
  }
  return false
}

export const matchByAge = (opts, time, now) => {
  if (!opts.age) return
  if (now === undefined) now = Date.now()
  const day = 24 * 3600 * 1000

  return time <= now - opts.age[0] * day && time >= now - (opts.age[1] * day || Infinity)
}

export const matchByDateRange = (opts, time) => opts.dateRange && time >= opts.dateRange[0] && time <= opts.dateRange[1]

export const matchByLicense = (opts, license) => opts.license?.includes(license?.toLowerCase())

export const matchByUsername = (opts, _npmUser) => opts.username?.includes(_npmUser?.name?.toLowerCase())

export const matchByVersion = (opts, version, cache) => opts.version && semver.satisfies(version, opts.version, cache)

export default stdPlugin
