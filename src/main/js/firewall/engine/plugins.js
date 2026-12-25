import {isAbsolute} from 'node:path'
import {pathToFileURL} from 'node:url'
import {asArray, require} from '../../util.js'
import {checkPatterns, expandRule, normalizeFilters, pluginList} from './rules.js'
import {policyRange} from '../../semver.js'
import std from '../plugins/std.js'
import audit, {auditAliases, prepareAuditOptions} from '../plugins/audit.js'

const builtins = new Map([
  ['npm-registry-firewall/std', std],
  ['npm-registry-firewall/audit', audit]
])

const moduleUrl = (name, dir) => {
  if (name.startsWith('file:') || name.startsWith('node:')) return name
  try {
    const file = require.resolve(name, {paths: [dir]})
    return isAbsolute(file) ? pathToFileURL(file).href : name
  } catch (e) {
    // Keep the original module-relative lookup, including import-only packages.
    if (e.code === 'MODULE_NOT_FOUND' || e.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') return name
    throw e
  }
}

export const normalizePipeline = rules => asArray(rules).map(expandRule).flatMap(rule =>
  rule.plugin
    ? pluginList(rule.plugin).map(([plugin, options = rule]) => [plugin, options, rule])
    : [['npm-registry-firewall/std', rule, rule]]
)

// Only startup rules can populate this table. Runtime edits use the bounded range cache.
const prepareRanges = (ranges, options) => {
  const add = range => {
    if (!ranges.has(range)) ranges.set(range, policyRange(range)?.sets)
  }
  if (options.version) add(options.version)
  for (const name of options.name || []) {
    if (typeof name !== 'string') continue
    const at = name.indexOf('@', 1)
    if (at !== -1) add(name.slice(at + 1))
  }
}

const prepareStd = (options, rule, regexp, ranges) => {
  if (options !== rule || !rule._raw) options = normalizeFilters(options)
  // Recheck mutable rules at startup. Avoid repeating a load-time warning.
  if (regexp !== 'warn' || !rule._raw || rule.plugin) checkPatterns(options, regexp)
  if (ranges && !options.filter) prepareRanges(ranges, options)
  return options
}

export const getPipeline = async (rules, {plugins, dir = process.cwd(), ranges, regexp} = {}) =>
  Promise.all(normalizePipeline(rules).map(async ([name, options, rule]) => {
    let plugin = name
    if (typeof name === 'string') {
      if (builtins.has(name)) plugin = builtins.get(name)
      else if (plugins && Object.prototype.hasOwnProperty.call(plugins, name)) plugin = plugins[name]
      else plugin = (await import(moduleUrl(name, dir))).default
    }
    if (typeof plugin !== 'function') throw new TypeError(`Plugin ${name} must export a function`)
    if (auditAliases.has(plugin)) plugin = audit
    if (plugin === audit) options = prepareAuditOptions(options)
    if (plugin === std) options = prepareStd(options, rule, regexp, ranges)
    return [plugin, options, rule]
  }))
