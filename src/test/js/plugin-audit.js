import {testFactory, assert} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {auditPlugin} from '../../main/js/firewall/plugins/audit.js'
import {getDirective} from '../../main/js/firewall/engine/common.js'
import {runInCtx} from '../../main/js/als.js'
import {createCacheScope} from '../../main/js/cache.js'

const test = testFactory('audit', import.meta, createRegistry)

for (const [title, name, version, options, expected] of [
  ['maps critical to deny', 'minimist', '0.2.1', {critical: 'deny'}, 'deny'],
  ['maps policy to severity', 'minimist', '0.2.1', Object.freeze({deny: 'critical', warn: 'moderate'}), 'deny'],
  ['uses the reversed severity threshold', 'minimist', '0.2.1', {warn: 'moderate'}, 'warn'],
  ['preserves explicit severity mappings', 'minimist', '0.2.1', {critical: 'warn', deny: 'critical'}, 'warn'],
  ['maps low to warn', 'clean-css', '4.1.10', {low: 'warn'}, 'warn'],
  ['uses * as default mapping', 'clean-css', '4.1.10', {'*': 'deny'}, 'deny'],
  ['accepts frozen options', 'minimist', '0.2.1', Object.freeze({'*': 'deny'}), 'deny'],
  ['returns false without advisories', '@antongolub/iso8601', '1.2.2', {'*': 'deny'}, false],
  ['ignores unaffected versions', 'eventsource', '1.1.1', {critical: 'deny'}, false]
]) {
  test(title, async ({registry}) => {
    const policy = await auditPlugin({entry: {name, version}, options, boundContext: {registry}})
    assert.equal(policy, expected)
  })
}

test('an unknown severity cannot cancel a matching critical advisory', async ({registry}) => {
  const entries = ['critical', 'unknown'].map(severity => ({severity, vulnerable_versions: '*'}))
  const cacheScope = createCacheScope({has: () => true, get: () => entries})
  const policy = await runInCtx({cacheScope}, () => auditPlugin({
    entry: {name: 'eventsource', version: '1.1.0'}, options: {critical: 'deny'}, boundContext: {registry}
  }))
  assert.equal(policy, 'deny')
})

test('parses a cached advisory once across package versions', async ({registry}) => {
  let reads = 0
  const entries = [{
    severity: 'critical',
    get vulnerable_versions() {
      reads++
      return Array(32).fill('<1.1.1').join(' || ')
    }
  }]
  const cacheScope = createCacheScope({has: () => true, get: () => entries})
  const check = version => runInCtx({cacheScope}, () => auditPlugin({
    entry: {name: 'eventsource', version}, options: {critical: 'deny'}, boundContext: {registry}
  }))
  assert.equal(await check('1.1.0'), 'deny')
  assert.equal(await check('1.1.1'), false)
  assert.equal(reads, 1)
})

test('returns a gateway error on malformed audit JSON', async () => {
  const {registry, close} = await createRegistry({advisories: null})
  try {
    const rules = [{plugin: [['npm-registry-firewall/audit', {critical: 'deny'}]]}]
    const entry = {name: 'eventsource', version: '1.1.0'}
    await assert.rejects(getDirective({rules, entry, boundContext: {registry}}), {statusCode: 502})
  } finally {
    await close()
  }
})

test('overrides boundContext.registry', async ({registry}) => {
  const policy = await auditPlugin({
    entry: {name: 'eventsource', version: '1.1.0'},
    options: {critical: 'deny', registry},
    boundContext: {registry: 'http://127.0.0.1:0'}
  })
  assert.equal(policy, 'deny')
})

test('completes multi-registry lookups beyond the audit concurrency limit', async () => {
  const sources = await Promise.all(Array.from({length: 11}, () => createRegistry()))
  try {
    const policy = await auditPlugin({
      entry: {name: 'eventsource', version: '1.1.0'},
      options: {critical: 'deny'},
      boundContext: {registry: sources.map(r => r.registry)}
    })
    assert.equal(policy, 'deny')
  } finally {
    await Promise.all(sources.map(r => r.close()))
  }
})
