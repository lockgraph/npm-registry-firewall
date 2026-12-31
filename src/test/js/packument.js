import {Buffer} from 'node:buffer'
import {gzipSync} from 'node:zlib'
import { assert, testFactory, objectContaining } from '../test-utils.js'
import {createCacheScope} from '../../main/js/cache.js'
import {gunzip} from '../../main/js/zip.js'
import {getByteLength} from '../../main/js/util.js'
import { guessDistTags } from '../../main/js/firewall/index.js'
import {getDirectives, getPipeline} from '../../main/js/firewall/engine/common.js'
import {getDeps, getPackument, patchPackument} from '../../main/js/firewall/engine/packument.js'

const test = testFactory('packument', import.meta)

test('reuses a rendered package scan for tarballs without displacing the response', async () => {
  const name = 'pkg', key = 'raw:pkg'
  const versions = {}
  for (const version of ['1.0.0', '2.0.0', '3.0.0']) versions[version] = {name, version, dist: {tarball: 'url'}}
  const buffer = gzipSync(JSON.stringify({name, versions, time: {}, 'dist-tags': {}}))
  const pipeline = await getPipeline([{deny: {version: '1'}}, {warn: {version: '2'}}])
  const boundContext = {name, registry: 'url', entrypoint: '/r', pipeline, packumentPrefix: 'raw:'}
  let limit = 65536
  for (const fits of [true, false]) {
    const cacheScope = createCacheScope({ttl: 60000, limit})
    const {cache} = cacheScope
    let inflates = 0
    const ctx = {cacheScope, config: {log: {level: 'error'}}, inflater: {
      run(ctx, data) {
        inflates++
        return gunzip(ctx, data)
      }
    }}
    try {
      cache.add(key, {buffer, headers: {'content-encoding': 'gzip'}})
      const view = await getPackument(ctx, {boundContext, base: '/r'})
      assert.equal(getPackument(ctx, {boundContext, base: '/r'}), view)
      const {decisions, denied} = await getPackument(ctx, {boundContext, check: true})
      assert.equal(inflates, fits ? 1 : 2)
      assert.equal(decisions.get('1.0.0').policy, 'deny')
      assert.equal(decisions.get('2.0.0').policy, 'warn')
      assert.equal(decisions.get('3.0.0'), false)
      assert.equal(decisions.has('4.0.0'), false)
      assert.deepEqual(denied, view.denied)
      assert.ok(cache.byteLength() <= limit)
      if (fits) limit = cache.byteLength() - 1
      else assert.equal(cache.store.get(key).policy, undefined)
    } finally { cacheScope.stop() }
  }
})

test('uses the same rules for a pending read and its cached decision', async () => {
  const cacheScope = createCacheScope({ttl: 60000, limit: 65536})
  const name = '@team/pkg', version = '1.0.0'
  const versions = {[version]: {name, version, dist: {tarball: 'url'}}}
  const buffer = Buffer.from(JSON.stringify({name, versions, time: {}, 'dist-tags': {}}))
  const pipeline = await getPipeline([{deny: {name: /pkg$/, '!org': 'other'}}])
  const boundContext = {name, org: '@team', registry: 'url', entrypoint: '/r', pipeline, packumentPrefix: 'pkg:'}
  const ctx = {cacheScope, config: {log: {level: 'error'}}}
  const check = () => getPackument(ctx, {boundContext, check: true})
  const metadata = () => getPackument(ctx, {boundContext, base: '/r'})
  try {
    cacheScope.cache.add('pkg:' + name, {headers: {}, buffer})
    const rule = pipeline[0][1]
    const before = [check(), metadata()]
    rule.org[0] = 'team'
    const after = [check(), metadata()]
    const [deny, hidden, allow, visible] = await Promise.all([...before, ...after])
    assert.equal(deny.decisions.get(version)?.policy, 'deny')
    assert.equal(hidden.body, undefined)
    assert.equal(allow.decisions.get(version), false)
    assert.ok(visible.body)
    rule.org[0] = 'other'
    assert.equal((await check()).decisions.get(version)?.policy, 'deny')
    assert.equal((await metadata()).body, undefined)
  } finally { cacheScope.stop() }
})

test('reuses hidden metadata only for the same source and static policy, replaying denials', async () => {
  const name = 'pkg', version = '1.0.0', key = 'raw:' + name
  const cacheScope = createCacheScope({ttl: 60000, limit: 65536})
  const {cache} = cacheScope
  const logs = []
  const ctx = {cacheScope, logger: {info: line => logs.push(line)}, telemetry: {viewHits: 0}}
  const pipeline = await getPipeline([{deny: {license: 'MIT'}}])
  const boundContext = {name, pipeline, registry: 'url', entrypoint: '/r', packumentPrefix: 'raw:'}
  const view = () => getPackument(ctx, {boundContext, base: '/r'})
  const store = license => {
    const versions = {[version]: {name, version, license, dist: {tarball: 'url/pkg.tgz'}}}
    cache.add(key, {headers: {}, buffer: Buffer.from(JSON.stringify({name, versions, time: {}, 'dist-tags': {}}))})
  }
  try {
    store('MIT')
    const bytes = cache.byteLength()
    const hidden = await view()
    assert.deepEqual(hidden, {denied: ['denied pkg versions: 1.0.0 by std-plugin']})
    assert.ok(cache.byteLength() > bytes)
    assert.equal(view(), hidden)
    assert.equal(ctx.telemetry.viewHits, 1)
    assert.deepEqual(logs, [...hidden.denied, ...hidden.denied])
    assert.equal((await getPackument(ctx, {boundContext})).directives[version].policy, 'deny')
    pipeline[0][1].license[0] = 'isc'
    assert.ok((await view()).body)
    pipeline[0][1].license[0] = 'mit'
    store('ISC')
    assert.ok((await view()).body)
    assert.equal(ctx.telemetry.viewHits, 1)
  } finally { cacheScope.stop() }
})

