import {assert, sleep, testFactory} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {createApp, request, getCtx, getCache, stopCache} from '../../main/js/index.js'
import {cached} from '../../main/js/cache.js'
import {makeDeferred} from '../../main/js/util.js'

const test = testFactory('lifecycle', import.meta, createRegistry)

const create = (registry, cache = {ttl: 1}, metricsInterval) => createApp({
  server: {port: 0, metricsInterval}, log: {level: 'error'}, cache, warmup: false,
  firewall: {'/r': {registry}}
})
const get = (app, path, authorization) => request({url: `http://127.0.0.1:${app.server.address().port}${path}`, authorization})
  .then(res => JSON.parse(res.body))
const size = async app => (await get(app, '/metrics'))['cache-size']

test('isolates snapshot timings and counters across apps and restarts', async ({registry}) => {
  const a = create(registry, {ttl: 1, limit: 65536}, 10), b = create(registry, undefined, 10)
  const snapshot = app => get(app, '/metrics/snapshot')
  await Promise.all([a.start(), b.start()])
  try {
    await get(a, '/r/d')
    await get(a, '/r/d')
    a.config.server.entrypoint = 'https://changed.local'
    const pkg = await get(a, '/r/d')
    assert.equal(pkg.versions['0.1.0'].dist.tarball, 'https://changed.local/r/d/-/d-0.1.0.tgz')
    await sleep(30)
    const {responses, cache, metrics} = await snapshot(a)
    assert.equal(responses, 3)
    assert.deepEqual(cache, {hits: 1, misses: 1, viewHits: 1, joins: 0, inFlight: 0})
    assert.ok(metrics['response-time-p95'] >= 0)
    assert.ok(metrics['http-time-p99'] >= 0)
    assert.equal((await snapshot(b)).metrics['response-time-p95'], undefined)
    await a.stop()
    await a.start()
    assert.equal((await snapshot(a)).responses, 0)
  } finally {
    await Promise.all([a.stop(), b.stop()])
  }
})

