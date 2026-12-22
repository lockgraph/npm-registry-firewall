import {Buffer} from 'node:buffer'
import {testFactory, objectContaining, assert, sleep} from '../test-utils.js'
import { createCache, createCacheScope, hasHit, hasLocalKey, shareInFlight, cached } from '../../main/js/cache.js'
import { loadConfig } from '../../main/js/config.js'
import {makeDeferred} from '../../main/js/util.js'
import {getBoundContext, getDirectives, getPipeline} from '../../main/js/firewall/engine/common.js'

const test = testFactory('cache', import.meta, () => {
  const cache = createCache({ttl: 1000, evictionTimeout: 200})
  return {cache, close: () => clearInterval(cache.timer)}
})

test('charges empty audit results against the byte limit and releases their space', () => {
  const cache = createCache({ttl: 60000, limit: 8})
  try {
    for (const key of ['ab', 'cd', 'ef']) cache.add(key, [])
    assert.equal(cache.size(), 2)
    assert.equal(cache.byteLength(), 8)
    assert.deepEqual(cache.get('ab'), [])
    assert.equal(cache.has('ef'), false)
    cache.del('ab')
    cache.add('ef', [])
    assert.deepEqual(cache.get('ef'), [])
    assert.equal(cache.byteLength(), 8)
  } finally {
    cache.close()
  }
})

test('reuses only configured credentials and respects token and registry changes', () => {
  const cacheScope = createCacheScope()
  const registry = ['https://a', 'https://b']
  const key = (token, authorization) => getBoundContext({cacheScope}, {
    name: 'd', registry, token, req: {headers: {authorization}, base: '/r'}
  }, []).packumentPrefix
  const fixed = key('fixed')
  assert.equal(key('fixed', 'Bearer ignored'), fixed)
  assert.equal(key(undefined, 'Bearer fixed'), fixed)
  assert.notEqual(key(undefined, 'Bearer client'), fixed)
  assert.ok(!JSON.stringify([...cacheScope.prefixes]).includes('client'))
  assert.notEqual(key('rotated'), fixed)
  registry.reverse()
  assert.notEqual(key('fixed'), fixed)
  cacheScope.stop()
  assert.equal(cacheScope.prefixes.size, 0)
})

test('prepares configured ranges once and keeps rule edits in the bounded cache', async () => {
  const config = loadConfig({server: {}, performance: {rangeCacheSize: 1}, firewall: {
    '/r': {registry: 'local', rules: [
      {name: ['@org/pkg@^1', 'other@^1', /^other$/], policy: 'deny'},
      {version: '2.x', policy: 'warn'}, {version: '3', policy: 'allow'}
    ]}
  }})
  const cacheScope = createCacheScope(false, {config})
  const {configured, ranges} = cacheScope.semver
  const {rules} = config.firewall[0]
  const pipeline = await getPipeline(rules, undefined, undefined, configured)
  const name = '@org/pkg'
  const versions = {}
  for (const version of ['1.0.0', '2.1.0', '3.0.0']) versions[version] = {name, version}
  const run = async () => Object.values(await getDirectives({cacheScope}, {
    packument: {name, versions, time: {}}, boundContext: {name, pipeline}
  })).map(r => r?.policy)
  assert.deepEqual(await run(), ['deny', 'warn', 'allow'])
  assert.deepEqual([...configured.keys()], ['^1', '2.x', '3'])
  assert.equal(ranges.size, 0)
  rules[0].name = ['@org/*@2.x']
  assert.deepEqual(await run(), [undefined, 'deny', 'allow'])
  rules[0].name.push('@org/pkg@3')
  assert.deepEqual(await run(), [undefined, 'deny', 'deny'])
  rules[0].name.pop()
  rules[0].name[0] = '@org/pkg@4'
  rules[1].version = '1.x'
  assert.deepEqual(await run(), ['warn', undefined, 'allow'])
  assert.equal(ranges.size, 1)
  assert.equal(configured.size, 3)
  rules[1].version = '2.x'
  rules[1].cond = 'or'
  rules[1].name = [name]
  assert.deepEqual(await run(), ['warn', 'warn', 'warn'])
  rules[1].cond = 'and'
  rules[1].filter = () => true
  assert.deepEqual(await run(), ['warn', 'warn', 'warn'])
  cacheScope.stop()
  assert.equal(configured.size, 0)
})