test('parses a publication date once and only when a rule needs it', async () => {
  const keys = ['1.0.0', '2.0.0', '3.0.0']
  const versions = Object.fromEntries(keys.map(version => [version, {version}]))
  const time = {'1.0.0': '2020-01-01', '2.0.0': '2021-01-01', '3.0.0': '2022-01-01'}
  const range = ['2021-01-01', '2022-01-01']
  const pipeline = await getPipeline([
    {allow: {cond: 'or', version: '1', '!dateRange': range}},
    {deny: {'!version': '2', dateRange: range}},
    {warn: {age: 0}}
  ])
  const parse = Date.parse, reads = []
  try {
    Date.parse = value => { reads.push(value); return parse(value) }
    const result = await getDirectives({}, {packument: {versions, time}, boundContext: {pipeline}})
    assert.deepEqual(keys.map(key => result[key].policy), ['allow', 'warn', 'deny'])
    assert.deepEqual(reads, ['2021-01-01', '2022-01-01'])
  } finally {
    Date.parse = parse
  }
})

test('uses publication dates for built-ins and isolates asynchronous filter edits', async () => {
  const keys = ['1.0.0', '2.0.0', '3.0.0']
  const versions = Object.fromEntries(keys.map(version => [version, Object.freeze({version, time: 0})]))
  const time = {'1.0.0': '2020-01-01', '2.0.0': '2022-01-01'}
  const packument = {versions, time}
  const dates = {deny: {dateRange: ['2020-01-01', '2020-12-31']}}
  const check = async rules => {
    const result = await getDirectives({}, {packument, rules})
    return keys.map(k => result[k]?.policy)
  }
  assert.deepEqual(await check([dates]), ['deny', undefined, undefined])
  assert.deepEqual(await check([{allow: {age: 0}}]), ['allow', 'allow', undefined])
  const filter = async ({entry}) => {
    await Promise.resolve()
    if (entry.version === '2.0.0') entry.time = Date.parse(time['1.0.0'])
    return false
  }
  assert.deepEqual(await check([{allow: {filter}}, dates]), ['deny', 'deny', undefined])
})

test('prunes disjoint ranges without changing ordered decisions or cached name matches', async () => {
  const name = 'pkg'
  const keys = ['2.0.0', '3.0.0+build', '1.0.0-rc.2', '1.2.0', '2.1.0']
  const versions = Object.fromEntries(keys.map(version => [version, {name, version}]))
  const packument = {name, versions, time: {}}
  const cacheScope = createCacheScope(false)
  const rules = [
    {deny: {name, version: '>3.0.0'}},
    {deny: {name: 'other', cond: 'or', version: '4'}},
    {warn: {name: 'pkg@<1.0.0-rc.2'}},
    {allow: {name, version: '>=5 || 1.0.0-rc.2'}},
    {deny: {version: '1.2.0'}},
    {warn: {version: '>=3.0.0'}},
    {allow: {'!version': '2.1.0'}}
  ]
  const pipeline = await getPipeline(rules, {ranges: cacheScope.semver.configured})
  const check = async ctx => {
    const result = await getDirectives(ctx, {packument, boundContext: {name, pipeline}})
    return keys.map(k => result[k]?.policy)
  }
  assert.deepEqual(await check({cacheScope}), ['allow', 'warn', 'allow', 'deny', undefined])
  assert.deepEqual(await check({cacheScope}), await check({}))
  pipeline[0][1].version = '2.1.0'
  assert.deepEqual(await check({cacheScope}), await check({}))
  cacheScope.stop()
})

test('a remaining static rule agrees with full evaluation on every release', async () => {
  const name = '@team/pkg', org = '@team'
  const keys = ['1.0.0', '2.0.0-rc.1', '2.0.0', '2.1.0+build', '3.0.0']
  const versions = Object.fromEntries(keys.map((version, i) => [version, {
    name, version, dist: {tarball: 'url'}, license: i % 2 ? 'ISC' : 'MIT', _npmUser: {name: i ? 'a' : 'b'}
  }]))
  const packument = {name, versions, time: {}, 'dist-tags': {}}
  const cacheScope = createCacheScope({ttl: 60000, limit: 65536})
  const ctx = {cacheScope, config: {log: {level: 'error'}}}
  const check = async deny => {
    const rules = [{warn: {version: '>9'}}, {allow: {version: '0.x'}}, {warn: {version: '5'}}, {deny}]
    const pipeline = await getPipeline(rules, {ranges: cacheScope.semver.configured})
    const boundContext = {name, org, pipeline, packumentPrefix: 'pkg:'}
    cacheScope.cache.add('pkg:' + name, {headers: {}, buffer: Buffer.from(JSON.stringify(packument))})
    const {decisions} = await getPackument(ctx, {boundContext, check: true})
    const full = await getDirectives({}, {packument, boundContext})
    assert.deepEqual(keys.map(v => decisions.get(v)?.policy), keys.map(v => full[v]?.policy))
  }
  try {
    const version = '>=2.0.0-rc.1 <3'
    await check({name: /pkg$/, org: /^team$/, version})
    await check({name: ['other', /pkg$/g], org: [/^other/, /^team$/y]})
    await check({name: [/missing/, '@team/pkg@2'], '!org': ['other', /^third$/]})
    await check({'!name': [/missing/, 'other'], org: [/missing/, 'team'], version})
    await check({'!version': version})
    await check({name: '@team/pkg@2.0.0', version})
    await check({name: ['@team/pkg@1.0.0', '@team/pkg@2.1.0']})
    await check({'!name': ['@team/*@1.0.0', '@team/*@' + version]})
    await check({'!name': ['@other/*@1', '@other/*@2']})
    await check({name: ['@team/pkg@1', '@team/pkg-extra@2']})
    await check({name, version, cond: 'or'})
    await check({name: 'other', version, cond: 'or'})
    await check({'!name': 'other'})
    await check({name: ['other', '@team/*']})
    await check({name, org})
    await check({name: /missing/})
    await check({license: 'mit', version})
    await check({username: 'b', version})
    await check({'!license': 'ISC', '!version': version})
    versions['2.0.0'].license = 'ISC'
    versions['2.1.0+build']._npmUser.name = 'B'
    await check({license: 'osi', '!username': 'b', version})
    await check({'!license': 'MIT', username: 'a'})
    delete versions['2.0.0']._npmUser
    versions['2.1.0+build'].license = {type: 'MIT'}
    delete versions['3.0.0'].license
    await check({'!license': 'osi'})
    await check({username: 'a'})
    await check({license: 'osi', '!username': 'a', cond: 'or'})
    versions['2.0.0'].name = 'other'
    await check({name: 'other'})
    await check({name, version})
    await check({name: ['@team/pkg@1', '@team/pkg@2']})
  } finally { cacheScope.stop() }
})