test('keeps the last good snapshot on collection failure and stops sampling on shutdown', async () => {
  let calls = 0
  const cache = {get() {}, size() {
    if (++calls > 1) throw Error('unavailable')
    return 42
  }}
  for (const metrics of ['/metrics', null]) {
    calls = 0
    const app = createApp({server: {port: 0, metrics, metricsInterval: 10}, log: {level: 'error'}, firewall: {}, cache})
    await app.start()
    try {
      await sleep(30)
      if (metrics) {
        assert.ok(calls > 1)
        assert.equal((await get(app, '/metrics/snapshot')).metrics['cache-size'], 42)
      } else {
        await assert.rejects(get(app, '/metrics/snapshot'), {statusCode: 404})
        assert.equal(calls, 0)
      }
    } finally {
      await app.stop()
    }
    const stopped = calls
    await sleep(30)
    assert.equal(calls, stopped)
    if (metrics) {
      await app.start()
      try {
        await assert.rejects(get(app, '/metrics/snapshot'), {statusCode: 503})
      } finally {
        await app.stop()
      }
    }
  }
})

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
  a.config.server.entrypoint = 'https://first.local'
  b.config.server.entrypoint = 'https://second.local'
  try {
    const [left, right] = await Promise.all([get(a, '/r/d'), get(b, '/r/d')])
    assert.equal(left.versions['0.1.0'].dist.tarball, 'https://first.local/r/d/-/d-0.1.0.tgz')
    assert.equal(right.versions['0.1.0'].dist.tarball, 'https://second.local/r/d/-/d-0.1.0.tgz')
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

test('rejects saturated audit checks with 503 and isolates apps and restarts', async () => {
  const gate = makeDeferred(), entered = makeDeferred()
  const batches = []
  const {registry, close} = await createRegistry({advisories: async names => {
    batches.push(names)
    if (batches.length === 1) {
      entered.resolve()
      await gate.promise
    }
    return {}
  }})
  const create = () => createApp({
    server: {port: 0}, log: {level: 'error'}, warmup: false,
    performance: {auditConcurrency: 1, auditQueueSize: 1, auditBatchDelay: 0},
    firewall: {'/r': {registry, rules: [{plugin: 'npm-registry-firewall/audit'}]}}
  }, {logger: {error() {}, info() {}, debug() {}}})
  const a = create(), b = create()
  try {
    await Promise.all([a.start(), b.start()])
    const active = get(a, '/r/d').catch(() => {})
    await entered.promise
    await get(b, '/r/eventsource')
    const bulk = 'http://127.0.0.1:' + a.server.address().port + '/r/_check/bulk'
    await assert.rejects(request({url: bulk, method: 'POST', body: '["plain@1.0.0","ranges@1.0.0"]'}), {statusCode: 503})
    await a.stop()
    gate.resolve()
    await active
    await a.start()
    await get(a, '/r/d')
    assert.deepEqual(batches, [['d'], ['eventsource'], ['d']])
  } finally {
    gate.resolve()
    await Promise.all([a.stop(), b.stop()])
    await close()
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
    const pending = cached({}, 'key', () => gate.promise)
    await Promise.resolve()
    stopCache()
    const fresh = getCache({ttl: 60000})
    const current = cached({}, 'key', () => 'new')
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
    pending.push(cached(getCtx(), 'slow', () => value))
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

test('separates rendered responses by policy, URL, credentials and encoding', async ({registry}) => {
  const app = createApp({
    server: {port: 0}, cache: {ttl: 1, limit: 65536}, warmup: false, log: {level: 'error'},
    firewall: {
      '/r': {registry, rules: [{policy: 'deny', name: /^eventsource$/, version: '1.1.0'}]},
      '/s': {registry}
    }
  })
  try {
    await app.start()
    const path = '/r/eventsource'
    const url = 'http://127.0.0.1:' + app.server.address().port + path
    const gzip = () => request({url, gzip: true})
    const replies = await Promise.all([gzip(), gzip(), request({url}), get(app, '/s/eventsource')])
    const [a, b, plain, other] = replies
    assert.equal(a.headers['content-encoding'], 'gzip')
    assert.equal(plain.headers['content-encoding'], undefined)
    assert.equal(a.headers.etag, plain.headers.etag)
    assert.deepEqual(a.buffer, plain.buffer)
    assert.deepEqual(b.buffer, plain.buffer)
    assert.deepEqual(Object.keys(JSON.parse(plain.body).versions), ['1.1.1'])
    assert.equal(Object.keys(other.versions).length, 2)
    assert.equal((await get(app, path, 'Bearer private-token')).description, 'Private')
    assert.equal((await gzip()).body, plain.body)
    app.config.server.entrypoint = 'https://other.local'
    assert.match((await get(app, path)).versions['1.1.1'].dist.tarball, /^https:\/\/other\.local\/r\//)
    app.config.server.entrypoint = 'http://127.0.0.1:0'
    app.config.firewall[0].rules[0].name = [/^different$/]
    assert.equal(Object.keys((await get(app, path)).versions).length, 2)
  } finally {
    await app.stop()
  }
})

test('isolates nested metadata mutations from concurrent filters and built-in rules', async ({registry}) => {
  const seen = new Set()
  const filter = ({entry}) => {
    seen.add(entry.dist)
    entry.dist.tarball = 'https://local.invalid/changed'
    return false
  }
  const app = createApp({
    server: {port: 0, entrypoint: 'http://local'}, cache: {ttl: 1}, warmup: false, log: {level: 'error'},
    firewall: {'/a': {registry}, '/b': {registry}, '/f': {registry, rules: [{policy: 'deny', filter}]}}
  })
  await app.start()
  try {
    const urls = await Promise.all(['/f', '/a', '/b', '/f'].map(async base =>
      (await get(app, base + '/d')).versions['0.1.0'].dist.tarball))
    assert.equal(seen.size, 2)
    assert.deepEqual(urls, [
      'https://local.invalid/changed', 'http://local/a/d/-/d-0.1.0.tgz',
      'http://local/b/d/-/d-0.1.0.tgz', 'https://local.invalid/changed'
    ])
  } finally {
    await app.stop()
  }
})

test('shares static checks across versions until policy, credentials or source change', async ({registry}) => {
  const app = createApp({
    server: {port: 0}, cache: {ttl: 1, limit: 65536}, warmup: false, log: {level: 'error'},
    firewall: {'/r': {registry, rules: [{policy: 'deny', version: '1.1.0'}]}, '/other': {registry}}
  })
  await app.start()
  try {
    const tar = (version, route = '/r') => get(app, route + '/eventsource/-/eventsource-' + version + '.tgz')
    const check = '/r/_check/eventsource/1.1.0'
    await assert.rejects(tar('1.1.0'), {statusCode: 403})
    const [entry] = app.cache.store.values()
    const bytes = app.cache.byteLength()
    assert.ok(entry.policy)
    assert.equal(entry.view, undefined)
    assert.deepEqual(await get(app, check), {'eventsource@1.1.0': 'deny'})
    await assert.rejects(tar('1.1.1'), {statusCode: 302})
    await assert.rejects(tar('9.9.9'), {statusCode: 404})
    await assert.rejects(tar('1.1.0', '/other'), {statusCode: 302})
    assert.equal(app.cache.byteLength(), bytes)
    await assert.rejects(get(app, '/r/eventsource/-/eventsource-1.1.0.tgz', 'Bearer private'), {statusCode: 403})
    assert.equal(app.cache.size(), 2)
    app.config.firewall[0].rules[0].version = '1.1.1'
    await assert.rejects(tar('1.1.1'), {statusCode: 403})
    entry.validTill = 0
    await assert.rejects(tar('1.1.0'), {statusCode: 302})
    assert.notEqual(app.cache.store.get(entry.key), entry)
  } finally {
    await app.stop()
  }
})

test('tracks in-place rule edits for cached metadata and version checks', async ({registry}) => {
  const rules = [{policy: 'deny', name: ['ei', /EVENTSOURCE/], version: '1.1.0', dateRange: ['2022-01-01', '2024-01-01']}]
  const app = createApp({
    server: {port: 0}, cache: {ttl: 1, limit: 65536}, warmup: false, log: {level: 'error'},
    firewall: {'/r': {registry, rules}}
  })
  await app.start()
  try {
    const rule = app.config.firewall[0].rules[0]
    const verify = async denied => {
      const {versions} = await get(app, '/r/eventsource')
      assert.deepEqual(Object.keys(versions), denied ? ['1.1.1'] : ['1.1.0', '1.1.1'])
      assert.deepEqual(await get(app, '/r/_check/eventsource/1.1.0'), denied ? {'eventsource@1.1.0': 'deny'} : {})
    }
    await verify(false)
    const [entry] = app.cache.store.values()
    assert.ok(entry.view && entry.policy)
    rule.name[0] = /e/i
    await verify(true)
    rule.name[0] = 'ei'
    await verify(false)
    rule.name[1] = /EVENTSOURCE/i
    await verify(true)
    rule.dateRange[1] = Date.parse('2022-12-31')
    await verify(false)
    app.cache.del(entry.key)
    rule.dateRange[1] = Infinity
    await verify(true)
    rule.dateRange[1] = NaN
    await verify(false)
  } finally {
    await app.stop()
  }
})

test('never reuses decisions for a custom regexp with the same source and flags', async ({registry}) => {
  const app = createApp({
    server: {port: 0}, cache: {ttl: 1, limit: 65536}, warmup: false, log: {level: 'error'},
    firewall: {'/r': {registry, rules: [{deny: {name: /eventsource/, version: '1.1.0'}}]}}
  })
  await app.start()
  try {
    const check = () => get(app, '/r/_check/eventsource/1.1.0')
    const denied = {'eventsource@1.1.0': 'deny'}
    assert.deepEqual(await check(), denied)
    const pattern = app.config.firewall[0].rules[0].name[0]
    let match = false
    pattern.exec = () => match ? [] : null
    assert.deepEqual(await check(), {})
    match = true
    assert.deepEqual(await check(), denied)
    assert.equal(app.cache.size(), 1)
  } finally { await app.stop() }
})

test('counts only pending bulk checks against the concurrency limit', async ({registry}) => {
  const app = createApp({
    server: {port: 0}, cache: {ttl: 1, limit: 65536}, warmup: false, log: {level: 'error'},
    performance: {bulkConcurrency: 2}, firewall: {'/r': {registry, rules: [{policy: 'deny', name: /./}]}}
  })
  await app.start()
  try {
    await get(app, '/r/_check/d/0.1.0')
    const {cache} = app
    const read = cache.get
    const sizes = []
    cache.get = key => {
      sizes.push(cache.size())
      return read(key)
    }
    const url = 'http://127.0.0.1:' + app.server.address().port + '/r/_check/bulk'
    const entries = ['plain@1.0.0', 'd@0.1.0', 'eventsource@1.1.1', 'root1-a@1.0.0', 'eventsource@1.1.0']
    const res = await request({url, method: 'POST', body: JSON.stringify(entries)})
    assert.deepEqual(Object.keys(JSON.parse(res.body)), entries)
    // Both misses around the hit start before either completes. The third must wait.
    assert.deepEqual(sizes.slice(0, 2), [1, 1])
    assert.ok(sizes[2] > 1)
    assert.equal(sizes.length, 3)
  } finally {
    await app.stop()
  }
})

test('isolates bulk credentials and resolves the scope of each package', async ({registry}) => {
  const rules = [{policy: 'deny', org: 'antongolub'}]
  const app = createApp({
    server: {port: 0}, cache: {ttl: 1, limit: 65536}, warmup: false, log: {level: 'error'},
    firewall: {'/private': {registry, rules, token: 'private-token'}, '/public': {registry, rules}}
  })
  await app.start()
  try {
    const body = JSON.stringify(['d@0.1.0', '@antongolub/git-root@1.5.6', 'root1-a@1.0.0'])
    for (const route of ['/private', '/public']) {
      const url = 'http://127.0.0.1:' + app.server.address().port + route + '/_check/bulk'
      const res = await request({url, method: 'POST', body, authorization: 'Bearer private-token'})
      assert.deepEqual(JSON.parse(res.body), {'@antongolub/git-root@1.5.6': 'deny'})
    }
    assert.equal(app.cache.size(), 6)
    assert.equal((await get(app, '/private/root1-a')).description, 'Private')
    assert.equal((await get(app, '/public/root1-a')).description, 'root1-a')
    assert.equal(app.cache.size(), 6)
  } finally {
    await app.stop()
  }
})

test('never reuses decisions for filters, plugins, audit or age rules', async ({registry}) => {
  let checks = 0
  const filter = () => ++checks === 2
  const app = createApp({
    server: {port: 0}, cache: {ttl: 1, limit: 65536}, warmup: false, log: {level: 'error'},
    firewall: {
      '/f': {registry, rules: [{policy: 'deny', filter}]},
      '/p': {registry, rules: [{plugin: async () => ++checks === 4 && 'deny'}]},
      '/a': {registry, rules: [{plugin: 'npm-registry-firewall/audit'}]},
      '/t': {registry, rules: [{age: 1, policy: 'warn'}]}
    }
  })
  try {
    await app.start()
    for (const route of ['/f/d', '/p/d']) {
      const results = await Promise.allSettled([get(app, route), get(app, route)])
      assert.deepEqual(results.map(r => r.reason?.statusCode || 200).sort(), [200, 404])
    }
    await get(app, '/a/d')
    await get(app, '/t/d')
    for (const route of ['/f', '/p', '/a', '/t']) await get(app, route + '/_check/d/0.1.0')
    assert.equal(checks, 6)
    for (const entry of app.cache.store.values()) {
      assert.equal(entry.view, undefined)
      assert.equal(entry.policy, undefined)
    }
  } finally {
    await app.stop()
  }
})
