import {strict as assert} from 'node:assert'
import {asArray, asStrOrRegexpArray, isPlainObject} from '../../util.js'
import {policyRange, rangeMatcher} from '../../semver.js'

// Two plugin names/functions form a list. A plugin followed by an options object is a pair.
export const pluginList = value => {
  const items = asArray(value)
  if (items.length === 2 && !Array.isArray(items[0]) && isPlainObject(items[1])) return [items]
  return items.map(asArray)
}

const checkRange = range => assert.ok(policyRange(range), 'cfg: firewall.rules.version semver')
const timestamp = d => typeof d === 'string' ? Date.parse(d) : Number(d)

export const negated = Symbol('negated')
export const nameGroup = Symbol('nameGroup')

// A list for one package pattern needs only one version index per rule snapshot.
export const groupRanges = ({name, [negated]: not}) => {
  if (!name || name.length < 2 || typeof name[0] !== 'string') return
  const at = name[0].indexOf('@', 1)
  if (at < 0) return
  const prefix = name[0].slice(0, at + 1)
  if (!name.every(p => typeof p === 'string' && p.length > prefix.length && p.startsWith(prefix))) return
  const ranges = name.map(p => p.slice(prefix.length))
  return {pattern: name[0].slice(0, at), test: rangeMatcher(ranges, !!not?.name)}
}

// Only native matching behavior can be identified by a pattern and its flags.
const regexpKeys = Object.getOwnPropertyNames(RegExp.prototype)
export const plainPattern = p => {
  if (typeof p === 'string') return true
  if (Object.getPrototypeOf(p) !== RegExp.prototype) return false
  for (const key of regexpKeys) if (Object.prototype.hasOwnProperty.call(p, key)) return false
  return true
}

export const regexpMode = (mode = 'strict') => {
  assert.ok(mode === 'strict' || mode === 'warn', 'cfg: regexp must be "strict" or "warn"')
  return mode
}

const maxPatternLength = 256

// Escapes and character classes each count as one token.
const nextToken = (source, i) => {
  const inClass = source[i] === '['
  if (inClass) i++
  while (i < source.length) {
    const c = source[i++]
    if (c === '\\' && !'\\^$.*+?()[]{}|/-dDsSwWbB'.includes(source[i++])) return -1
    if (!inClass || c === ']') return i
  }
  return -1
}

// A single repeated atom can backtrack from one start position. Without an
// anchor, an unbounded repeat must be last so no suffix can force a retry.
const simplePattern = ({source, flags}) => {
  if (source.length > maxPatternLength || /[^dgisuy]/.test(flags)) return false
  let repeated = false
  for (let i = 0; i < source.length;) {
    const c = source[i]
    if ('(){}|'.includes(c)) return false
    if ('*+?'.includes(c)) {
      if (repeated || c !== '?' && source[0] !== '^' && i !== source.length - 1) return false
      repeated = true
    }
    i = nextToken(source, i)
    if (i < 0) return false
  }
  return true
}

export const checkPattern = (pattern, mode, field) => {
  if (!(pattern instanceof RegExp)) return
  const plain = plainPattern(pattern)
  if (plain && simplePattern(pattern)) return
  const label = !plain ? '<custom>' : pattern.source.length > maxPatternLength
    ? `(source exceeds ${maxPatternLength} characters)` : pattern.toString()
  const message = `cfg: ${field} unsupported RegExp ${label}. Use a string (guides/policies.md#regular-expressions)`
  if (mode !== 'warn') throw new TypeError(message)
  console.warn(message)
}

export const checkPatterns = (options, mode) => {
  for (const key of ['name', 'org']) {
    for (const pattern of asArray(options[key])) checkPattern(pattern, mode, 'firewall.rules.' + key)
  }
  // Custom filters interpret their own options. Built-in comparisons use literal IDs.
  if (options.filter) return
  for (const key of ['license', 'username']) {
    for (const pattern of asArray(options[key])) {
      if (pattern instanceof RegExp) throw new TypeError(`cfg: firewall.rules.${key} requires string values`)
    }
  }
}

const validField = (key, value) => {
  if (key === 'version') return typeof value === 'string' && value.trim()
  const items = asArray(value)
  if (key === 'age') return items.length >= 1 && items.length <= 2 &&
    items.every(n => Number.isFinite(n) && n >= 0) && (items.length === 1 || items[0] <= items[1])
  if (key === 'dateRange') return items.length === 2 &&
    items.every(d => typeof d === 'string' || Number.isFinite(d)) && timestamp(items[0]) <= timestamp(items[1])
  return ['name', 'org', 'license', 'username'].includes(key) && items.length &&
    items.every(v => typeof v === 'string' ? v.split(',').every(s => s.trim())
      : (key === 'name' || key === 'org') && v instanceof RegExp)
}

const invertFilter = filter => args => {
  const result = filter(args)
  return typeof result?.then === 'function' ? Promise.resolve(result).then(v => !v) : !result
}

const expandBody = (policy, body, fields) => {
  const result = {policy}, not = {}
  for (const field of fields) {
    const value = body[field]
    if (field === 'cond') {
      assert.ok(fields.length > 1 && (value === 'and' || value === 'or'), 'cfg: firewall.rules.cond')
      result.cond = value
      continue
    }
    const invert = field[0] === '!'
    const key = invert ? field.slice(1) : field
    assert.ok(!(key in result) && validField(key, value),
      `cfg: firewall.rules invalid or duplicate field ${field}`)
    result[key] = key === 'age' ? asArray(value) : value
    if (invert) not[key] = true
  }
  result[negated] = Object.freeze(not)
  return result
}

// Audit rules also use action names as severity options, e.g. deny: 'critical'.
export const expandRule = rule => {
  const keys = Object.keys(rule)
  const policy = keys.find(k => ['allow', 'deny', 'warn'].includes(k) && (!rule.plugin || isPlainObject(rule[k])))
  if (!policy) {
    assert.ok(rule.plugin || !keys.some(k => k[0] === '!'), 'cfg: firewall.rules negation requires an action body')
    return rule
  }
  const body = rule[policy]
  assert.ok(keys.length === 1 && isPlainObject(body), 'cfg: firewall.rules expected one action with an object')
  const fields = Object.keys(body)
  const field = fields[0]
  if (field !== 'filter' && field !== '!filter') return expandBody(policy, body, fields)
  const filter = body[field]
  assert.ok(fields.length === 1 && typeof filter === 'function', 'cfg: firewall.rules expected a single filter function')
  return {policy, filter: field === 'filter' ? filter : invertFilter(filter)}
}

const normalizeName = name => {
  const at = name.indexOf('@', 1)
  if (at === -1) return name.toLowerCase()
  checkRange(name.slice(at + 1))
  return name.slice(0, at).toLowerCase() + name.slice(at)
}

export const normalizeFilters = options => {
  const {name, org, version, license, username, dateRange, age} = options
  if (version !== undefined) checkRange(version)
  return {
    ...options,
    name: asStrOrRegexpArray(name, normalizeName),
    org: asStrOrRegexpArray(org),
    license: asStrOrRegexpArray(license),
    username: asStrOrRegexpArray(username),
    dateRange: dateRange ? dateRange.map(timestamp) : null,
    age: age ? asArray(age) : null
  }
}