test('preserves first match across indexed names, shared rules and mixed metadata', async () => {
  const name = '@team/pkg'
  const keys = ['1.0.0', '2.0.0', '3.0.0', '4.0.0', '5.0.0', '6.0.0']
  const versions = Object.fromEntries(keys.map(version => [version, {name, version, dist: {tarball: 'url'}}]))
  const pipeline = await getPipeline([
    {warn: {name: 'other', version: '1', cond: 'or'}},
    {deny: {name: ['@team/pkg@1', 'other@2', '@team/pkg@2']}},
    {warn: {name: 'other'}},
    {allow: {name: '@team/*', version: '<4'}},
    {deny: {name, version: '<5'}},
    {warn: {name, version: '5'}},
    {allow: {'!name': 'other'}}
  ])
  const boundContext = {name, org: '@team', pipeline, packumentPrefix: 'pkg:'}
  const cacheScope = createCacheScope({has: () => true, get: () => ({
    headers: {}, buffer: Buffer.from(JSON.stringify({name, versions, time: {}, 'dist-tags': {}}))
  })})
  const check = async () => {
    const ctx = {cacheScope, config: {log: {level: 'error'}}}
    const {decisions} = await getPackument(ctx, {boundContext, check: true})
    return keys.map(key => decisions.get(key)?.policy)
  }
  try {
    assert.deepEqual(await check(), ['warn', 'deny', 'allow', 'deny', 'warn', 'allow'])
    versions['4.0.0'].name = 'other'
    assert.deepEqual(await check(), ['warn', 'deny', 'allow', 'warn', 'warn', 'allow'])
  } finally { cacheScope.stop() }
})

test('isolates grouped name ranges when a rule changes during a read', async () => {
  const name = 'pkg', version = '2.0.0'
  const versions = Object.fromEntries(['1.0.0', version].map(v => [v, {name, version: v, dist: {tarball: 'url'}}]))
  const buffer = Buffer.from(JSON.stringify({name, versions, time: {}, 'dist-tags': {}}))
  const cacheScope = createCacheScope({has: () => true, get: () => ({headers: {}, buffer})})
  const pipeline = await getPipeline([{deny: {name: ['pkg@1', 'pkg@2']}}])
  const boundContext = {name, pipeline, packumentPrefix: 'pkg:'}
  const ctx = {cacheScope, config: {log: {level: 'error'}}}
  const check = () => getPackument(ctx, {boundContext, check: true})
  try {
    const pending = check()
    pipeline[0][1].name[1] = 'pkg@3'
    assert.equal((await pending).decisions.get(version).policy, 'deny')
    assert.equal((await check()).decisions.get(version), false)
    pipeline[0][1].name[1] = 'pkg@2'
    assert.equal((await check()).decisions.get(version).policy, 'deny')
  } finally { cacheScope.stop() }
})

test('prefetch only collects dependencies of allowed stable releases and preserves denial logs', async () => {
  const name = 'pkg', versions = {}
  for (const version of ['1.0.0', '2.0.0', '2.1.0', '3.0.0', '4.0.0-rc.1']) {
    versions[version] = {name, version, dist: {tarball: 'url'}, dependencies: {[version]: '*'}}
  }
  const packument = {name, versions, time: {}, 'dist-tags': {latest: '3.0.0'}}
  const cacheScope = createCacheScope({has: () => true, get: () => ({
    headers: {}, buffer: Buffer.from(JSON.stringify(packument))
  })})
  const logs = []
  const ctx = {cacheScope, logger: {info: line => logs.push(line)}}
  const pipeline = await getPipeline([{deny: {version: '3'}}])
  const boundContext = {name, pipeline, packumentPrefix: 'pkg:', registry: 'url', entrypoint: '/r'}
  const read = (depsLimit, prefetch = true) => getPackument(ctx, {boundContext, depsLimit, prefetch})
  try {
    const full = await read(2, false)
    assert.deepEqual(full.deps, ['2.1.0', '1.0.0'])
    assert.equal(full.directives['3.0.0'].policy, 'deny')
    assert.deepEqual(await read(2), {deps: full.deps, denied: full.denied})
    assert.deepEqual(await read(0), {deps: [], denied: full.denied})
    assert.deepEqual(logs, [full.denied[0], full.denied[0], full.denied[0]])
    boundContext.pipeline = await getPipeline([{deny: {name}}])
    assert.deepEqual((await read(2)).deps, [])
    boundContext.pipeline = await getPipeline([{deny: {filter: ({entry}) => {
      delete entry.dist.tarball
      return false
    }}}])
    await assert.rejects(read(0), e => e.statusCode === 502)
    boundContext.pipeline = pipeline
    delete versions['3.0.0'].dist
    assert.deepEqual((await read(1)).deps, ['2.1.0'])
    delete versions['2.0.0'].dist
    await assert.rejects(read(0), e => e.statusCode === 502)
  } finally { cacheScope.stop() }
})