test('bounds semver caches independently and clears them on stop', async () => {
  const scope = size => createCacheScope(false, {config: loadConfig({
    server: {}, firewall: {}, performance: {versionCacheSize: size, rangeCacheSize: 2 - size}
  })})
  const scopes = [0, 1, 2].map(scope)
  for (const [size, cacheScope] of scopes.entries()) {
    for (const version of ['1.0.0', '2.0.0']) {
      const packument = {versions: {[version]: {version}}}
      const rules = [{policy: 'deny', version}]
      const result = await getDirectives({cacheScope}, {packument, rules, boundContext: {}})
      assert.equal(result[version].policy, 'deny')
    }
    assert.equal(cacheScope.semver.versions.size, size)
    assert.equal(cacheScope.semver.ranges.size, 2 - size)
  }
  scopes[1].stop()
  assert.equal(scopes[1].semver.versions.size, 0)
  assert.equal(scopes[1].semver.ranges.size, 0)
  assert.equal(scopes[2].semver.versions.size, 2)
  scopes[2].stop()
  scopes[0].stop()
})

test('a large version scan fills free slots without evicting earlier parses', async () => {
  const cacheScope = createCacheScope(false, {config: {performance: {versionCacheSize: 2, rangeCacheSize: 0}}})
  const {versions} = cacheScope.semver
  const check = (...keys) => getDirectives({cacheScope}, {
    packument: {versions: Object.fromEntries(keys.map(version => [version, {version}]))},
    rules: [{deny: {version: '>=2'}}]
  })
  try {
    await check('1.0.0')
    const first = versions.get('1.0.0')
    for (let i = 0; i < 2; i++) {
      const result = await check('2.0.0-rc.1', '3.0.0', '4.0.0-rc.1')
      assert.equal(result['3.0.0'].policy, 'deny')
      assert.equal(result['4.0.0-rc.1'], false)
      assert.equal(versions.get('1.0.0'), first)
      assert.deepEqual([...versions.keys()], ['1.0.0', '2.0.0-rc.1'])
    }
    await check('3.0.0')
    assert.deepEqual([...versions.keys()], ['3.0.0'])
  } finally { cacheScope.stop() }
})

test('add, get and remove entry', ({cache}) => {
  cache.add('foo', 'bar', 1000)
  objectContaining(cache.store.get('foo'), {key: 'foo', value: 'bar', byteLength: 6})
  assert.equal(cache.get('foo'), 'bar')
  cache.del('foo')
  assert.equal(cache.get('foo'), null)
})

test('sweeps expired entries even without reads', async ({cache}) => {
  cache.add('baz', 'quz', 100)
  assert.equal(cache.get('baz'), 'quz')
  await sleep(400)
  assert.equal(cache.size(), 0)
})

test('charges the release index once and only to its current source', () => {
  const cache = createCache({ttl: 60000, limit: 11})
  const source = Buffer.alloc(1)
  const index = keys => cache.views.versions('pkg', source, keys)
  try {
    cache.add('pkg', source)
    assert.equal(index(['1.0.0', '2.0.0']), undefined)
    assert.equal(cache.byteLength(), 1)
    assert.deepEqual([...index(['1.0.0'])], ['1.0.0'])
    assert.equal(index(['1.0.0']), index())
    assert.equal(cache.byteLength(), 11)
    cache.add('pkg', Buffer.alloc(1))
    assert.equal(index(['1.0.0']), undefined)
    assert.equal(cache.byteLength(), 1)
  } finally { cache.close() }
})

test('only skips prefetch while all dependencies in budget are live in the same scope', async () => {
  const cache = createCache({ttl: 60000, limit: 4096})
  const parent = {name: 'root', packumentPrefix: 'private:'}
  const result = {deps: ['root', 'a', 'b', 'outside']}
  const warm = () => cache.views.warm(parent, result, 2)
  try {
    const raw = cache.add('private:root', {})
    cache.views.set('private:root', raw, 'id', result)
    cache.add('private:a', {})
    cache.add('public:b', {})
    assert.equal(warm(), false)
    cache.add('private:b', {})
    assert.equal(warm(), true)
    assert.equal(warm(), true)
    assert.equal(cache.views.warm(parent, {...result}, 2), false)
    cache.del('private:a')
    assert.equal(warm(), false)
    cache.add('private:a', {})
    assert.equal(warm(), true)
    cache.add('private:b', {}, 20)
    assert.equal(warm(), true)
    await sleep(30)
    assert.equal(warm(), false)
  } finally {
    cache.close()
  }
})

test('expires reads and warmup hits before the next sweep', () => {
  const cacheScope = createCacheScope({ttl: 60000})
  const {cache} = cacheScope
  try {
    for (const key of ['get', 'has', 'warmup']) {
      cache.add(key, 'old')
      cache.store.get(key).validTill = Date.now()
    }
    assert.equal(cache.get('get'), null)
    assert.equal(cache.has('has'), false)
    assert.equal(hasLocalKey({cacheScope}, 'warmup'), false)
    assert.equal(cache.size(), 0)
    assert.equal(cache.byteLength(), 0)
  } finally {
    cacheScope.stop()
  }
})

