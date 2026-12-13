import {assert, testFactory} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {createApp, request, getCache, stopCache} from '../../main/js/index.js'
import {withCache} from '../../main/js/cache.js'
import {makeDeferred} from '../../main/js/util.js'

const test = testFactory('lifecycle', import.meta, createRegistry)

const create = (registry, cache = {ttl: 1}) => createApp({
  server: {port: 0}, log: {level: 'error'}, cache, warmup: false,
  firewall: {'/r': {registry}}
})
const get = (app, path, authorization) => request({url: `http://127.0.0.1:${app.server.address().port}${path}`, authorization})
  .then(res => JSON.parse(res.body))
const size = async app => (await get(app, '/metrics'))['cache-size']

test.smoke('starts with an empty, working cache on every run', async ({registry}) => {
  const first = create(registry)
  for (let i = 0; i < 3; i++) {
    const app = i < 2 ? first : create(registry)
    await app.start()
    try {
      assert.equal(await size(app), 0)
      await get(app, '/r/d')
      assert.equal(await size(app), 1)
    } finally {
      await app.stop()
    }
  }
})

test('keeps simultaneous apps independent even for the same package', async ({registry}) => {
  const other = await createRegistry()
  const a = create(registry)
  const b = create(other.registry)
  await Promise.all([a.start(), b.start()])
  a.config.server.entrypoint = 'http://first.local'
  b.config.server.entrypoint = 'http://second.local'
  try {
    const [left, right] = await Promise.all([get(a, '/r/d'), get(b, '/r/d')])
    assert.equal(left.versions['0.1.0'].dist.tarball, 'http://first.local/r/d/-/d-0.1.0.tgz')
    assert.equal(right.versions['0.1.0'].dist.tarball, 'http://second.local/r/d/-/d-0.1.0.tgz')
    await get(a, '/r/eventsource')
    assert.equal(await size(a), 2)
    assert.equal(await size(b), 1)
    await a.stop()
    assert.equal(await size(b), 1)
  } finally {
    if (a.server.listening) await a.stop()
    await b.stop()
    await other.close()
  }
})

test('isolates metadata by registry order and audit results by endpoint', async ({registry}) => {
  const other = await createRegistry({advisories: {}})
  const rules = [{plugin: [['npm-registry-firewall/audit', {critical: 'deny'}]]}]
  const app = createApp({
    server: {port: 0}, log: {level: 'error'}, cache: {ttl: 1}, warmup: false,
    firewall: {
      '/a': {registry: [registry, other.registry], rules},
      '/b': {registry: [other.registry, registry], rules}
    }
  })
  await app.start()
  try {
    const versions = async route => Object.keys((await get(app, route + '/eventsource')).versions)
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await Promise.all([versions('/a'), versions('/b')]), [['1.1.1'], ['1.1.0', '1.1.1']])
      assert.equal(await size(app), 4)
    }
  } finally {
    await app.stop()
    await other.close()
  }
})

test('isolates audit exceptions across routes, warmup and repeated cache hits', async () => {
  const cve = 'CVE-2025-1234'
  const advisories = {eventsource: [{severity: 'critical', vulnerable_versions: '<1.1.1', cves: [cve]}]}
  const {registry, close} = await createRegistry({advisories})
  const audit = exclude => ({plugin: ['npm-registry-firewall/audit', {critical: 'deny', exclude}]})
  const app = createApp({
    server: {port: 0}, log: {level: 'error'}, cache: {ttl: 1}, warmup: 1,
    firewall: {
      '/strict': {registry, rules: [audit()]},
      '/exception': {registry, rules: [audit([cve]), {version: '1.1.0', policy: 'warn'}]}
    }
  })
  try {
    await app.start()
    const versions = async base => Object.keys((await get(app, base + '/eventsource')).versions)
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(await Promise.all([versions('/strict'), versions('/exception')]),
        [['1.1.1'], ['1.1.0', '1.1.1']])
      assert.equal(await size(app), 2)
    }
    assert.deepEqual(await get(app, '/exception/_check/eventsource/1.1.0'), {'eventsource@1.1.0': 'warn'})
    assert.deepEqual(await get(app, '/strict/_check/eventsource/1.1.0'), {'eventsource@1.1.0': 'deny'})

    advisories.eventsource[0].cves = ['CVE-2025-5678']
    for (const [key, entry] of app.cache.store) if (key.startsWith('audit:')) entry.validTill = 0
    assert.deepEqual(await get(app, '/exception/_check/eventsource/1.1.0'), {'eventsource@1.1.0': 'deny'})
  } finally {
    await app.stop()
    await close()
  }
})