test('shares the source but isolates selected versions and validates the whole package', async () => {
  const name = 'pkg'
  const versions = {}
  for (const version of ['1.0.0', '2.0.0', '3.0.0']) versions[version] = {name, version, dist: {tarball: 'url'}}
  let reads = 0
  const cacheScope = createCacheScope({has: () => true, get() {
    reads++
    return {headers: {}, buffer: Buffer.from(JSON.stringify({name, versions, time: {}, 'dist-tags': {}}))}
  }})
  const ctx = {cacheScope, config: {log: {level: 'error'}}}
  const pipeline = await getPipeline([{policy: 'deny', version: '2'}])
  const check = (version, group) => getPackument(ctx, {check: true, group, boundContext: {name, version, pipeline, packumentPrefix: 'pkg:'}})
  const [a, b, missing, full, pair] = await Promise.all([
    check('1.0.0'), check('2.0.0'), check('4.0.0'), check(),
    check('1.0.0', [{version: '1.0.0'}, {version: '2.0.0'}])
  ])
  assert.equal(reads, 1)
  assert.deepEqual([...a.decisions], [['1.0.0', false]])
  assert.equal(b.decisions.get('2.0.0').policy, 'deny')
  assert.equal(missing.decisions.size, 0)
  assert.equal(full.decisions.size, 3)
  assert.deepEqual([...pair.decisions.keys()], ['1.0.0', '2.0.0'])
  assert.equal((await check('__proto__')).decisions.size, 0)
  const messages = []
  ctx.logger = {info: message => messages.push(message)}
  assert.equal((await check('1.0.0')).decisions.size, 3)
  assert.match(messages[0], /denied pkg versions: 2\.0\.0/)
  delete ctx.logger
  delete versions['2.0.0'].dist
  assert.equal((await check('1.0.0')).decisions.get('1.0.0'), false)
  delete versions['3.0.0'].dist
  await assert.rejects(check('1.0.0'), {statusCode: 502})
  versions['3.0.0'].dist = {tarball: 'url'}
  versions['2.0.0'].version = 'unknown'
  await assert.rejects(check('1.0.0'), {statusCode: 502})
  cacheScope.stop()
})

test('shares immutable static decisions but budgets each version independently', async () => {
  const name = 'pkg', versions = {}
  for (const version of ['1.0.0', '2.0.0', '3.0.0', '4.0.0']) {
    versions[version] = {name, version, dist: {tarball: 'url'}}
  }
  const pipeline = await getPipeline([{deny: {version: '1 || 3'}}, {warn: {version: '2'}}])
  const boundContext = {name, pipeline, packumentPrefix: 'raw:'}
  const cacheScope = createCacheScope({ttl: 60000, limit: 65536})
  const {cache} = cacheScope
  try {
    const buffer = Buffer.from(JSON.stringify({name, versions, time: {}, 'dist-tags': {}}))
    cache.add('raw:pkg', {headers: {}, buffer})
    const {decisions, denied} = await getPackument({cacheScope, logger: {info() {}}}, {boundContext, check: true})
    assert.deepEqual(denied, ['denied pkg versions: 1.0.0,3.0.0 by std-plugin'])
    const [first, second, third, fourth] = decisions.values()
    assert.equal(first, third)
    assert.throws(() => { first.policy = 'allow' }, TypeError)
    assert.equal(second.policy, 'warn')
    assert.equal(fourth, false)
    const independent = new Map([...decisions].map(([key, value]) => [key, value && {...value}]))
    const {id} = cache.store.get('raw:pkg').policy
    assert.equal(cache.byteLength(), buffer.length + getByteLength({id, denied, decisions: independent}))
  } finally { cacheScope.stop() }
})

test('groups denials by plugin and rechecks visible tarballs after plugin edits', async () => {
  const name = 'pkg', versions = {}
  for (const version of ['1.0.0', '2.0.0', '3.0.0']) versions[version] = {name, version, dist: {tarball: 'url'}}
  const buffer = Buffer.from(JSON.stringify({name, versions, time: {}, 'dist-tags': {}}))
  const cacheScope = createCacheScope({has: () => true, get: () => ({headers: {}, buffer})})
  let policy = 'deny'
  function edit({entry}) {
    delete entry.dist.tarball
    return policy
  }
  const rules = [{deny: {version: '1 || 3'}}, {plugin: edit}]
  const pipeline = await getPipeline(rules)
  const boundContext = {name, pipeline, packumentPrefix: 'raw:'}
  const check = () => getPackument({cacheScope, logger: {info() {}}}, {boundContext, check: true})
  try {
    assert.deepEqual((await check()).denied, [
      'denied pkg versions: 1.0.0,3.0.0 by std-plugin',
      'denied pkg versions: 2.0.0 by edit'
    ])
    policy = 'allow'
    await assert.rejects(check(), {statusCode: 502})
  } finally { cacheScope.stop() }
})

test('only caches complete policy tables when space becomes available', async () => {
  const name = 'pkg', key = 'raw:pkg'
  const versions = {}
  for (const version of ['1.0.0', '2.0.0']) versions[version] = {name, version, dist: {tarball: 'url'}}
  const raw = {headers: {}, buffer: Buffer.from(JSON.stringify({name, versions, time: {}, 'dist-tags': {}}))}
  const cacheScope = createCacheScope({ttl: 60000, limit: raw.buffer.length + 1024})
  const ctx = {cacheScope, config: {log: {level: 'error'}}}
  const pipeline = await getPipeline([{deny: {version: '2'}}])
  const check = version => getPackument(ctx, {check: true, boundContext: {name, version, pipeline, packumentPrefix: 'raw:'}})
  try {
    cacheScope.cache.add(key, raw)
    cacheScope.cache.add('other', Buffer.alloc(1024))
    assert.deepEqual([...(await check('1.0.0')).decisions], [['1.0.0', false]])
    cacheScope.cache.del('other')
    const [full, shared] = await Promise.all([check('2.0.0'), check('1.0.0')])
    assert.equal(full, shared)
    assert.equal(full.decisions.get('2.0.0').policy, 'deny')
    assert.equal(full.decisions.get('1.0.0'), false)
    assert.equal(check('1.0.0'), full)
    pipeline[0][1].version = '1'
    assert.deepEqual([...(await check('2.0.0')).decisions], [['2.0.0', false]])
  } finally { cacheScope.stop() }
})

