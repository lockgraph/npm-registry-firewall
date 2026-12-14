import {defaults} from './performance.js'

const maxVersionLength = 256
const maxRangeLength = 4096
const maxTerms = 64

// The firewall uses strict versions, with partial versions and wildcards in ranges only.
// Delimiters separate disjoint runs. Check dotted identifiers without nested repetitions.
const version = /^v?(\d+|[xX*])(?:\.(\d+|[xX*])(?:\.(\d+|[xX*])(?:-([0-9a-zA-Z.-]+))?)?)?(?:\+([0-9a-zA-Z.-]+))?$/
const emptyId = s => s && (s.startsWith('.') || s.endsWith('.') || s.includes('..'))

const parse = (input, partial = false, truncate = false) => {
  if (typeof input !== 'string' || input.length > maxVersionLength) return null
  // Only horizontal ASCII whitespace may separate comparators in a range.
  if (!partial && /[^\x20-\x7e]/.test(input)) return null
  const match = version.exec(partial ? input : input.trim())
  if (!match) return null
  const [, major, minor, patch, pre, build] = match
  if (emptyId(pre) || emptyId(build)) return null
  let precision = 0
  for (let i = 1; i <= 3; i++) {
    const part = match[i]
    if (!part || part === 'x' || part === 'X' || part === '*') {
      if (truncate) break
      continue
    }
    if (i !== precision + 1 || (part.length > 1 && part[0] === '0') || !Number.isSafeInteger(+part)) return null
    precision++
  }
  if (!partial && precision !== 3) return null
  if (pre && pre.split('.').some(id => /^0\d+$/.test(id))) return null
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
const release = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

// Validation, comparison and advisory matching often read the same versions.
export const createSemverCache = ({versionCacheSize, rangeCacheSize} = defaults) =>
  ({versions: new Map(), ranges: new Map(), configured: new Map(), versionCacheSize, rangeCacheSize})

const standalone = createSemverCache()
const parsedVersion = (value, {versions, versionCacheSize} = standalone) => {
  if (typeof value !== 'string' || value.length > maxVersionLength) return null
  const hit = versions.get(value)
  if (hit) return hit
  const parts = value.length <= safeDigits && release.exec(value)
  const result = parts
    ? {major: +parts[1], minor: +parts[2], patch: +parts[3], pre: undefined, precision: 3}
    : parse(value)
  if (result && versionCacheSize) {
    if (versions.size === versionCacheSize) versions.clear()
    versions.set(value, result)
  }
  return result
}

const core = (a, b) => a.major - b.major || a.minor - b.minor || a.patch - b.patch

const order = (a, b) => {
  const diff = core(a, b)
  if (diff || a.pre === b.pre) return Math.sign(diff)
  if (!a.pre || !b.pre) return a.pre ? -1 : 1
  const left = a.ids || (a.ids = a.pre.split('.'))
  const right = b.ids || (b.ids = b.pre.split('.'))
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const x = left[i], y = right[i]
    if (x === y) continue
    const numeric = /^\d+$/.test(x)
    if (numeric !== /^\d+$/.test(y)) return numeric ? -1 : 1
    if (numeric && x.length !== y.length) return x.length < y.length ? -1 : 1
    return x < y ? -1 : 1
  }
  return Math.sign(left.length - right.length)
}

const compare = (left, right, cache) => {
  const a = parsedVersion(left, cache), b = parsedVersion(right, cache)
  if (!a || !b) throw new TypeError('Invalid version')
  return order(a, b)
}

// Expand shorthand into bounds. An exclusive upper bound ends in -0 to
// exclude prereleases of the next version even within a compound range.
const expand = (op, v) => {
  const {major, minor, patch, precision} = v
  if (!precision) return op === '<' || op === '>' ? [['<', {...v, pre: '0'}]] : []
  if (precision === 3 && op !== '^' && op !== '~') return [[op, v]]

  if (op === '>=') return [['>=', v]]
  if (op === '<') return [['<', {...v, pre: '0'}]]
  // Carets advance the first nonzero field, stopping at the last specified field.
  let next
  if (precision === 1 || (op === '^' && major)) next = {major: major + 1, minor: 0, patch: 0}
  else if (precision === 2 || op === '~' || minor) next = {major, minor: minor + 1, patch: 0}
  else next = {major, minor, patch: patch + 1}
  if (op === '>') return [['>=', next]]
  next.pre = '0'
  if (op === '<=') return [['<', next]]
  return [['>=', v], ['<', next]]
}

const parseSet = (terms, hyphen) => {
  const result = []
  for (const term of terms) {
    if (!term) continue
    const prefix = /^(?:[<>]=?|~>?|[=^])/.exec(term)?.[0] || ''
    const op = prefix === '~>' ? '~' : prefix || '='
    const v = parse(term.slice(prefix.length), true, hyphen || op === '^' || op === '~')
    if (!v) return null
    for (const [operator, bound] of expand(op, v)) {
      if (![bound.major, bound.minor, bound.patch].every(Number.isSafeInteger)) return null
      if (operator === '>=' && !bound.major && !bound.minor && !bound.patch && !bound.pre) continue
      result.push([operator, bound])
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
    if (policy && !input) return null
    const pair = input.split(' - ', 3)
    if (pair.length > 2) return null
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
  value.length <= safeDigits && release.test(value) || !!parsedVersion(value, cache) && value === value.trim()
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

const matches = (v, set) => {
  let allowed = !v.pre
  for (const [op, bound] of set) {
    const d = order(v, bound)
    if ((op === '=' && d !== 0) ||
        (op === '>' && d <= 0) || (op === '>=' && d < 0) ||
        (op === '<' && d >= 0) || (op === '<=' && d > 0)) return false
    // A prerelease needs an explicit prerelease comparator on its own major.minor.patch.
    if (bound.pre && !core(v, bound)) allowed = true
  }
  return allowed
}

const matchSets = (v, sets) => !!v && !!sets && sets.some(set => matches(v, set))

// Parse a package version once for all advisories in the response.
export const versionMatcher = (version, cache) => {
  const v = parsedVersion(version, cache)
  return sets => matchSets(v, sets)
}

const satisfies = (version, range, cache) => matchSets(parsedVersion(version, cache), compile(range, cache))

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
