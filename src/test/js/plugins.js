import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {assert, testFactory} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {createApp, assertPolicy, loadConfig, request} from '../../main/js/index.js'
import {getDirective, getPipeline} from '../../main/js/firewall/index.js'

const test = testFactory('plugins', import.meta, createRegistry)

test('resumes once after async misses and stops at the first matching rule', async () => {
  const calls = []
  const rules = [
    {filter: async () => { calls.push('filter'); return false }, policy: 'deny'},
    {plugin: async () => { calls.push('miss'); return false }},
    {plugin: () => { calls.push('match'); return 'warn' }},
    {plugin: () => calls.push('skipped')}
  ]
  const result = await getDirective({entry: {name: 'pkg', version: '1.0.0'}, rules})
  assert.equal(result.policy, 'warn')
  assert.deepEqual(calls, ['filter', 'miss', 'match'])
})

const config = (registry, rules) => ({
  server: {port: 0}, log: {level: 'error'}, cache: {ttl: 1}, warmup: 1,
  firewall: {'/r': {registry, rules}}
})
const get = async (app, path) => JSON.parse((await request({
  url: `http://127.0.0.1:${app.server.address().port}/r/${path}`
})).body)

test('loads the documented example and only checks configured hooks', async () => {
  const file = fileURLToPath(new URL('../../../examples/plugins.json', import.meta.url))
  const [rule] = loadConfig(file).firewall[0].rules
  const pipeline = await getPipeline([rule], {dir: dirname(file)})
  const check = scripts => getDirective({entry: {scripts}, boundContext: {pipeline}})
  assert.equal((await check({preinstall: 'example'})).policy, 'deny')
  assert.equal(await check({install: 'example'}), false)
  assert.equal(await check(), false)
})

test('preserves the rule, options and order, stopping at the first policy', async () => {
  const calls = []
  const skip = () => { calls.push('skip'); return false }
  const decide = async ({rule, options}) => {
    calls.push(options.label)
    return rule.policy
  }
  const rule = {policy: 'deny', plugin: [skip, [decide, {label: 'decide'}], skip]}
  const directive = await getDirective({rules: [rule], entry: {}})
  assert.equal(directive.rule, rule)
  assert.equal(directive.policy, 'deny')
  assert.deepEqual(calls, ['skip', 'decide'])
})

test('keeps decisions aligned with versions when plugins finish out of order', async ({registry}) => {
  const plugin = async ({entry}) => {
    if (entry.version === '1.1.1') return 'allow'
    await Promise.resolve()
    return 'deny'
  }
  const app = createApp(config(registry, [{plugin}]))
  try {
    await app.start()
    assert.deepEqual(Object.keys((await get(app, 'eventsource')).versions), ['1.1.1'])
    assert.deepEqual(await get(app, '_check/eventsource/1.1.0'), {'eventsource@1.1.0': 'deny'})
    assert.deepEqual(await get(app, '_check/eventsource/1.1.1'), {'eventsource@1.1.1': 'allow'})
  } finally {
    await app.stop()
  }
})

test.smoke('keeps named plugins local to each app across requests and warmup', async ({registry}) => {
  const opts = Object.freeze({version: '1.1.0'})
  const rules = [{policy: 'deny', plugin: ['local', opts]}]
  const seen = new Set()
  const warmed = []
  const local = ({rule, options, entry, boundContext}) => {
    seen.add(boundContext.pipeline)
    return entry.version === options.version && rule.policy
  }
  local.warmup = ({name, version}) => warmed.push([name, version])
  const a = createApp(config(registry, rules), {plugins: {local}})
  const b = createApp(config(registry, rules), {plugins: {local: () => false}})
  try {
    await Promise.all([a.start(), b.start()])
    assert.deepEqual(Object.keys((await get(a, 'eventsource')).versions), ['1.1.1'])
    assert.deepEqual(Object.keys((await get(b, 'eventsource')).versions), ['1.1.0', '1.1.1'])
    assert.deepEqual(await get(a, '_check/eventsource/1.1.0'), {'eventsource@1.1.0': 'deny'})
    await assert.rejects(get(a, 'eventsource/-/eventsource-1.1.0.tgz'), {statusCode: 403})
    assert.equal(seen.size, 1)
    assert.deepEqual(warmed, [['eventsource', '1.1.0'], ['eventsource', '1.1.0']])
  } finally {
    await Promise.all([a.stop(), b.stop()])
  }
})