test('checks the requested package name even when a provider returns the same object for two keys', async () => {
  const buffer = Buffer.from(JSON.stringify({name: 'pkg', versions: {}, time: {}, 'dist-tags': {}}))
  const raw = {headers: {}, buffer}
  const cacheScope = createCacheScope({has: () => true, get: () => raw})
  const check = name => getPackument({cacheScope}, {
    check: true, boundContext: {name, pipeline: [], packumentPrefix: 'pkg:'}
  })
  try {
    await Promise.all([check('pkg'), assert.rejects(check('other'), {statusCode: 502})])
    await Promise.all([assert.rejects(check('other'), {statusCode: 502}), check('pkg')])
    assert.equal(cacheScope.hits.size, 0)
  } finally { cacheScope.stop() }
})

test('reuses validated release names across audits until the metadata expires or changes', async () => {
  const cacheScope = createCacheScope({packument: {ttl: 60000, limit: 65536}})
  const cache = cacheScope.caches.packument
  const name = 'pkg', key = 'raw:' + name
  const pipeline = await getPipeline([{plugin: ['npm-registry-firewall/audit', {critical: 'deny'}]}])
  const boundContext = {name, pipeline, registry: 'url', packumentPrefix: 'raw:', version: '1.0.0'}
  let inflates = 0, audits = 0
  const ctx = {cacheScope, config: {log: {level: 'error'}},
    inflater: {run: async (_, buffer) => { inflates++; return buffer }},
    auditQueue: {add: () => ++audits === 1 ? [] : [{severity: 'critical', vulnerable_versions: '*'}]}}
  const check = () => getPackument(ctx, {boundContext, check: true})
  const store = version => {
    const versions = {[version]: {name, version, dist: {tarball: 'url'}}}
    cache.add(key, {headers: {'content-encoding': 'gzip'},
      buffer: Buffer.from(JSON.stringify({name, versions, time: {}, 'dist-tags': {}}))})
  }
  try {
    store('1.0.0')
    const bytes = cache.byteLength()
    assert.equal((await check()).decisions.get('1.0.0'), false)
    assert.equal((await check()).decisions.get('1.0.0').policy, 'deny')
    assert.equal(inflates, 1)
    assert.ok(cache.byteLength() > bytes)
    store('2.0.0')
    assert.equal(cache.byteLength(), bytes)
    assert.equal((await check()).decisions.has('1.0.0'), false)
    assert.equal(inflates, 2)
    cache.store.get(key).validTill = 0
    assert.equal(cache.has(key), false)
    assert.equal(cache.byteLength(), 0)
  } finally { cacheScope.stop() }
})

test('limits a single audit to requested releases without retaining or skipping checks', async () => {
  const name = 'pkg', versions = {}
  for (const version of ['1.0.0', '2.0.0', '3.0.0']) versions[version] = {name, version, dist: {tarball: 'url'}}
  const cacheScope = createCacheScope({packument: {ttl: 60000, limit: 65536}})
  cacheScope.semver.versionCacheSize = 2
  const ctx = {cacheScope, config: {log: {level: 'error'}}}
  const store = () => cacheScope.cache.add('pkg:' + name, {
    headers: {}, buffer: Buffer.from(JSON.stringify({name, versions, time: {}, 'dist-tags': {}}))
  })
  const audit = {plugin: ['npm-registry-firewall/audit', {critical: 'deny'}]}
  const pipeline = await getPipeline([audit])
  const boundContext = {name, version: '1.0.0', pipeline, registry: 'url', packumentPrefix: 'pkg:'}
  const check = group => getPackument(ctx, {boundContext, group, check: true})
  let range = '>=2'
  ctx.auditQueue = {add: () => [{severity: 'critical', vulnerable_versions: range}]}
  try {
    store()
    const single = await check()
    assert.deepEqual([...single.decisions], [['1.0.0', false]])
    const pair = await check([{version: '1.0.0'}, {version: '2.0.0'}])
    assert.deepEqual([...pair.decisions.keys()], ['1.0.0', '2.0.0'])
    assert.equal(pair.decisions.get('2.0.0').policy, 'deny')
    assert.deepEqual(pair.denied, [])
    const directives = await getDirectives(ctx, {packument: {name, versions}, boundContext})
    directives['2.0.0'].policy = 'allow'
    assert.equal(directives['3.0.0'].policy, 'deny')
    const logs = []
    ctx.logger = {info: line => logs.push(line)}
    assert.deepEqual([...(await check()).decisions], [['1.0.0', false]])
    const batch = await check([{version: '1.0.0'}, {version: '2.0.0'}, {version: '4.0.0'}])
    assert.equal(batch.decisions.get('2.0.0').policy, 'deny')
    assert.equal(batch.decisions.has('4.0.0'), false)
    boundContext.version = '4.0.0'
    assert.equal((await check()).decisions.size, 0)
    boundContext.version = '1.0.0'
    assert.deepEqual(logs, Array(3).fill('denied pkg versions: 2.0.0,3.0.0 by audit-plugin'))
    assert.deepEqual([...cacheScope.semver.versions.keys()], ['1.0.0', '2.0.0'])
    delete ctx.logger
    versions['3.0.0'].name = 'other'
    store()
    assert.equal((await check()).decisions.size, 3)
    versions['3.0.0'].name = name
    store()
    range = 'invalid'
    boundContext.version = '4.0.0'
    await assert.rejects(check(), {statusCode: 502})
    boundContext.version = '1.0.0'
    // An earlier allow for the target cannot hide a failed audit of the other releases.
    boundContext.pipeline = await getPipeline([{allow: {version: '1'}}, audit])
    await assert.rejects(check(), {statusCode: 502})
    boundContext.pipeline = pipeline
    range = '1'
    assert.equal((await check()).decisions.get('1.0.0').policy, 'deny')
    delete versions['3.0.0'].dist
    store()
    await assert.rejects(check(), {statusCode: 502})
  } finally { cacheScope.stop() }
})

