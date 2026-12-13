import {assert, testFactory} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {createApp, request} from '../../main/js/index.js'
import {makeDeferred} from '../../main/js/util.js'
import {createPopularity} from '../../main/js/firewall/popularity.js'

const test = testFactory('popularity', import.meta, createRegistry)
const config = registry => ({
  server: {port: 0}, log: {level: 'error'}, warmup: false,
  firewall: {'/a': {registry}, '/b': {registry, token: 'route-token'}}
})
const get = (app, path, authorization) => request({url: `http://127.0.0.1:${app.server.address().port}${path}`, authorization})

test('tracks local demand independently of storage and warmup', async ({registry}) => {
  const app = createApp({...config(registry), popularity: {limit: 2}})
  try {
    await app.start()
    await get(app, '/a/plain')
    await get(app, '/a/d')
    await get(app, '/a/d')
    await get(app, '/a/eventsource', 'Bearer client')
    await get(app, '/b/eventsource')
    const rows = await app.popularity.top('/a')
    assert.deepEqual(rows, [{name: 'd', count: 2}, {name: 'plain', count: 1}])
    rows[0].count = 0
    assert.deepEqual(await app.popularity.top('/a', 1), [{name: 'd', count: 2}])
    assert.deepEqual(await app.popularity.top('/b'), [{name: 'eventsource', count: 1}])
    assert.deepEqual(await app.popularity.top('/c'), [])
    await assert.rejects(app.popularity.top('/a', -1))
  } finally {
    await app.stop()
  }
})

test('shares an async provider across instances and warms only the requested top N', async ({registry}) => {
  const scopes = new Map()
  const provider = {
    closed: false,
    async record(key, name) {
      const counts = scopes.get(key) || new Map()
      scopes.set(key, counts)
      counts.set(name, (counts.get(name) || 0) + 1)
    },
    async top(key, limit) {
      return [...(scopes.get(key) || [])].map(([name, count]) => ({name, count}))
        .sort((a, b) => b.count - a.count).slice(0, limit)
    },
    close() { this.closed = true }
  }
  const first = createApp(config(registry), {popularity: provider})
  const second = createApp({
    ...config(registry), popularity: {limit: 5, provider},
    cache: {ttl: 1}, warmup: {popular: 1, blocking: true}
  })
  try {
    await first.start()
    await get(first, '/a/plain')
    await get(first, '/a/d')
    await get(first, '/a/d')
    await second.start()
    assert.deepEqual([...second.cache.store.keys()].map(k => k.split(':').pop()), ['d'])
    await get(second, '/a/d')
    await get(second, '/b/d')
    assert.deepEqual(await first.popularity.top('/a', 1), [{name: 'd', count: 3}])
    assert.deepEqual(await first.popularity.top('/b'), [{name: 'd', count: 1}])
    assert.equal(scopes.size, 2)
    for (const key of scopes.keys()) assert.ok(!key.includes('route-token') && !key.includes(registry))
  } finally {
    await Promise.all([first.stop(), second.stop()])
  }
  assert.equal(provider.closed, false)
})

const options = {firewall: [{base: '/a', registry: ['local']}], popularity: {limit: 2}, warmup: 0}

test('ages one-off names while retaining frequently requested packages', async () => {
  const ranking = createPopularity(options)
  for (let i = 0; i < 100; i++) {
    ranking.record({}, '/a', '@team/hot')
    ranking.record({}, '/a', 'once-' + i)
  }
  const rows = await ranking.top({}, '/a', 100)
  assert.equal(rows[0].name, '@team/hot')
  assert.ok(rows.length <= 2)
  await ranking.stop()
})

test('validates provider responses before using them as package paths', async () => {
  const ranking = createPopularity(options, {
    record() {},
    top: () => [{name: '../other', count: 3}, {name: 'd', count: 2}, {name: 'plain', count: 1}]
  })
  assert.deepEqual(await ranking.top({}, '/a', 9), [{name: 'd', count: 2}])
  await ranking.stop()
})

test('bounds slow observations and drains pending writes on shutdown', async () => {
  const gate = makeDeferred()
  let writes = 0
  const ranking = createPopularity(options, {
    top: () => [],
    record() { writes++; return gate.promise }
  })
  for (let i = 0; i < 1000; i++) ranking.record({}, '/a', 'd')
  assert.equal(writes, 64)
  const closing = ranking.stop()
  gate.resolve()
  await closing
  ranking.record({}, '/a', 'd')
  assert.equal(writes, 64)
})

test('provider failures leave startup lists and client requests working', async ({registry}) => {
  let calls = 0
  const provider = {
    async top() { throw Error('unavailable') },
    record() {
      if (++calls === 1) throw Error('unavailable')
      return Promise.reject(Error('unavailable'))
    }
  }
  const app = createApp({
    ...config(registry), cache: {ttl: 1},
    warmup: {packages: {'/a': ['d']}, popular: 2, blocking: true}
  }, {popularity: provider})
  try {
    await app.start()
    assert.equal(app.cache.size(), 1)
    for (let i = 0; i < 2; i++) assert.equal((await get(app, '/a/d')).statusCode, 200)
    assert.equal(calls, 2)
  } finally {
    await app.stop()
  }
})

test('keeps ranking opt-in and rejects conflicting or invalid providers', ({registry}) => {
  assert.equal(createApp(config(registry)).popularity, undefined)
  const provider = {record() {}, top() {return []}}
  for (const popularity of [{limit: -1}, {limit: 0}, {file: ''}, {provider: {}}, {provider, file: 'top.json'}]) {
    assert.throws(() => createApp({...config(registry), popularity}), /popularity/)
  }
})
