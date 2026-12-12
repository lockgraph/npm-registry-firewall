import {testFactory, assert} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {auditPlugin} from '../../main/js/firewall/plugins/audit.js'

const test = testFactory('audit', import.meta, createRegistry)

for (const [title, name, version, options, expected] of [
  ['maps critical to deny', 'minimist', '0.2.1', {critical: 'deny'}, 'deny'],
  ['maps low to warn', 'clean-css', '4.1.10', {low: 'warn'}, 'warn'],
  ['uses * as default mapping', 'clean-css', '4.1.10', {'*': 'deny'}, 'deny'],
  ['returns false without advisories', '@antongolub/iso8601', '1.2.2', {'*': 'deny'}, false],
  ['ignores unaffected versions', 'eventsource', '1.1.1', {critical: 'deny'}, false]
]) {
  test(title, async ({registry}) => {
    const policy = await auditPlugin({entry: {name, version}, options, boundContext: {registry}})
    assert.equal(policy, expected)
  })
}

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
