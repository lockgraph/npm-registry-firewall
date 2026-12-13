import {testFactory, objectContaining, assert, sleep} from '../test-utils.js'
import { createCache, createCacheScope, hasHit, hasLocalKey, shareInFlight, withCache } from '../../main/js/cache.js'
import {runInCtx} from '../../main/js/als.js'
import { loadConfig } from '../../main/js/config.js'

const test = testFactory('cache', import.meta, () => {
  const cache = createCache({ttl: 1000, evictionTimeout: 200})
  return {cache, close: () => clearInterval(cache.timer)}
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
    assert.equal(runInCtx({cacheScope}, () => hasLocalKey('warmup')), false)
    assert.equal(cache.size(), 0)
    assert.equal(cache.byteLength(), 0)
  } finally {
    cacheScope.stop()
  }
})

test('shares a reload if an async entry expires between has and get', async () => {
  const cacheScope = createCacheScope({has: async () => true, get: async () => null, add() {}})
  let loads = 0
  const read = () => withCache('pkg', () => ++loads)
  const values = await runInCtx({cacheScope}, () => Promise.all([read(), read()]))
  assert.deepEqual(values, [1, 1])
})

test('marks a key in flight only until the request settles', async () => {
  const pending = withCache('pending', () => 'value')
  assert.equal(hasHit('pending'), true)
  assert.equal(hasHit('other'), false)
  await pending
  assert.equal(hasHit('pending'), false)
})

test('shares concurrent work and permits a retry after failure', async () => {
  const key = 'gzip:example'
  const first = shareInFlight(key, async () => { throw Error('failed') })
  assert.equal(shareInFlight(key, async () => 'duplicate'), first)
  await assert.rejects(first, /failed/)
  assert.equal(await shareInFlight(key, async () => 'ok'), 'ok')
  assert.equal(hasHit(key), false)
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