test('prunes only definite name misses and preserves the first match for every release', async () => {
  const name = '@team/pkg'
  const a = {name, version: '1.0.0'}, b = {name, version: '2.0.0'}
  const packument = {name, time: {}, versions: {[a.version]: a, [b.version]: b}}
  const miss = {name: 'other', policy: 'deny'}
  const policies = async rules => {
    const result = await getDirectives({}, {packument, rules})
    return Object.values(result).map(r => r && r.policy)
  }
  assert.deepEqual(await policies([miss, miss]), [false, false])
  for (const rule of [
    {name: '@team/pkg@1'}, {name: /pkg$/, version: '1'}, {name: '@team/p*', version: '1'},
    {name: 'other', cond: 'or', version: '1'}
  ]) {
    assert.deepEqual(await policies([miss, {...rule, policy: 'allow'}, {policy: 'deny'}]), ['allow', 'deny'])
  }
  b.name = 'other'
  assert.deepEqual(await policies([miss, {policy: 'allow'}]), ['allow', 'deny'])
  b.name = name
  const filter = ({entry}) => { entry.name = 'other'; return false }
  assert.deepEqual(await policies([{filter, policy: 'allow'}, miss]), ['deny', 'deny'])
})

test('shares scope checks per package and keeps negation, OR and scope changes local', async () => {
  const rules = [
    {deny: {'!org': ['team', '@trusted-*'], version: '1'}},
    {warn: {org: 'other', version: '2', cond: 'or'}},
    {allow: {org: '@team', name: '@team/pkg@1'}}
  ]
  const pipeline = await getPipeline(rules)
  const check = async org => {
    const name = org ? org + '/pkg' : 'pkg'
    const versions = Object.fromEntries(['1.0.0', '2.0.0'].map(version => [version, {name, version}]))
    const directives = await getDirectives({}, {packument: {name, versions}, boundContext: {name, org, pipeline}})
    return Object.values(directives).map(r => r && r.policy)
  }
  assert.deepEqual(await check('@team'), ['allow', 'warn'])
  assert.deepEqual(await check('@trusted-ci'), [false, 'warn'])
  assert.deepEqual(await check(), ['deny', 'warn'])
  pipeline[0][1].org.push(/^other$/g)
  assert.deepEqual(await check('@other'), ['warn', 'warn'])
  assert.deepEqual(await check('@team'), ['allow', 'warn'])
})

test('reuses only plain regexes within one package and preserves predicate order', async () => {
  const name = '@team/pkg'
  const versions = Object.fromEntries(['1.0.0', '2.0.0'].map(version => [version, {name, version}]))
  const check = async (rules, regexp) => {
    const pipeline = await getPipeline(rules, {regexp})
    const result = await getDirectives({}, {packument: {name, versions}, boundContext: {name, org: '@team', pipeline}})
    return Object.values(result).map(rule => rule && rule.policy)
  }
  assert.deepEqual(await check([
    {deny: {'!name': [/pkg$/, 'other']}}, {deny: {'!org': /^team$/}},
    {warn: {org: /^other$/, cond: 'or', version: '2'}}, {allow: {name: [/other/, '@team/pkg@1']}}
  ]), ['allow', 'warn'])
  assert.deepEqual(await check([
    {deny: {org: /^other$/, cond: 'or', version: '2'}}, {warn: {org: /^team$/y}}
  ]), ['warn', 'deny'])
  let calls = 0
  const custom = /pkg/
  custom.exec = () => ++calls === 1 ? [] : null
  await assert.rejects(check([{deny: {name: custom}}]), /unsupported RegExp/)
  assert.deepEqual(await check([{deny: {name: custom}}, {warn: {name: /pkg$/g}}], 'warn'), ['deny', 'warn'])
  assert.equal(calls, 2)
  assert.deepEqual(await check([{allow: {name: /^@team/}}, {deny: {name: custom}}], 'warn'), ['allow', 'allow'])
  assert.equal(calls, 2)
  versions['2.0.0'].name = 'other'
  assert.deepEqual(await check([{deny: {name: /^@team/}}]), ['deny', false])
})

test('keeps rule order across groups of package misses discovered on different releases', async () => {
  const cacheScope = createCacheScope(false)
  try {
    const pipeline = await getPipeline([
      {allow: {version: '1'}},
      {deny: {name: /^other/}},
      {deny: {name: /pkg$/, org: /^other/}},
      {warn: {org: /^other/, cond: 'or', version: '2'}},
      {deny: {'!name': /pkg$/}},
      {deny: {'!org': /^team$/}},
      {deny: {version: '4'}}
    ], {ranges: cacheScope.semver.configured})
    const keys = ['1.0.0', '2.0.0', '3.0.0', '4.0.0', '5.0.0']
    const check = async org => {
      const name = org + '/pkg'
      const versions = Object.fromEntries(keys.map(version => [version, {name, version}]))
      const result = await getDirectives({cacheScope}, {packument: {name, versions}, boundContext: {name, org, pipeline}})
      return keys.map(key => result[key]?.policy)
    }
    assert.deepEqual(await check('@team'), ['allow', 'warn', undefined, 'deny', undefined])
    assert.deepEqual(await check('@other'), ['allow', 'deny', 'deny', 'deny', 'deny'])
  } finally { cacheScope.stop() }
})

test('keeps all matching name ranges and negates their union once', async () => {
  const name = '@team/pkg'
  const versions = Object.fromEntries(['1.0.0', '2.0.0', '3.0.0'].map(version => [version, {name, version}]))
  const patterns = ['other@2', '@team/*@1', '@team/pkg@3']
  const pipeline = await getPipeline([{deny: {'!name': patterns}}, {warn: {name: patterns}}])
  const check = async () => {
    const result = await getDirectives({}, {packument: {name, versions}, boundContext: {name, pipeline}})
    return Object.values(result).map(r => r?.policy)
  }
  assert.deepEqual(await check(), ['warn', 'deny', 'warn'])
  pipeline[0][1].name.push(name)
  assert.deepEqual(await check(), ['warn', undefined, 'warn'])
  pipeline[1][1].name.push(/pkg$/g)
  assert.deepEqual(await check(), ['warn', 'warn', 'warn'])
})