test('rejects invalid or excessive advisory ranges without caching a clean result', async () => {
  const advisories = {eventsource: [{severity: 'critical', vulnerable_versions: 'invalid'}]}
  const {registry, close} = await createRegistry({advisories})
  const rules = [{plugin: [['npm-registry-firewall/audit', {critical: 'deny'}]]}]
  const app = createApp({
    server: {port: 0}, log: {level: 'error'}, cache: {ttl: 1}, warmup: false,
    firewall: {'/r': {registry, rules}}
  })
  await app.start()
  try {
    const range = Array(64).fill('<1.1.1').join(' || ')
    const record = vulnerable_versions => ({severity: 'critical', vulnerable_versions})
    for (const entries of [advisories.eventsource, [record(range + ' || 2')], Array(5).fill(record(range))]) {
      advisories.eventsource = entries
      await assert.rejects(get(app, '/r/eventsource'), {statusCode: 502})
      assert.equal(await size(app), 1) // Only the package metadata.
    }
    advisories.eventsource = Array(4).fill(record(range))
    for (let i = 0; i < 3; i++) {
      assert.deepEqual(Object.keys((await get(app, '/r/eventsource')).versions), ['1.1.1'])
      assert.equal(await size(app), 2)
    }
  } finally {
    await app.stop()
    await close()
  }
})

test('warms and serves cached dependency specs without interpreting them as rules', async ({registry}) => {
  const warmed = makeDeferred()
  const filter = ({entry}) => {
    if (entry.name === 'd') warmed.resolve()
    return false
  }
  const app = createApp({
    server: {port: 0}, log: {level: 'error'}, cache: {ttl: 1}, warmup: 1,
    firewall: {'/r': {registry, rules: [{policy: 'deny', filter}]}}
  })
  await app.start()
  try {
    const read = async () => (await get(app, '/r/ranges')).versions['1.0.0'].dependencies.d
    const spec = await read()
    assert.ok(spec.length > 4096)
    await warmed.promise
    assert.equal(await read(), spec)
    assert.equal(await size(app), 2)
    assert.equal((await get(app, '/healthcheck')).status, 'OK')
  } finally {
    await app.stop()
  }
})

test('shares metadata only for the same upstream authorization', async ({registry}) => {
  const app = createApp({
    server: {port: 0}, log: {level: 'error'}, cache: {ttl: 1}, warmup: false,
    firewall: {'/r': {registry}, '/fixed': {registry, token: 'private-token'}}
  })
  await app.start()
  try {
    for (let i = 0; i < 2; i++) {
      const results = await Promise.all([
        get(app, '/r/d', 'Bearer private-token'), get(app, '/r/d'), get(app, '/fixed/d', 'Bearer ignored')
      ])
      assert.deepEqual(results.map(r => r.description), ['Private', 'Property descriptor factory', 'Private'])
      assert.equal(await size(app), 2)
    }
    for (const key of app.cache.store.keys()) assert.ok(!key.includes('private-token'))
  } finally {
    await app.stop()
  }
})

test('detaches pending work and clears owned values on stop', async () => {
  const old = getCache({ttl: 60000})
  const gate = makeDeferred()
  try {
    old.add('existing', Buffer.alloc(1024))
    const pending = withCache('key', () => gate.promise)
    await Promise.resolve()
    stopCache()
    const fresh = getCache({ttl: 60000})
    const current = withCache('key', () => 'new')
    gate.resolve('old')
    assert.equal(await pending, 'old')
    assert.equal(await current, 'new')
    assert.equal(fresh.get('key'), 'new')
    assert.equal(old.size(), 0)
    assert.equal(old.byteLength(), 0)
  } finally {
    gate.resolve()
    stopCache()
  }
})

test('does not repopulate a stopped app when a background load finishes', async ({registry}) => {
  const gate = makeDeferred()
  const pending = []
  const filter = () => {
    const value = pending.length ? 'fresh' : gate.promise
    pending.push(withCache('slow', () => value))
    return false
  }
  const app = createApp({
    server: {port: 0}, cache: {ttl: 1}, log: {level: 'error'},
    firewall: {'/r': {registry, rules: [{policy: 'deny', filter}]}}
  })
  try {
    await app.start()
    await get(app, '/r/d')
    const old = app.cache
    await app.stop()
    await app.start()
    await get(app, '/r/d')
    gate.resolve('stale')
    assert.deepEqual(await Promise.all(pending), ['stale', 'fresh'])
    assert.equal(app.cache.get('slow'), 'fresh')
    assert.equal(old.size(), 0)
    assert.equal(old.byteLength(), 0)
  } finally {
    gate.resolve()
    await app.stop()
  }
})

test('leaves externally supplied async cache entries intact', async ({registry}) => {
  const entries = new Map()
  const cache = {
    async get(key) { return entries.get(key) },
    async has(key) { return entries.has(key) },
    async add(key, value) { entries.set(key, value) },
    async del(key) { entries.delete(key) }
  }
  const app = create(registry, cache)
  await app.start()
  try {
    assert.equal(app.cache, cache)
    await get(app, '/r/d')
  } finally {
    await app.stop()
  }
  assert.equal(entries.size, 1)
})
