import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {assert, sleep, testFactory} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {createApp, request} from '../../main/js/index.js'
import {poolStats} from '../../main/js/http/agent.js'
import {sendRequest} from '../../main/js/http/client.js'
import {makeDeferred} from '../../main/js/util.js'

const test = testFactory('startup', import.meta, createRegistry)
const create = (registry, opts) => createApp({
  server: {port: 0}, log: {level: 'error'}, cache: {ttl: 1},
  firewall: {'/r': {registry}}, ...opts
})
const get = (app, path, authorization) => request({url: `http://127.0.0.1:${app.server.address().port}${path}`, authorization})
const names = cache => [...cache.store.keys()].map(key => key.split(':').pop()).sort()

test('shares the background limit across startup and prefetch without blocking clients', async ({registry}) => {
  const entered = makeDeferred(), gate = makeDeferred()
  const observe = () => false
  observe.warmup = ({name}) => {
    if (name === 'd') {
      entered.resolve()
      return gate.promise
    }
  }
  const app = create(registry, {
    server: {port: 0, metricsInterval: 10}, performance: {backgroundConcurrency: 1},
    firewall: {'/r': {registry, rules: [{plugin: [[observe, {}]]}]}},
    warmup: {packages: ['d']}, prefetch: {depth: 1, limit: 2}
  })
  try {
    await app.start()
    await entered.promise
    assert.equal((await get(app, '/r/root1')).statusCode, 200)
    await sleep(30)
    const {ready, queues} = JSON.parse((await get(app, '/metrics/snapshot')).body)
    assert.equal(ready, false)
    assert.deepEqual(queues.background, {active: 1, waiting: 2, limit: 1})
    assert.equal(queues.prefetch.workers, 2)
    gate.resolve()
    for (let i = 0; i < 100 && app.cache.size() < 4; i++) await sleep(5)
    assert.deepEqual(names(app.cache), ['d', 'root1', 'root1-a', 'root1-b'])
  } finally {
    gate.resolve()
    await app.stop()
  }
})

test('supersedes a live limit without restarting jobs or relying on telemetry', async ({registry}) => {
  const gate = makeDeferred(), entered = makeDeferred()
  const started = []
  const plugin = () => false
  plugin.warmup = ({name}) => {
    started.push(name)
    if (started.length === 2) entered.resolve()
    return gate.promise
  }
  const app = create(registry, {
    server: {port: 0, metrics: null}, warmup: {packages: ['d', 'plain', 'eventsource']},
    performance: {backgroundConcurrency: 2}, firewall: {'/r': {registry, rules: [{plugin}]}}
  })
  try {
    await app.start()
    await entered.promise
    assert.deepEqual(app.tune({backgroundConcurrency: 1}), {revision: 1, transitioning: true})
    assert.throws(() => app.tune({backgroundConcurrency: 0, inflateConcurrency: 2}), /inflateConcurrency/)
    assert.deepEqual(app.tune({}), {revision: 1, transitioning: true})
    assert.deepEqual(app.tune({backgroundConcurrency: 0}), {revision: 2, transitioning: false})
    for (let i = 0; i < 50 && started.length < 3; i++) await sleep(5)
    assert.deepEqual(started.sort(), ['d', 'eventsource', 'plain'])
    gate.resolve()
    for (let i = 0; i < 50 && !await get(app, '/ready').catch(() => null); i++) await sleep(5)
    assert.equal((await get(app, '/ready')).statusCode, 200)
    assert.deepEqual(app.tune({}), {revision: 2, transitioning: false})
  } finally {
    gate.resolve()
    await app.stop()
  }
})

test('warms only the specified route and rechecks policy on a hit', async ({registry}) => {
  const rules = [{plugin: [['npm-registry-firewall/audit', {critical: 'deny'}]]}]
  const app = create(registry, {
    firewall: {'/a': {registry}, '/b': {registry, rules, token: 'private-token'}},
    cache: {packument: {ttl: 5}, audit: {ttl: 2}},
    warmup: {packages: {'/b': ['eventsource', 'root1', 'eventsource']}, blocking: true},
    prefetch: {depth: 2, limit: 3}
  })
  try {
    await app.start()
    const {packument, audit} = app.caches
    assert.deepEqual(names(packument), ['eventsource', 'root1'])
    assert.deepEqual(names(audit), ['eventsource', 'root1'])
    assert.equal(app.cache.size(), 4)
    for (const {validTill} of audit.store.values()) assert.ok(validTill <= Date.now() + 120000)
    const pkg = JSON.parse((await get(app, '/b/eventsource')).body)
    assert.equal(pkg.description, 'Private')
    assert.deepEqual(Object.keys(pkg.versions), ['1.1.1'])
    assert.equal(app.cache.size(), 4)
    assert.equal(JSON.parse((await get(app, '/a/eventsource')).body).description, 'eventsource')
    assert.equal(app.cache.size(), 5)
    assert.equal(JSON.parse((await get(app, '/metrics')).body)['cache-size'], 5)
  } finally {
    await app.stop()
  }
})

