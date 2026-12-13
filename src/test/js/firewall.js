import { testFactory, assert } from '../test-utils.js'
import { getDirective, assertPolicy } from '../../main/js/firewall/index.js'
import {createRegistry} from '../fixtures/registry.js'

const test = testFactory('firewall', import.meta)
const api = testFactory('policy', import.meta, createRegistry)

test('reuses global and sticky patterns consistently across versions', async () => {
  for (const rule of [{name: [/^pkg$/g]}, {org: [/^team$/y]}]) {
    const rules = [{policy: 'deny', ...rule}]
    for (const version of ['1.0.0', '1.0.1']) {
      const directive = await getDirective({rules, entry: {name: 'pkg', version}, boundContext: {org: '@team'}})
      assert.equal(directive.policy, 'deny')
    }
  }
})

test('treats package names and scopes as data, and only rule stars as wildcards', async () => {
  const matches = async (rule, name, org) => !!await getDirective({
    rules: [{policy: 'allow', ...rule}], entry: {name, version: '1.2.3'}, boundContext: {org}
  })
  assert.equal(await matches({org: ['team']}, '@t*/pkg', '@t*'), false)
  assert.equal(await matches({org: ['@t*']}, '@team/pkg', '@team'), true)
  assert.equal(await matches({name: ['@team/a.*@^1']}, '@team/abc'), false)
  assert.equal(await matches({name: ['@team/a.*@^1']}, '@team/a.bc'), true)
  assert.equal(await matches({name: ['a**b*c']}, 'axxbxc'), true)
  assert.equal(await matches({name: ['a**b*c']}, 'axbxc'), false)
})

api('assertPolicy', async ({registry}) => {
  const options = {
    name: 'eventsource',
    version: '1.1.0',
    registry,
    rules: [{plugin: [['npm-registry-firewall/audit', {critical: 'deny'}]]}]
  }
  assert.equal(await assertPolicy(options), 'deny')
  await assert.rejects(assertPolicy(options, 'allow'), /assert policy: deny !== allow/)
})

;[
  [
    'getDirective by name (pos)',
    {
      rules: [{
        policy: 'deny',
        name: [/.*/]
      }],
      entry: {
        name: 'react'
      }
    },
    'deny'
  ],
  [
    'getDirective by name (name + version)',
    {
      rules: [{
        policy: 'deny',
        name: ['react@^17.0.0']
      }],
      entry: {
        name: 'react',
        version: '17.0.1'
      }
    },
    'deny'
  ],
  [
    'getDirective by name (neg)',
    {
      rules: [{
        policy: 'deny',
        name: [/pijma/]
      }],
      entry: {
        name: 'react'
      }
    },
    false
  ],
  [
    'getDirective by org ',
    {
      rules: [{
        policy: 'allow',
        org: [/@qiwi/]
      }],
      boundContext: {
        org: '@qiwi'
      },
      entry: {}
    },
    'allow'
  ],
  [
    'getDirective by org (org is empty)',
    {
      rules: [{
        policy: 'allow',
        org: [/@qiwi/]
      }],
      entry: {}
    },
    false
  ],
  [
    'getDirective by org (trims @)',
    {
      rules: [{
        policy: 'allow',
        org: ['qiwi']
      }],
      boundContext: {
        org: '@qiwi'
      },
      entry: {}
    },
    'allow'
  ],
  [
    'getDirective by username',
    {
      rules: [{
        policy: 'allow',
        username: ['qiwibot']
      }],
      entry: {
        _npmUser: {name: 'qiwibot'}
      }
    },
    'allow'
  ],
  [
    'getDirective by version (pos)',
    {
      rules: [{
        policy: 'allow',
        version: '>= 1.0'
      }],
      entry: {
        version: '1.2.3'
      }
    },
    'allow'
  ],
  [
    'getDirective by version (neg)',
    {
      rules: [{
        policy: 'allow',
        version: '< 1.0'
      }],
      entry: {
        version: '1.2.3'
      }
    },
    false
  ],
  [
    'getDirective by dateRange',
    {
      rules: [{
        policy: 'allow',
        dateRange: [new Date(1999, 0, 0), new Date(2001, 0, 0)]
      }],
      entry: {
        time: new Date(2000, 0, 0)
      }
    },
    'allow'
  ],
  [
    'getDirective by age (pos)',
    {
      rules: [{
        policy: 'allow',
        age: [5]
      }],
      entry: {
        now: new Date(2000, 0, 10),
        time: new Date(2000, 0, 0)
      }
    },
    'allow'
  ],
  [
    'getDirective by age (too young)',
    {
      rules: [{
        policy: 'allow',
        age: [15]
      }],
      entry: {
        now: new Date(2000, 0, 10),
        time: new Date(2000, 0, 0)
      }
    },
    false
  ],
  [
    'getDirective by age (too old)',
    {
      rules: [{
        policy: 'allow',
        age: [0, 5]
      }],
      entry: {
        now: new Date(2000, 0, 10),
        time: new Date(2000, 0, 0)
      }
    },
    false
  ],
  [
    'getDirective by filter (pos)',
    {
      rules: [{
        policy: 'deny',
        filter: () => false
      }, {
        policy: 'allow',
        filter: ({foo}) => foo === 'bar'
      }],
      entry: {
        foo: 'bar'
      }
    },
    'allow'
  ],
  [
    'getDirective by filter (neg)',
    {
      rules: [{
        policy: 'allow',
        filter: async ({foo}) => foo === 'qux'
      }],
      entry: {
        foo: 'bar'
      }
    },
    false
  ],

].forEach(([name, opts, expected]) => {
  test(name, async () => {
    const result = (await getDirective(opts))?.policy || false
    assert.equal(result, expected)
  })
})
