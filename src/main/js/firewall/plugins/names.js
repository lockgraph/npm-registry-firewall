import {semver} from '../../semver.js'
import {negated} from '../engine/rules.js'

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

export const matchByOrg = (opts, org) => {
  if (!opts.org) return
  const bare = org?.[0] === '@' ? org.slice(1) : org
  const match = !!org && opts.org.some(n => n instanceof RegExp
    ? testPattern(n, bare) || testPattern(n, org)
    : matchString(n, n[0] === '@' ? org : bare))
  return opts[negated]?.org ? !match : match
}

// A matching name is either unconditional or restricted to a semver range.
const matchName = (pattern, name) => {
  const at = pattern.indexOf('@', 1)
  if (at < 0) return matchString(pattern, name)
  return matchString(pattern.slice(0, at), name) && pattern.slice(at + 1)
}

const matchesRange = (ranges, version, cache) => {
  for (const range of ranges) if (semver.satisfies(version, range, cache)) return true
  return false
}

// Only synchronous pipelines can reuse the matching ranges. Regexes are handled by the caller.
export const matchPackageName = (opts, name, prepare = false) => {
  if (!opts.name) return
  const invert = !!opts[negated]?.name
  let ranges
  for (const pattern of opts.name) {
    if (pattern instanceof RegExp) return
    const match = matchName(pattern, name)
    if (match === true) return !invert
    if (!match) continue
    if (!prepare) return
    if (!ranges) ranges = []
    ranges.push(match)
  }
  if (!ranges) return invert
  return (version, cache) => matchesRange(ranges, version, cache) !== invert
}

export const mayMatchName = (opts, name) => opts.cond === 'or' || matchPackageName(opts, name) !== false

export const matchByName = (opts, name, version, cache) => {
  if (!opts.name) return
  const invert = !!opts[negated]?.name
  for (const pattern of opts.name) {
    const match = pattern instanceof RegExp ? testPattern(pattern, name) : matchName(pattern, name)
    if (match === true || match && semver.satisfies(version, match, cache)) return !invert
  }
  return invert
}
