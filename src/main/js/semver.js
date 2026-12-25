import {defaults} from './performance.js'

export const maxVersionLength = 256
const maxRangeLength = 4096
const maxTerms = 64

// The firewall uses strict versions, with partial versions and wildcards in ranges only.
// Delimiters separate disjoint runs. Check dotted identifiers without nested repetitions.
const version = /^v?(\d+|[xX*])(?:\.(\d+|[xX*])(?:\.(\d+|[xX*])(?:-([0-9a-zA-Z.-]+))?)?)?(?:\+([0-9a-zA-Z.-]+))?$/
const emptyId = s => s && (s.startsWith('.') || s.endsWith('.') || s.includes('..'))

const invalidPre = pre => emptyId(pre) || pre && pre.split('.').some(id => /^0\d+$/.test(id))
const isWildcard = part => part === 'x' || part === 'X' || part === '*'

const precisionOf = (match, truncate) => {
  let precision = 0
  for (let i = 1; i <= 3; i++) {
    const part = match[i]
    if (!part || isWildcard(part)) {
      if (truncate) break
      continue
    }
    if (i !== precision + 1 || (part.length > 1 && part[0] === '0') || !Number.isSafeInteger(+part)) return null
    precision++
  }
  return precision
}

const parse = (input, partial = false, truncate = false) => {
  // Range parsing already checked for control characters.
  if (typeof input !== 'string' || input.length > maxVersionLength) return null
  if (!partial && /[^\x20-\x7e]/.test(input)) return null
  const match = version.exec(partial ? input : input.trim())
  if (!match) return null
  const [, major, minor, patch, pre, build] = match
  if (invalidPre(pre) || emptyId(build)) return null
  const precision = precisionOf(match, truncate)
  if (precision === null || (!partial && precision !== 3)) return null
  return {
    major: precision >= 1 ? +major : 0,
    minor: precision >= 2 ? +minor : 0,
    patch: precision === 3 ? +patch : 0,
    pre: precision === 3 ? pre : undefined,
    precision
  }
}

// In a short numeric release every component fits in a safe integer.
const safeDigits = String(Number.MAX_SAFE_INTEGER).length - 1
const release = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
const shortRelease = value => value.length <= safeDigits && release.test(value)

// The short release expression guarantees three numeric components.
const numeric = value => {
  let major = 0, minor = 0, patch = 0
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '.') {
      major = minor
      minor = patch
      patch = 0
    } else patch = patch * 10 + Number(value[i])
  }
  return {major, minor, patch, pre: undefined, precision: 3}
}

// Validation, comparison and advisory matching often read the same versions.
export const createSemverCache = ({versionCacheSize, rangeCacheSize} = defaults) =>
  ({versions: new Map(), ranges: new Map(), configured: new Map(), versionCacheSize, rangeCacheSize})

const standalone = createSemverCache()

// A scan larger than the cache would evict its own hits on every pass.
export const versionScan = (cache = standalone, count) =>
  cache.versionCacheSize && count > cache.versionCacheSize ? {...cache, scan: true} : cache

export const parsedVersion = (value, cache = standalone) => {
  if (typeof value !== 'string' || value.length > maxVersionLength) return null
  const {versions, versionCacheSize} = cache
  const hit = versions.get(value)
  if (hit) return hit
  const result = shortRelease(value) ? numeric(value) : parse(value)
  if (result && versionCacheSize) {
    if (versions.size === versionCacheSize) {
      if (cache.scan) return result
      versions.clear()
    }
    versions.set(value, result)
  }
  return result
}

const core = (a, b) => a.major - b.major || a.minor - b.minor || a.patch - b.patch

// Compare distinct identifiers without rounding long numeric prereleases.
const compareId = (x, y) => {
  const numeric = /^\d+$/.test(x)
  if (numeric !== /^\d+$/.test(y)) return numeric ? -1 : 1
  if (numeric && x.length !== y.length) return x.length < y.length ? -1 : 1
  return x < y ? -1 : 1
}

const order = (a, b) => {
  const diff = core(a, b)
  if (diff || a.pre === b.pre) return Math.sign(diff)
  if (!a.pre || !b.pre) return a.pre ? -1 : 1
  const left = a.ids || (a.ids = a.pre.split('.'))
  const right = b.ids || (b.ids = b.pre.split('.'))
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const x = left[i], y = right[i]
    if (x !== y) return compareId(x, y)
  }
  return Math.sign(left.length - right.length)
}

const compare = (left, right, cache) => {
  const a = parsedVersion(left, cache), b = parsedVersion(right, cache)
  if (!a || !b) throw new TypeError('Invalid version')
  return order(a, b)
}

// Carets advance the first nonzero field, stopping at the last specified field.
const nextBound = (op, {major, minor, patch, precision}) => {
  if (precision === 1 || (op === '^' && major)) return {major: major + 1, minor: 0, patch: 0}
  if (precision === 2 || op === '~' || minor) return {major, minor: minor + 1, patch: 0}
  return {major, minor, patch: patch + 1}
}

// Expand shorthand into bounds. An exclusive upper bound ends in -0 to
// exclude prereleases of the next version even within a compound range.
const expand = (op, v) => {
  const {precision} = v
  if (!precision) return op === '<' || op === '>' ? [['<', {...v, pre: '0'}]] : []
  if (precision === 3 && op !== '^' && op !== '~') return [[op, v]]

  if (op === '>=') return [['>=', v]]
  if (op === '<') return [['<', {...v, pre: '0'}]]
  const next = nextBound(op, v)
  if (op === '>') return [['>=', next]]
  next.pre = '0'
  return op === '<=' ? [['<', next]] : [['>=', v], ['<', next]]
}