test('warms only the audit store when metadata caching is disabled', async ({registry}) => {
  const app = create(registry, {
    firewall: {'/r': {registry, rules: [{plugin: 'npm-registry-firewall/audit'}]}},
    cache: {audit: {ttl: 1}}, warmup: {packages: ['d'], blocking: true}
  })
  try {
    await app.start()
    assert.deepEqual(names(app.caches.audit), ['d'])
    assert.equal(app.caches.packument, undefined)
  } finally {
    await app.stop()
  }
})

for (const blocking of [false, true]) {
  test(blocking ? 'waits before listening' : 'keeps liveness and traffic available while warming', async ({registry}) => {
    const gate = makeDeferred(), entered = makeDeferred()
    const cache = {
      has: key => {
        if (!key.endsWith(':d')) return false
        entered.resolve()
        return gate.promise
      },
      get() {}, add() {}
    }
    const app = create(registry, {cache, warmup: {packages: ['d'], blocking}})
    try {
      const start = app.start()
      await entered.promise
      if (blocking) assert.equal(app.server.listening, false)
      else {
        await start
        await assert.rejects(get(app, '/ready'), {statusCode: 503})
        assert.equal((await get(app, '/healthcheck')).statusCode, 200)
        assert.equal((await get(app, '/r/plain')).statusCode, 200)
      }
      gate.resolve(true)
      await start
      for (let i = 0; i < 50 && !await get(app, '/ready').catch(() => null); i++) await sleep(5)
      assert.equal((await get(app, '/ready')).statusCode, 200)
    } finally {
      gate.resolve(false)
      await app.stop()
    }
  })
}

test('bounds concurrent work and cancels outstanding startup on stop or timeout', async ({registry}) => {
  for (const stop of [true, false]) {
    const concurrency = stop ? 2 : 4
    const gate = makeDeferred(), entered = makeDeferred()
    let started = 0, writes = 0
    const cache = {
      has() {
        if (++started === concurrency) entered.resolve()
        return gate.promise
      },
      get() {}, add() { writes++ }
    }
    const warmup = {packages: ['d', 'eventsource', 'plain', 'root1', 'root2'], blocking: true, timeout: stop ? 30000 : 25}
    const app = create(registry, {cache, warmup, performance: stop ? {warmupConcurrency: concurrency} : undefined})
    try {
      const start = app.start()
      await entered.promise
      if (stop) await app.stop()
      await start
      assert.equal(app.server.listening, !stop)
      gate.resolve(false)
      await sleep(15)
      assert.equal(started, concurrency)
      assert.equal(writes, 0)
    } finally {
      gate.resolve(false)
      await app.stop()
    }
  }
})

