// Type-check only. Run tsc --strict --noEmit --allowJs --checkJs --module nodenext src/test/types.js
import {assertPolicy, createApp, createLogger, getPercentiles} from 'npm-registry-firewall'
import * as core from 'npm-registry-firewall/core'

/** @typedef {import('npm-registry-firewall').TPolicy} Policy */

// Keep the examples inert when a test runner imports this file.
export function checkTypes() {
  const registry = 'https://registry.example.org'
  const query = {registry, name: 'pkg', version: '1.0.0', rules: {deny: {name: 'pkg'}}}
  /** @type {Promise<Policy | undefined>} */
  const result = assertPolicy(query)
  /** @type {typeof assertPolicy} */
  const check = core.assertPolicy
  /** @type {Promise<Policy>} */
  // @ts-expect-error A policy check can resolve without a matching rule.
  const required = check(query)

  /** @type {import('npm-registry-firewall').TPlugin} */
  const plugin = ({boundContext: {registry, org, logger}}) => {
    logger.info(Array.isArray(registry) ? registry.join(', ') : registry, org)
    // @ts-expect-error A profile can have multiple registries.
    registry.toLowerCase()
    return false
  }

  createApp({
    server: {extends: './server.json'},
    firewall: {'/npm': {
      registry: [registry],
      preset: ['./base.json', './team.json'],
      rules: [{policy: 'deny', extends: './rules.json'}, {plugin}]
    }}
  }, {logger: createLogger({level: 'warn'})})

  // @ts-expect-error Only extends and preset load presets.
  createApp({server: {extend: './server.json'}, firewall: {}})
  // @ts-expect-error Standalone checks do not load configuration presets.
  assertPolicy({...query, rules: {policy: 'deny', preset: './rules.json'}})
  // @ts-expect-error Regular expressions are only supported for name and org.
  assertPolicy({...query, rules: {policy: 'deny', license: /MIT/}})
  // @ts-expect-error Publisher names have the same literal matching contract.
  createApp({server: {}, firewall: {'/npm': {registry, rules: {policy: 'deny', username: [/bot/]}}}})

  const samples = getPercentiles('response-time')
  // @ts-expect-error An empty reservoir has no numeric percentile yet.
  samples[0].toFixed(2)
  core.createLogger().info(samples)
  return {result, required}
}