test('matches exact releases and ranges in the same name list with semver caches disabled', async () => {
  const name = '@team/pkg'
  const keys = ['1.0.0', 'v1.0.0+build', '1.0.0-rc.1', '2.0.0-rc.1', '2.1.0', '3.0.0+build', '4.0.0']
  const versions = Object.fromEntries(keys.map(version => [version, {name, version}]))
  const patterns = ['@team/pkg@1.0.0', '@team/*@3.0.0', '@team/pkg@>=2.0.0-rc.1 <3']
  const cacheScope = createCacheScope(false, {config: {performance: {versionCacheSize: 0, rangeCacheSize: 0}}})
  try {
    const pipeline = await getPipeline([{allow: {'!name': patterns}}, {deny: {name: patterns}}])
    const check = async () => {
      const result = await getDirectives({cacheScope}, {packument: {name, versions}, boundContext: {name, pipeline}})
      return keys.map(key => result[key]?.policy)
    }
    assert.deepEqual(await check(), ['deny', 'deny', 'allow', 'deny', 'deny', 'deny', 'allow'])
    for (const [, opts] of pipeline) opts.name[0] = '@team/pkg@4.0.0'
    assert.deepEqual(await check(), ['allow', 'allow', 'allow', 'deny', 'deny', 'deny', 'deny'])
    assert.equal(cacheScope.semver.versions.size + cacheScope.semver.ranges.size, 0)
  } finally { cacheScope.stop() }
})

test('shares name checks only within a uniform package and keeps rule order', async () => {
  const name = '@team/pkg'
  const keys = ['1.0.0', '2.0.0']
  const versions = Object.fromEntries(keys.map(version => [version, {name, version}]))
  const packument = {name, versions, time: {}}
  const pipeline = await getPipeline([
    {name: 'other', policy: 'deny'},
    {name: ['other', '@team/p*'], version: '1', policy: 'allow'},
    {name: 'other', cond: 'or', version: '2', policy: 'warn'}
  ])
  const policies = async () => Object.values(await getDirectives({}, {packument, boundContext: {name, pipeline}}))
    .map(rule => rule && rule.policy)
  assert.deepEqual(await policies(), ['allow', 'warn'])
  pipeline[1][1].name[1] = '@team/pkg@2'
  assert.deepEqual(await policies(), [false, 'warn'])
  pipeline[1][1].cond = 'or'
  assert.deepEqual(await policies(), ['allow', 'allow'])
  versions['2.0.0'].name = 'other'
  assert.deepEqual(await policies(), ['allow', 'deny'])
})

test('replaces only the missing latest tag and prefers stable releases by publication time', () => {
  const rc = '4.0.0-rc.2'
  const versions = {'2.0.0': {}, [rc]: {}, '1.0.0': {}, '1.1.0': {}}
  const time = {'2.0.0': '2020-01-01', [rc]: '2024-01-01', '1.0.0': '2023-01-01', '1.1.0': '2023-01-01'}
  const tags = {latest: '3.0.0', rc}
  const result = guessDistTags(tags, versions, time)
  assert.deepEqual(result, {latest: '1.0.0', rc})
  assert.deepEqual(Object.keys(result), ['latest', 'rc'])
  assert.equal(guessDistTags(tags, {'4.0.0-rc.1': {}, [rc]: {}}, {...time, '4.0.0-rc.1': '2020-01-01'}).latest, rc)
  assert.equal(guessDistTags(tags, versions, {...time, [rc]: 'invalid'}).latest, '2.0.0')
})

test('renders identical bytes and ETags from private and shared metadata', async () => {
  const name = 'pkg', registry = 'https://registry.example'
  const versions = {}, time = {created: '2021-01-01', modified: '2023-01-01', extra: 'unused'}
  for (const version of ['1.0.0', '2.0.0', '3.0.0']) {
    versions[version] = {name, version, dist: {tarball: registry + '/' + version, integrity: 'hash'}}
    time[version] = '202' + version[0] + '-01-01'
  }
  const json = JSON.stringify({name, versions, time, 'dist-tags': {latest: '3.0.0'}})
  const raw = {headers: {'content-encoding': 'gzip'}, buffer: Buffer.from(json)}
  const cacheScope = createCacheScope({has: () => true, get: () => raw})
  let inflates = 0
  const ctx = {cacheScope, config: {log: {level: 'error'}},
    inflater: {run: async (_, data) => { inflates++; return data }}}
  const route = async (base, version) => {
    const pipeline = await getPipeline([{deny: {version}}])
    const boundContext = {name, registry, pipeline, entrypoint: base, packumentPrefix: 'raw:'}
    return () => getPackument(ctx, {base, boundContext, depsLimit: 0})
  }
  try {
    const a = await route('/a', '3'), b = await route('/b', '1')
    const first = await a(), second = await b()
    const body = JSON.parse(first.body)
    assert.deepEqual(Object.keys(body.time), ['created', 'modified', '1.0.0', '2.0.0'])
    assert.equal(body['dist-tags'].latest, '2.0.0')
    assert.equal(body.versions['2.0.0'].dist.tarball, '/a/2.0.0')
    assert.equal(JSON.parse(second.body).versions['2.0.0'].dist.tarball, '/b/2.0.0')
    assert.deepEqual(await Promise.all([a(), b()]), [first, second])
    assert.equal(inflates, 3)
    assert.equal(raw.buffer.toString(), json)
    assert.equal(cacheScope.hits.size, 0)
  } finally { cacheScope.stop() }
})