// Observe TCP close directly. Some HTTP adapters emit request close on the first chunk.
const stallFirstRequest = async partial => {
  const started = makeDeferred(), closed = makeDeferred()
  let first, reads = 0
  const server = createServer(socket => {
    // Cancelling a partial response can reset the peer instead of sending FIN.
    socket.on('error', error => assert.equal(error.code, 'ECONNRESET'))
    socket.once('data', () => {
      reads++
      if (first) return socket.end('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\n\r\n{}')
      first = socket
      socket.once('close', closed.resolve)
      if (partial) socket.write('HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{')
      started.resolve()
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    registry: 'http://127.0.0.1:' + server.address().port,
    started: started.promise, closed: closed.promise,
    get reads() { return reads },
    release: () => first.end('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'),
    close() {
      first?.destroy()
      server.close()
    }
  }
}

test('bounds cancelled refresh requests behind a busy socket and resumes when it frees up', async () => {
  const upstream = await stallFirstRequest(false)
  const app = create(upstream.registry, {
    agent: {keepAlive: true, maxSockets: 1},
    warmup: {packages: [], blocking: true, timeout: 20},
    refresh: {packages: ['d'], interval: 10}
  })
  const pool = () => poolStats(app.config).http
  const busy = sendRequest(app, {url: upstream.registry + '/busy'})
  try {
    await upstream.started
    await app.start()
    for (let i = 0; i < 100 && !pool().queued; i++) await sleep(5)
    assert.equal(pool().queued, 1)
    for (let i = 0; i < 100 && pool().queued; i++) await sleep(2)
    assert.equal(pool().queued, 0)
    assert.equal(pool().active, 1)
    assert.equal(upstream.reads, 1)
    upstream.release()
    await busy
    for (let i = 0; i < 100 && upstream.reads === 1; i++) await sleep(5)
    assert.ok(upstream.reads > 1)
  } finally {
    upstream.close()
    await busy.catch(() => {})
    await app.stop()
  }
})

test('releases the only registry socket on warmup timeout', async () => {
  const upstream = await stallFirstRequest(true)
  const app = create(upstream.registry, {
    agent: {keepAlive: true, maxSockets: 1},
    warmup: {packages: ['d', 'plain'], timeout: 100, blocking: true}
  })
  try {
    await app.start()
    await upstream.started
    const url = 'http://127.0.0.1:' + app.server.address().port + '/r/-/live'
    assert.equal((await request({url, timeout: 1000})).body, '{}')
    await upstream.closed
    assert.equal(app.cache.size(), 0)
  } finally {
    upstream.close()
    await app.stop()
  }
})

test('aborts a pending refresh audit on stop and starts again with a fresh queue', async () => {
  const upstream = await stallFirstRequest(false)
  const {registry} = upstream
  const app = create(registry, {
    firewall: {'/r': {registry, rules: [{plugin: 'npm-registry-firewall/audit'}]}},
    cache: {audit: {ttl: 1}}, warmup: false, refresh: {packages: ['d'], interval: 10}
  })
  try {
    await app.start()
    await upstream.started
    await app.stop()
    await upstream.closed
    await app.start()
    for (let i = 0; i < 100 && !app.cache.size(); i++) await sleep(10)
    assert.deepEqual(names(app.caches.audit), ['d'])
  } finally {
    upstream.close()
    await app.stop()
  }
})

test('refreshes live entries without delaying hits or overlapping passes', async ({registry}) => {
  const entered = makeDeferred(), gate = makeDeferred()
  let stored, writes = 0
  const cache = {
    has: () => !!stored, get: () => stored,
    async add(key, value) {
      if (++writes === 2) {
        entered.resolve()
        await gate.promise
      }
      stored = value
    }
  }
  const app = create(registry, {
    cache, warmup: {packages: ['d'], blocking: true}, refresh: {interval: 10}
  })
  try {
    await app.start()
    await entered.promise
    assert.equal((await get(app, '/r/d')).statusCode, 200)
    await sleep(30)
    assert.equal(writes, 2)
  } finally {
    await app.stop()
    gate.resolve()
  }
  await sleep(30)
  assert.equal(writes, 2)
})

test('uses only successful local metadata requests for the next startup', async ({registry}) => {
  const dir = mkdtempSync(join(tmpdir(), 'nrf-popular-'))
  const history = join(dir, 'popular.json')
  const warmup = {popular: 1, history, blocking: true}
  const app = create(registry, {warmup})
  try {
    await app.start()
    assert.equal(app.cache.size(), 0)
    await get(app, '/r/plain')
    for (let i = 0; i < 2; i++) await get(app, '/r/d')
    for (let i = 0; i < 3; i++) await get(app, '/r/eventsource', 'Bearer client')
    await app.stop()
    const data = readFileSync(history, 'utf8')
    const [key] = Object.keys(JSON.parse(data))
    assert.deepEqual(JSON.parse(data)[key], [{name: 'd', count: 2}])
    await app.stop()
    assert.equal(readFileSync(history, 'utf8'), data)
    await app.start()
    assert.deepEqual(names(app.cache), ['d'])
    assert.deepEqual(await app.popularity.top('/r'), [{name: 'd', count: 2}])
    await app.stop()
    const other = create(registry, {warmup, firewall: {'/r': {registry, token: 'changed'}}})
    try {
      assert.deepEqual(await other.popularity.top('/r'), [])
    } finally {
      await other.stop()
    }
    writeFileSync(history, JSON.stringify({[key]: ['plain']}))
    await app.start()
    assert.deepEqual(await app.popularity.top('/r'), [{name: 'plain', count: 1}])
    await app.stop()
    writeFileSync(history, 'invalid')
    await app.start()
    assert.equal(app.cache.size(), 0)
  } finally {
    await app.stop()
    rmSync(dir, {recursive: true, force: true})
  }
})

test('rejects ambiguous targets and invalid budgets before starting', ({registry}) => {
  for (const options of [
    {warmup: {packages: ['d']}, firewall: {'/a': {registry}, '/b': {registry}}},
    {warmup: {packages: {'/other': ['d']}}},
    {warmup: {packages: ['../other']}},
    {warmup: {popular: -1}}, {warmup: {timeout: 0}},
    {prefetch: {depth: -1}}, {prefetch: {limit: 0.1}}, {refresh: {interval: 0}}
  ]) assert.throws(() => create(registry, options))
})

test('warms advisories even if the metadata provider fails', async ({registry}) => {
  const app = create(registry, {
    firewall: {'/r': {registry, rules: [{plugin: 'npm-registry-firewall/audit'}]}},
    cache: {
      packument: {get() {}, has() { throw Error('unavailable') }},
      audit: {ttl: 1}
    },
    warmup: {packages: ['eventsource'], blocking: true}
  })
  try {
    await app.start()
    assert.deepEqual(names(app.caches.audit), ['eventsource'])
  } finally {
    await app.stop()
  }
})

test('can refresh an explicit list with no startup pass', async ({registry}) => {
  const write = makeDeferred()
  const cache = {get() {}, has: () => true, add: key => write.resolve(key)}
  const app = create(registry, {
    warmup: false, cache, refresh: {packages: ['plain'], interval: 10}
  })
  try {
    await app.start()
    assert.ok((await write.promise).endsWith(':plain'))
  } finally {
    await app.stop()
  }
})