test('caps long sweep intervals without shortening the entry lifetime', () => {
  const ttl = 30 * 24 * 3600_000
  const cache = createCache({ttl})
  try {
    const now = Date.now()
    cache.add('key', 'data')
    assert.equal(cache.evictionTimeout, 2 ** 31 - 1)
    assert.ok(cache.store.get('key').validTill >= now + ttl)
  } finally {
    cache.close()
  }
})

test('shares a reload if an async entry expires between has and get', async () => {
  const cacheScope = createCacheScope({has: async () => true, get: async () => null, add() {}})
  let loads = 0
  const read = () => cached({cacheScope}, 'pkg', () => ++loads)
  const values = await Promise.all([read(), read()])
  assert.deepEqual(values, [1, 1])
})

test('keeps a late load from rolling back newer metadata or advisories', async () => {
  const cacheScope = createCacheScope({ttl: 60000, limit: 4096}, {config: {refresh: {interval: 1000}}})
  const client = {cacheScope}
  const refresh = {cacheScope, round: {refresh: true, hits: new Map()}}
  try {
    for (const [first, second, key] of [[client, refresh, 'packument:pkg'], [refresh, client, 'audit:pkg']]) {
      const gate = makeDeferred()
      const earlier = cached(first, key, () => gate.promise)
      const next = await cached(second, key, () => ['new'])
      cacheScope.views.set(key, next, 'rules', {body: Buffer.from('new')})
      gate.resolve(['old'])
      assert.deepEqual(await earlier, ['old'])
      assert.equal(cacheScope.cache.get(key), next)
      assert.equal(String(cacheScope.views.get(key, 'rules').body), 'new')
    }
    assert.equal(cacheScope.hits.size + refresh.round.hits.size, 0)
  } finally {
    cacheScope.stop()
  }
})

test('orders async writes to the same key without blocking unrelated entries', async () => {
  const gate = makeDeferred(), writing = makeDeferred(), values = new Map()
  const store = {
    has: key => values.has(key), get: key => values.get(key),
    async add(key, value) {
      if (value === 'old') {
        writing.resolve()
        await gate.promise
      }
      values.set(key, value)
    }
  }
  const cacheScope = createCacheScope(store, {config: {warmup: {}}})
  const refresh = {cacheScope, round: {refresh: true, hits: new Map()}}
  try {
    const first = cached({cacheScope}, 'a', () => 'old')
    await writing.promise
    await assert.rejects(cached(refresh, 'a', async () => { throw Error('offline') }), /offline/)
    const next = cached(refresh, 'a', () => 'new')
    await cached(refresh, 'b', () => 'other')
    assert.deepEqual([...values], [['b', 'other']])
    gate.resolve()
    await Promise.all([first, next])
    assert.equal(values.get('a'), 'new')
    assert.equal(cacheScope.writers.size, 0)
  } finally {
    gate.resolve()
    cacheScope.stop()
  }
})

test('marks a key in flight only until the request settles', async () => {
  const pending = cached({}, 'pending', () => 'value')
  assert.equal(hasHit({}, 'pending'), true)
  assert.equal(hasHit({}, 'other'), false)
  await pending
  assert.equal(hasHit({}, 'pending'), false)
})

test('shares concurrent work and permits a retry after failure', async () => {
  const key = 'gzip:example'
  const first = shareInFlight({}, key, async () => { throw Error('failed') })
  assert.equal(shareInFlight({}, key, async () => 'duplicate'), first)
  await assert.rejects(first, /failed/)
  assert.equal(await shareInFlight({}, key, async () => 'ok'), 'ok')
  assert.equal(hasHit({}, key), false)
})

test('enforces the configured limit in bytes', () => {
  const {cache: options} = loadConfig({server: {}, firewall: {}, cache: {ttl: 1, limit: 1024}})
  const cache = createCache(options)
  try {
    cache.add('large', Buffer.alloc(4096))
    assert.equal(cache.has('large'), false)
    cache.add('fits', Buffer.alloc(1024))
    cache.add('extra', Buffer.alloc(1))
    assert.equal(cache.has('fits'), true)
    assert.equal(cache.has('extra'), false)
    assert.equal(cache.byteLength(), 1024)
  } finally {
    clearInterval(cache.timer)
  }
})