test('keeps keyed directives and original URLs when rendering multiple routes', async () => {
  const registry = 'https://registry.example'
  const tarball = registry + '/pkg/-/pkg-1.0.0.tgz'
  const versions = {'2.0.0': {version: '2.0.0'}, '1.0.0': {version: '1.0.0', dist: {tarball}}}
  const time = {created: '2021-01-01', modified: '2023-01-01', '2.0.0': '2023-01-01', '1.0.0': '2022-01-01'}
  const packument = {versions, time, 'dist-tags': {latest: '2.0.0'}}
  const directives = await getDirectives({}, {packument, rules: [{version: '2', policy: 'deny'}]})
  assert.equal(directives['1.0.0'], false)
  assert.equal(directives['2.0.0'].policy, 'deny')
  for (const entrypoint of ['/a', '/b']) {
    const patched = patchPackument({packument, directives, registry, entrypoint})
    assert.deepEqual(Object.keys(patched.versions), ['1.0.0'])
    assert.equal(patched['dist-tags'].latest, '1.0.0')
    assert.deepEqual(patched.time, {created: time.created, modified: time.modified, '1.0.0': time['1.0.0']})
    assert.equal(patched.versions['1.0.0'].dist.tarball, entrypoint + '/pkg/-/pkg-1.0.0.tgz')
  }
  assert.equal(versions['1.0.0'].dist.tarball, tarball)
})

test('keeps directive objects independent when several releases match one rule', async () => {
  const versions = {'1.0.0': {version: '1.0.0'}, '1.0.1': {version: '1.0.1'}}
  const result = await getDirectives({}, {packument: {versions}, rules: [{deny: {version: '1'}}]})
  result['1.0.0'].policy = 'allow'
  assert.equal(result['1.0.1'].policy, 'deny')
})

test('restores missing tags without reordering undated releases or replacing a valid latest', () => {
  const tags = {latest: '1.0.0', beta: '2.0.0-beta.3', rc: '2.0.0-rc.2'}
  const versions = {'1.0.0': {}, '1.1.0': {}}
  assert.deepEqual(guessDistTags(tags, versions, {}), {latest: '1.0.0', beta: undefined, rc: undefined})
  versions['2.0.0-beta.1'] = {}
  versions['2.0.0-beta.2'] = {}
  assert.deepEqual(guessDistTags(tags, versions, {}), {latest: '1.0.0', beta: '2.0.0-beta.1', rc: undefined})
})

test('restores each hidden tag by publication time and keeps the first release on ties', () => {
  const keys = ['1.0.0', '2.0.0-rc.2', '1.1.0-beta.1', '2.0.0-rc.1', '1.1.0-beta.2']
  const versions = Object.fromEntries(keys.map(v => [v, {}]))
  const time = Object.fromEntries(keys.map((v, i) => [v, '2026-01-0' + [1, 4, 2, 4, 3][i]]))
  const tags = {rc: 'removed', latest: 'removed', beta: 'removed', pinned: '1.1.0-beta.1'}
  const result = guessDistTags(tags, versions, time)
  assert.deepEqual(result, {rc: '2.0.0-rc.2', latest: '1.0.0', beta: '1.1.0-beta.2', pinned: tags.pinned})
  assert.deepEqual(Object.keys(result), Object.keys(tags))
  time['1.1.0-beta.2'] = 'invalid'
  assert.equal(guessDistTags(tags, versions, time).beta, '1.1.0-beta.1')
})

test('preserves tag order for ties and missing dates', () => {
  const versions = {'2.1.0-rc.2': {}, '1.2.0': {}, '1.3.0': {}}
  const tags = {latest: '2.0.0', rc: '2.0.0-rc.1'}
  for (const time of [{}, {'1.2.0': '2020-01-01', '1.3.0': '2020-01-01'}]) {
    assert.deepEqual(guessDistTags(tags, versions, time), {latest: '1.2.0', rc: '2.1.0-rc.2'})
  }
})

test('selects the newest other major regardless of insertion order', () => {
  const deps = list => getDeps({versions: Object.fromEntries(list.map(version => [version, {version, dependencies: {[version]: '*'}}]))})
  const releases = ['1.0.0', '3.0.0', '3.0.2', '2.0.0', '3.0.1']
  assert.deepEqual(deps(releases), ['3.0.2', '2.0.0'])
  assert.deepEqual(deps(releases.reverse()), ['3.0.2', '2.0.0'])
  assert.deepEqual(deps(['1.0.3', '1.0.1', '1.0.2']), ['1.0.3', '1.0.2'])
})

test('bounds dependency selection and preserves the two preferred releases', () => {
  const release = (version, dependencies) => ({version, dependencies})
  const versions = {
    '2.0.0': release('2.0.0', {older: '*'}),
    '2.1.0': release('2.1.0', {a: '*', b: '*'}),
    '1.0.0': release('1.0.0', {b: '*', c: '*', d: '*'}),
    '3.0.0-rc.1': release('3.0.0-rc.1', {rc: '*'})
  }
  assert.deepEqual(getDeps({versions}, 3), ['a', 'b', 'c'])
  assert.deepEqual(getDeps({versions}), ['a', 'b', 'c', 'd'])
  delete versions['1.0.0']
  assert.deepEqual(getDeps({versions}), ['a', 'b', 'older'])
  versions['2.1.0'].dependencies = 'invalid'
  assert.deepEqual(getDeps({versions}), ['older'])
  assert.deepEqual(getDeps({get versions() { throw Error('unused') }}, 0), [])
})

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
    await assert.rejects(getDirectives({}, {packument, rules: []}), {statusCode: 502})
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

test('bounds registry names before policy matching and dependency prefetch', async () => {
  const name = 'x'.repeat(215)
  const entry = {version: '1.0.0', name, dependencies: {[name]: '*', ok: '*'}}
  const packument = {versions: {'1.0.0': entry}}
  await assert.rejects(getDirectives({}, {packument, rules: [{deny: {name: /x/}}]}), {statusCode: 502})
  assert.deepEqual(getDeps(packument, 1), ['ok'])
})