const parseTerm = (term, hyphen) => {
  const prefix = /^(?:[<>]=?|~>?|[=^])/.exec(term)?.[0] || ''
  const op = prefix === '~>' ? '~' : prefix || '='
  const v = parse(term.slice(prefix.length), true, hyphen || op === '^' || op === '~')
  return v && expand(op, v)
}

const isZero = v => !v.major && !v.minor && !v.patch && !v.pre

const parseSet = (terms, hyphen) => {
  const result = []
  for (const term of terms) {
    if (!term) continue
    const bounds = parseTerm(term, hyphen)
    if (!bounds) return null
    for (const [operator, bound] of bounds) {
      if (![bound.major, bound.minor, bound.patch].every(Number.isSafeInteger)) return null
      if (operator !== '>=' || !isZero(bound)) result.push([operator, bound])
    }
  }
  return result
}

// Charge every term before expansion, including wildcards and empty alternatives.
const parseRange = (range, policy) => {
  if (/[^\t\x20-\x7e]/.test(range)) return null
  const parts = range.replace(/[ \t]+/g, ' ').split('||', maxTerms + 1)
  if (parts.length > maxTerms) return null
  const sets = []
  let count = 0
  for (const part of parts) {
    const input = part.trim()
    const pair = input.split(' - ', 3)
    if (pair.length > 2 || policy && !input) return null
    const hyphen = pair.length === 2
    const terms = hyphen ? ['>=' + pair[0], '<=' + pair[1]]
      : input.replace(/([<>=~^]) /g, '$1').split(' ', maxTerms - count + 1)
    count += terms.length
    if (count > maxTerms) return null
    const set = parseSet(terms, hyphen)
    if (!set) return null
    sets.push(set)
  }
  return {sets: sets.some(set => !set.length) ? [[]] : sets, count}
}

export const isVersion = (value, cache) => typeof value === 'string' && (
  shortRelease(value) || !!parsedVersion(value, cache) && value === value.trim()
)

// npm treats an empty alternative as "*". Require an explicit wildcard in firewall rules.
const withinLimit = range => typeof range === 'string' && range.length <= maxRangeLength
export const policyRange = range => withinLimit(range) ? parseRange(range, true) : null

const compile = (range, {ranges, configured, rangeCacheSize} = standalone) => {
  if (!withinLimit(range)) return null
  const hit = configured.get(range) || ranges.get(range)
  if (hit) return hit
  const sets = parseRange(range, false)?.sets
  if (!sets) return null
  if (!rangeCacheSize) return sets
  if (ranges.size === rangeCacheSize) ranges.delete(ranges.keys().next().value)
  ranges.set(range, sets)
  return sets
}

const accepts = (op, diff) => {
  switch (op) {
    case '=': return diff === 0
    case '>': return diff > 0
    case '>=': return diff >= 0
    case '<': return diff < 0
    case '<=': return diff <= 0
  }
}

// A comparator that fails even at the favorable endpoint rules out the entire set.
export const rangeOverlap = (keys, cache) => {
  let min = parsedVersion(keys[0], cache), max = min
  for (let i = 1; i < keys.length; i++) {
    const v = parsedVersion(keys[i], cache)
    if (order(v, min) < 0) min = v
    else if (order(v, max) > 0) max = v
  }
  return sets => sets.some(set => set.every(([op, bound]) => {
    if (op === '=') return order(min, bound) <= 0 && order(max, bound) >= 0
    return accepts(op, order(op[0] === '<' ? min : max, bound))
  }))
}

const matches = (v, set) => {
  let allowed = !v.pre
  for (const term of set) {
    const bound = term[1]
    if (!accepts(term[0], order(v, bound))) return false
    // A prerelease needs an explicit prerelease comparator on its own major.minor.patch.
    if (bound.pre && !core(v, bound)) allowed = true
  }
  return allowed
}

export const matchSets = (v, sets) => {
  if (!v || !sets) return false
  for (const set of sets) if (matches(v, set)) return true
  return false
}

const satisfies = (version, range, cache) => matchSets(parsedVersion(version, cache), compile(range, cache))

// Each package owns its list. Index exact releases and compile other ranges only when reached.
export const rangeMatcher = (ranges, invert) => {
  const exact = ranges.length > 1 ? new Set(ranges.filter(shortRelease)) : undefined
  if (exact?.size) ranges = ranges.filter(range => !exact.has(range))
  return (value, cache) => {
    const v = parsedVersion(value, cache)
    if (exact?.size && v && !v.pre) {
      const key = shortRelease(value) ? value : `${v.major}.${v.minor}.${v.patch}`
      if (exact.has(key)) return !invert
    }
    for (let i = 0; i < ranges.length; i++) {
      if (typeof ranges[i] === 'string') ranges[i] = compile(ranges[i], cache)
      if (matchSets(v, ranges[i])) return !invert
    }
    return invert
  }
}

const validRange = range => {
  const sets = compile(range)
  if (!sets) return null
  const alternatives = sets.map(set => {
    const terms = new Set(set.map(([op, v]) =>
      (op === '=' ? '' : op) + [v.major, v.minor, v.patch].join('.') + (v.pre ? '-' + v.pre : '')
    ))
    return terms.has('<0.0.0-0') ? '<0.0.0-0' : [...terms].join(' ')
  })
  return alternatives.filter(s => s !== '<0.0.0-0').join('||') || alternatives[0] || '*'
}

export const semver = {compare, satisfies, validRange}