test('counts only the current value after replacement', ({cache}) => {
  cache.add('key', 'abc')
  cache.add('key', 'a')
  assert.equal(cache.byteLength(), 2)
  cache.del('key')
  assert.equal(cache.byteLength(), 0)
})

test('reuses space on replacement and preserves the old value on overflow', () => {
  const cache = createCache({ttl: 1000, limit: 8})
  try {
    cache.add('other', 'x')
    cache.add('key', 'ab')
    cache.add('key', 'abc')
    assert.equal(cache.get('key'), 'abc')
    cache.add('key', 'abcd')
    assert.equal(cache.get('key'), 'abc')
    assert.equal(cache.byteLength(), 8)
  } finally {
    clearInterval(cache.timer)
  }
})

test('detaches admitted metadata from pooled buffers without copying rejected entries', async () => {
  const cacheScope = createCacheScope({ttl: 60000, limit: 64})
  const slab = Buffer.alloc(65536, 42)
  const load = name => cached({cacheScope}, name, async () => ({headers: {}, buffer: slab.subarray(0, 64)}))
  try {
    const raw = await load('packument:first')
    assert.equal(cacheScope.cache.get('packument:first'), raw)
    assert.deepEqual(raw.buffer, slab.subarray(0, 64))
    assert.equal(raw.buffer.buffer.byteLength, 64)
    assert.equal((await load('packument:next')).buffer.buffer, slab.buffer)
  } finally {
    await cacheScope.stop()
  }
})

test('retains only the admitted JSON and gzip bytes from shared buffers', () => {
  const cache = createCache({ttl: 60000, limit: 1024})
  try {
    const source = Buffer.alloc(1), slab = Buffer.alloc(65536)
    const body = slab.subarray(64, 128).fill(42)
    const compressed = slab.subarray(128, 144).fill(7)
    const result = {body}
    cache.add('pkg', source)
    cache.views.set('pkg', source, 'r', result)
    cache.views.compress('pkg', result, {body: compressed})
    assert.deepEqual(result.body, body)
    assert.deepEqual(result.gzip.body, compressed)
    assert.equal(result.body.buffer.byteLength, body.length)
    assert.equal(result.gzip.body.buffer.byteLength, compressed.length)
  } finally {
    cache.close()
  }
})

test('prefers a rendered response over a hidden one only if the replacement fits', () => {
  const cache = createCache({ttl: 60000, limit: 12})
  const source = Buffer.alloc(4), hidden = {denied: ['no']}, visible = {body: Buffer.alloc(6)}
  try {
    cache.add('pkg', source)
    cache.views.set('pkg', source, 'a', hidden)
    assert.equal(cache.byteLength(), 10)
    cache.views.set('pkg', source, 'b', {body: Buffer.alloc(7)})
    assert.equal(cache.views.get('pkg', 'a'), hidden)
    assert.equal(cache.byteLength(), 10)
    cache.views.set('pkg', source, 'b', visible)
    cache.views.set('pkg', source, 'a', hidden)
    assert.equal(cache.views.get('pkg', 'b'), visible)
    assert.equal(cache.views.get('pkg', 'a'), undefined)
    assert.equal(cache.byteLength(), 12)
    cache.del('pkg')
    assert.equal(cache.byteLength(), 0)
  } finally { cache.close() }
})

test('charges rendered responses to their source and ignores late writes after replacement', () => {
  const cache = createCache({ttl: 60000, limit: 12})
  try {
    const source = Buffer.alloc(4)
    const result = {body: Buffer.alloc(4)}
    cache.add('pkg', source)
    cache.views.set('pkg', source, 'r', {decisions: new Map([['1.0.0', false]])}, 'policy')
    assert.equal(cache.views.get('pkg', 'r', 'policy'), undefined)
    cache.views.set('pkg', source, 'r', result)
    assert.equal(cache.views.get('pkg', 'r'), result)
    assert.equal(cache.views.get('pkg', 's'), undefined)
    assert.equal(cache.byteLength(), 10)
    cache.views.compress('pkg', result, Buffer.alloc(3))
    assert.equal(result.gzip, undefined)
    cache.views.compress('pkg', result, Buffer.alloc(2))
    assert.equal(cache.byteLength(), 12)
    cache.add('pkg', Buffer.alloc(8))
    cache.views.set('pkg', source, 'r', result)
    assert.equal(cache.views.get('pkg', 'r'), undefined)
    assert.equal(cache.byteLength(), 8)
    cache.store.get('pkg').validTill = 0
    assert.equal(cache.views.get('pkg', 'r'), undefined)
    assert.equal(cache.byteLength(), 0)
  } finally {
    cache.close()
  }
})
