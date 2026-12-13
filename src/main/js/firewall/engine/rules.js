import {strict as assert} from 'node:assert'
import {asArray, asStrOrRegexpArray, isPlainObject} from '../../util.js'
import {policyRange} from '../../semver.js'

// Two plugin names/functions form a list. A plugin followed by an options object is a pair.
export const pluginList = value => {
  const items = asArray(value)
  if (items.length === 2 && !Array.isArray(items[0]) && isPlainObject(items[1])) return [items]
  return items.map(asArray)
}

const checkRange = range => assert.ok(policyRange(range), 'cfg: firewall.rules.version semver')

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
    dateRange: dateRange ? dateRange.map(d => typeof d === 'string' ? Date.parse(d) : Number(d)) : null,
    age: age ? asArray(age) : null
  }
}
