import {semver} from '../../semver.js'
import {setFnName} from '../../util.js'
import {negated} from '../engine/rules.js'
import {isOsi} from './osi.js'
import {matchByName, matchByOrg} from './names.js'

export * from './names.js'

export const testFilter = ({rule, entry, boundContext = {}, options = rule}) => {
  const filter = options.filter || defaultFilter
  return filter({
    ...entry, ...boundContext, rule, // legacy filter contract
    entry, boundContext, options     // new recommended
  })
}

export const stdPlugin = async args => !!await testFilter(args) && (args.options || args.rule).policy

setFnName(stdPlugin, 'std-plugin')

const signed = (match, invert) => invert && match !== undefined ? !match : match

export const defaultFilter = ({options: opts, boundContext: {org}, entry: { name, version, time, license, _npmUser }, now}, cache, nameMatch, orgMatch) => {
  // Absent predicates return undefined. Only an explicit true (OR) or false (AND) decides early.
  const decisive = opts.cond === 'or'
  const not = opts[negated]
  if (typeof nameMatch === 'function') nameMatch = nameMatch(version, cache)
  if ((nameMatch ?? matchByName(opts, name, version, cache)) === decisive ||
      (orgMatch ?? matchByOrg(opts, org)) === decisive ||
      signed(matchByLicense(opts, license), not?.license) === decisive ||
      signed(matchByUsername(opts, _npmUser), not?.username) === decisive) return decisive
  if (signed(matchByAge(opts, time, now), not?.age) === decisive ||
      signed(matchByDateRange(opts, time), not?.dateRange) === decisive ||
      signed(matchByVersion(opts, version, cache), not?.version) === decisive) return decisive
  return !decisive
}

export const matchByAge = (opts, time, now) => {
  if (!opts.age) return
  if (now === undefined) now = Date.now()
  const day = 24 * 3600 * 1000

  // Flat rules historically treated a zero upper bound as unbounded.
  const max = opts[negated] ? opts.age[1] ?? Infinity : opts.age[1] || Infinity
  return time <= now - opts.age[0] * day && time >= now - max * day
}

export const matchByDateRange = (opts, time) => opts.dateRange && time >= opts.dateRange[0] && time <= opts.dateRange[1]

export const matchByLicense = (opts, license) => {
  if (!opts.license) return
  if (typeof license !== 'string') return false
  const id = license.toLowerCase()
  for (const pattern of opts.license) {
    if (pattern === 'osi' ? isOsi(id) : pattern === id) return true
  }
  return false
}

export const matchByUsername = (opts, user) => opts.username && typeof user?.name === 'string' && opts.username.includes(user.name.toLowerCase())

export const matchByVersion = (opts, version, cache) => opts.version && semver.satisfies(version, opts.version, cache)

export default stdPlugin