test('resolves ESM files and installed CommonJS packages next to the config', async ({registry}) => {
  const dir = mkdtempSync(join(tmpdir(), 'nrf plugins '))
  let app
  try {
    mkdirSync(join(dir, 'node_modules'))
    writeFileSync(join(dir, 'node_modules', 'local-policy.js'), 'module.exports = ({options}) => options.policy')
    writeFileSync(join(dir, 'allow.mjs'), 'export default ({entry}) => entry.version === "1.1.1" && "allow"')
    const file = join(dir, 'config.json')
    const plugin = ['./allow.mjs', ['local-policy', {policy: 'deny'}]]
    writeFileSync(file, JSON.stringify(config(registry, [{plugin}])))
    app = createApp(file)
    await app.start()
    assert.deepEqual(Object.keys((await get(app, 'eventsource')).versions), ['1.1.1'])
  } finally {
    if (app) await app.stop()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('rejects invalid plugin exports before listening and releases cache resources', async ({registry}) => {
  const app = createApp(config(registry, [{plugin: 'node:path'}]))
  try {
    await assert.rejects(app.start(), /node:path.*function/)
    assert.equal(app.server.listening, false)
    assert.equal(app.cache.timer, undefined)
  } finally {
    if (app.server.listening) await app.stop()
  }
})

test('stopping during plugin startup leaves the port closed and permits a restart', async ({registry}) => {
  const app = createApp(config(registry, [{plugin: () => false}]))
  try {
    await Promise.all([app.start(), app.stop()])
    assert.equal(app.server.listening, false)
    await app.start()
    assert.equal((await get(app, 'd')).name, 'd')
  } finally {
    if (app.server.listening) await app.stop()
  }
})

test('supports inline tuples and a single rule in assertPolicy', async ({registry}) => {
  const rules = {plugin: [({options}) => options.policy, {policy: 'warn'}]}
  assert.equal(await assertPolicy({name: 'd', version: '0.1.0', registry, rules}), 'warn')
})

test('uses the same filters for explicit std options and rule shortcuts', async ({registry}) => {
  const options = {name: 'd', policy: 'deny'}
  for (const rules of [options, {plugin: ['npm-registry-firewall/std', options]}]) {
    assert.equal(await assertPolicy({name: 'd', version: '0.1.0', registry, rules}), 'deny')
  }
})

test('enforces regexp mode for standard plugins, startup and assertPolicy', async ({registry}) => {
  const options = {name: /^(d|plain)$/, policy: 'deny'}
  const plugin = {plugin: ['npm-registry-firewall/std', options]}
  const query = {name: 'd', version: '0.1.0', registry}
  const error = /firewall.rules.name unsupported RegExp/
  for (const rules of [options, plugin, {...options, _raw: {}}]) {
    await assert.rejects(assertPolicy({...query, rules}), error)
  }
  await assert.rejects(assertPolicy({...query, rules: [], regexp: 'off'}), /cfg: regexp/)
  const strict = createApp(config(registry, [plugin]))
  await assert.rejects(strict.start(), error)
  assert.equal(strict.server.listening, false)
  const edited = createApp(config(registry, [{deny: {name: 'd'}}]))
  edited.config.firewall[0].rules[0].name[0] = options.name
  await assert.rejects(edited.start(), error)

  const warn = console.warn, messages = []
  console.warn = message => messages.push(message)
  try {
    const app = createApp({...config(registry, [options]), regexp: 'warn'})
    try {
      await app.start()
      assert.deepEqual(await get(app, '_check/d/0.1.0'), {'d@0.1.0': 'deny'})
      assert.equal(messages.length, 1)
      assert.match(messages[0], error)
    } finally { await app.stop() }
    assert.equal(await assertPolicy({...query, rules: plugin, regexp: 'warn'}), 'deny')
    assert.equal(messages.length, 2)
  } finally { console.warn = warn }
})

test('keeps plugin options private and accepts non-serializable options', async ({registry}) => {
  const options = {token: 'private-config'}
  options.self = options
  const rules = [{plugin: ['custom', options]}]
  const plugins = {custom: ({options: value}) => value === options && 'deny'}
  assert.equal(await assertPolicy({name: 'd', version: '0.1.0', registry, rules, plugins}), 'deny')
})
