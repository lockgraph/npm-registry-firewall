// The firewall uses strict versions, with partial versions and wildcards in ranges only.
const version = /^v?(\d+|[xX*])(?:\.(\d+|[xX*])(?:\.(\d+|[xX*])(?:-([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?)?)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/

const parse = (input, partial = false, truncate = false) => {
  if (typeof input !== 'string' || input.length > 256) return null
  // Only horizontal ASCII whitespace may separate comparators in a range.
  if (!partial && /[^\x20-\x7e]/.test(input)) return null
  const match = version.exec(partial ? input : input.trim())
  if (!match) return null
  const [, major, minor, patch, pre] = match
  let precision = 0
  for (let i = 1; i <= 3; i++) {
    const part = match[i]
    if (!part || /[xX*]/.test(part)) {
      if (truncate) break
      continue
    }
    if (i !== precision + 1 || /^0\d/.test(part) || !Number.isSafeInteger(+part)) return null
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

const core = (a, b) => a.major - b.major || a.minor - b.minor || a.patch - b.patch

const order = (a, b) => {
  const diff = core(a, b)
  if (diff || a.pre === b.pre) return Math.sign(diff)
  if (!a.pre || !b.pre) return a.pre ? -1 : 1
  const left = a.pre.split('.')
  const right = b.pre.split('.')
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

const compare = (left, right) => {
  const a = parse(left), b = parse(right)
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

const parseSet = input => {
  const pair = input.split(' - ')
  const terms = pair.length === 2 ? ['>=' + pair[0], '<=' + pair[1]]
    : input.replace(/(<=?|>=?|=|~>?|\^) /g, '$1').split(' ')
  const result = []
  for (const term of terms) {
    if (!term) continue
    const [, op = '=', raw] = /^(<=?|>=?|=|~>?|\^)?(.*)$/.exec(term)
    const v = parse(raw, true, pair.length === 2 || op === '^' || op.startsWith('~'))
    if (!v) return null
    for (const [operator, bound] of expand(op === '~>' ? '~' : op, v)) {
      if (![bound.major, bound.minor, bound.patch].every(Number.isSafeInteger)) return null
      if (operator === '>=' && !bound.major && !bound.minor && !bound.patch && !bound.pre) continue
      result.push([operator, bound])
    }
  }
  return result
}

// The same few policy and advisory ranges run against every version in a package.
const ranges = new Map()
const compile = range => {
  // Bound work before hashing, normalizing or splitting untrusted advisory data.
  if (typeof range !== 'string' || range.length > 4096) return null
  if (ranges.has(range)) return ranges.get(range)
  if (/[^\t\x20-\x7e]/.test(range)) return null
  const sets = range.replace(/[ \t]+/g, ' ').split('||').map(s => parseSet(s.trim()))
  if (sets.includes(null)) return null
  const compiled = sets.some(set => !set.length) ? [[]] : sets
  if (range.length <= 256) {
    if (ranges.size === 64) ranges.delete(ranges.keys().next().value)
    ranges.set(range, compiled)
  }
  return compiled
}

export const isVersion = value => !!parse(value) && value === value.trim()

// npm treats an empty alternative as "*". Require an explicit wildcard in firewall rules.
export const isPolicyRange = range => !!compile(range) && range.split('||').every(s => s.trim())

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

const satisfies = (version, range) => {
  const v = parse(version)
  return !!v && !!compile(range)?.some(set => matches(v, set))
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
