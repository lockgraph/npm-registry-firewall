import {semver} from '../../semver.js'
import {setFnName} from '../../util.js'
import {negated, plainPattern} from '../engine/rules.js'
import {isOsi} from './osi.js'
import {matchPackageName, matchByName, matchByOrg} from './names.js'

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

const deferred = Symbol('deferred')
const stateless = p => !p.global && !p.sticky
const fixedName = p => typeof p === 'string' ? p.indexOf('@', 1) < 0 : stateless(p)
const checkedName = p => plainPattern(p) && fixedName(p)
const checkedOrg = p => plainPattern(p) && stateless(p)

// Snapshots contain only validated copies. Stateful patterns still run per release.
export const packageMatches = (opts, name, org, snapshot) => {
  const match = {name: matchPackageName(opts, name, true), org: undefined, skip: false, last: undefined}
  if (match.name === undefined && opts.name?.every(snapshot ? fixedName : checkedName)) match.name = deferred
  if (opts.org?.every(p => typeof p === 'string')) match.org = matchByOrg(opts, org)
  else if (opts.org?.every(snapshot ? stateless : checkedOrg)) match.org = deferred
  return match
}

const signed = (match, invert) => invert && match !== undefined ? !match : match

// Only a single static AND rule can reuse these checks. Keep one result per field per package.
export const metadataMismatch = opts => {
  if (!opts.license && !opts.username) return
  const not = opts[negated]
  let previous, license, username
  return entry => {
    if (!previous || previous.license !== entry.license) {
      license = signed(matchByLicense(opts, entry.license), not?.license)
    }
    if (!previous || previous._npmUser?.name !== entry._npmUser?.name) {
      username = signed(matchByUsername(opts, entry._npmUser), not?.username)
    }
    previous = entry
    return license === false || username === false
  }
}

const publicationTime = (entry, timestamp) => {
  if (timestamp === undefined) return entry.time
  return typeof timestamp === 'function' ? timestamp() : timestamp
}

export const defaultFilter = ({entry, options, boundContext, now}, cache, matched, timestamp) =>
  matchEntry({boundContext, now, timestamp}, entry, options, cache, matched)

export const matchEntry = ({boundContext: {org} = {}, now, timestamp}, entry, opts, cache, matched) => {
  const {name, version, license, _npmUser} = entry
  // Absent predicates return undefined. Only an explicit true (OR) or false (AND) decides early.
  const decisive = opts.cond === 'or'
  const not = opts[negated]
  if (matched?.name === deferred) {
    matched.name = matchByName(opts, name)
    matched.skip = !decisive && !matched.name
  }
  let nameMatch = matched?.name
  if (typeof nameMatch === 'function') nameMatch = nameMatch(version, cache)
  if ((nameMatch ?? matchByName(opts, name, version, cache)) === decisive) return decisive
  if (matched?.org === deferred) {
    matched.org = matchByOrg(opts, org)
    matched.skip = !decisive && !matched.org && (!opts.name || matched.name === true)
  }
  if ((matched?.org ?? matchByOrg(opts, org)) === decisive ||
      signed(matchByLicense(opts, license), not?.license) === decisive ||
      signed(matchByUsername(opts, _npmUser), not?.username) === decisive ||
      signed(matchByVersion(opts, version, cache), not?.version) === decisive) return decisive
  if (opts.age || opts.dateRange) {
    const time = publicationTime(entry, timestamp)
    if (signed(matchByAge(opts, time, now), not?.age) === decisive ||
        signed(matchByDateRange(opts, time), not?.dateRange) === decisive) return decisive
  }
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
