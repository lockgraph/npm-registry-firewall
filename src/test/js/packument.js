import { assert, testFactory, objectContaining } from '../test-utils.js'
import { guessDistTags } from '../../main/js/firewall/index.js'
import { getDirectives } from '../../main/js/firewall/engine/common.js'
import { getDeps } from '../../main/js/firewall/engine/packument.js'

const test = testFactory('packument', import.meta)

test('a hyphen inside build metadata does not mark a stable release as a prerelease', () => {
  const version = '1.0.0+build-name'
  const versions = {'2.0.0-rc.1': {version: '2.0.0-rc.1'}, [version]: {version, dependencies: {d: '*'}}}
  assert.deepEqual(guessDistTags({latest: '2.0.0'}, versions, {}), {latest: version})
  assert.deepEqual(getDeps({versions}), ['d'])
})

test('rejects invalid or inconsistent registry version keys before applying rules', async () => {
  for (const key of ['1.2.3', '1.x', '1.2.3\n', '__proto__']) {
    const version = key === '1.2.3' ? '1.2.4' : key
    const packument = {versions: {[key]: {version}}, time: {}}
    await assert.rejects(getDirectives({packument, rules: []}), {statusCode: 502})
  }
})

test('`guessDistTags` returns prev versions if exist in the packument', async () => {
  objectContaining(
    guessDistTags({
      latest: '1.0.0',
    }, {
      '1.0.0': true,
      '2.0.0': true
    }, {}),
    {
      latest: '1.0.0',
    }
  )
})

test('`guessDistTags` finds the latest version in the packument for each tag', async () => {
  objectContaining(
    guessDistTags({
      latest: '3.0.0',
      beta: '3.0.0-beta.1',
      rc: '3.0.0-rc.0',
    }, {
      '1.0.0-beta.0': {},
      '1.0.0-beta.1': {},
      '1.0.0-rc.0': {},
      '1.0.0': {},
      '1.0.1': {},
      '2.0.0-beta.0': {},
      '2.0.0': {}
    }, {
      '1.0.0-beta.0': 0,
      '1.0.0-beta.1': 1,
      '1.0.0-rc.0': 2,
      '1.0.0': 3,
      '1.0.1': 4,
      '2.0.0-beta.0': 5,
      '2.0.0': 6
    }),
    {
      latest: '2.0.0',
      beta: '2.0.0-beta.0',
      rc: '1.0.0-rc.0',
    }
  )
})
