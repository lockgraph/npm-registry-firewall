import http from 'node:http'
import {Buffer} from 'node:buffer'
import {EventEmitter, once} from 'node:events'
import {connect} from 'node:net'
import {randomBytes} from 'node:crypto'
import {constants, gzipSync} from 'node:zlib'
import {createInflater, gzip, gunzip, inflateOptions} from '../../main/js/zip.js'
import {testFactory, transport, assert, sleep} from '../test-utils.js'
import {createApp, request} from '../../main/js/index.js'
import {sendRequest} from '../../main/js/http/client.js'
import {closeAgents, agentFor, poolStats} from '../../main/js/http/agent.js'
import {bunFetch} from '../../main/js/http/pending.js'
import {makeDeferred} from '../../main/js/util.js'
import {getDirectives, getPipeline} from '../../main/js/firewall/engine/common.js'
import {getPackument, loadPackument} from '../../main/js/firewall/engine/packument.js'
import {checkTarball} from '../../main/js/firewall/engine/tarball.js'
import {createCacheScope, cachePrefix} from '../../main/js/cache.js'
import {createRegistry} from '../fixtures/registry.js'

const chunk = Buffer.alloc(32768, 0xab)

const test = testFactory('http', import.meta, async () => {
  let finish
  const server = http.createServer((req, res) => {
    if (req.url === '/-/stream' || req.url === '/-/known') {
      const part = req.url === '/-/known' ? chunk.subarray(0, 512) : chunk
      if (part !== chunk) res.setHeader('content-length', 2 * part.length)
      finish = () => res.end(part)
      return res.write(part)
    }
    if (req.url === '/-/large') return res.end(chunk)
    if (req.url === '/-/small') return res.end('small')
    if (req.url === '/broken') return res.writeHead(200, {'content-encoding': 'gzip'}).end('bad gzip')
    if (req.url === '/missing') return res.writeHead(404).end('not found')
    if (req.url === '/loop' || req.url === '/redirect') {
      const location = req.url === '/loop' ? '/loop' : base + '/ok'
      return res.writeHead(302, {location}).end('moved')
    }
    res.end('ok')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const agent = new http.Agent({keepAlive: true, maxSockets: 1})
  const app = createApp({server: {transport, port: 0}, performance: {proxyBufferBytes: 512}, firewall: {'/r': {registry: base}}})
  await app.start()
  return {
    url: 'http://127.0.0.1:' + app.server.address().port + '/r/-/',
    finish: () => finish(),
    send: path => sendRequest({config: {agent}}, {url: base + path, followRedirects: true}),
    async close() {
      await app.stop()
      agent.destroy()
      server.close()
    }
  }
})

test('cleans up after a failed bind and retries on the same port', async () => {
  const busy = http.createServer().listen(0, '127.0.0.1')
  await once(busy, 'listening')
  const server = {transport, host: '127.0.0.1', port: busy.address().port}
  const app = createApp({server, cache: {ttl: 1}, firewall: {}})
  try {
    await assert.rejects(app.start(), err => err.code === 'EADDRINUSE' || /Cannot listen/.test(err.message))
    assert.equal(app.cache.timer, undefined)
    await new Promise(resolve => busy.close(resolve))
    await app.start()
    assert.equal(app.server.address().port, server.port)
  } finally {
    if (busy.listening) busy.close()
    await app.stop()
  }
})

const collect = globalThis.gc || (globalThis.Bun && (() => Bun.gc(true)))
if (collect && typeof WeakRef === 'function') test('releases stopped app configurations', async () => {
  const run = async () => {
    const app = createApp({server: {transport, port: 0, maxConnections: 2}, firewall: {}})
    await app.start()
    await app.stop()
    return new WeakRef(app.config)
  }
  const refs = []
  for (let i = 0; i < 10; i++) refs.push(await run())
  for (let i = 0; i < 5; i++) {
    await sleep(10)
    collect()
  }
  assert.ok(refs.every(ref => !ref.deref()))
})

test('serves one serialized snapshot per interval under concurrent polling', async () => {
  let reads = 0, logs = 0
  const cache = {get() {}, size: () => ++reads}
  const server = {transport, port: 0, base: '/svc', metrics: '/stats', metricsInterval: 30000}
  const logger = {info() { logs++ }}
  const app = createApp({server, firewall: {}, cache, log: {level: 'error'}}, {logger})
  await app.start()
  try {
    const url = 'http://127.0.0.1:' + app.server.address().port + '/svc/stats/snapshot'
    const before = logs
    const replies = await Promise.all(Array.from({length: 32}, () => request({url})))
    assert.equal(reads, 1)
    assert.equal(logs, before)
    const {body, headers} = replies[0]
    assert.equal(headers['content-type'], 'application/json')
    assert.equal(+headers['content-length'], Buffer.byteLength(body))
    assert.ok(replies.every(r => r.body === body))
    assert.equal(JSON.parse(body).metrics['cache-size'], 1)
    await request({url: url.replace('/stats/snapshot', '/healthcheck')})
    assert.ok(logs > before)
  } finally {
    await app.stop()
  }
})

test('tunes live queues atomically, draining excess work before granting new slots', async () => {
  const gates = Array.from({length: 4}, makeDeferred)
  let started = 0
  const {registry, close} = await createRegistry({advisories: () => gates[started++].promise})
  const events = []
  const logger = {info: (msg, data) => { if (msg.startsWith('Concurrency')) events.push([msg, data]) }, debug() {}, error() {}}
  const app = createApp({
    server: {transport, port: 0, metricsInterval: 10}, cache: false,
    performance: {auditConcurrency: 2, auditBatchSize: 1, inflateConcurrency: 2},
    firewall: {'/r': {registry, rules: [{plugin: 'npm-registry-firewall/audit'}]}}
  }, {logger})
  const get = path => request({url: 'http://127.0.0.1:' + app.server.address().port + path})
  const snapshot = async () => JSON.parse((await get('/metrics/snapshot')).body)
  const jobs = []
  try {
    await app.start()
    const original = app.config.performance
    for (const patch of [{auditConcurrency: 0}, {auditConcurrency: 1, bulkMaxBytes: 10}, {inflateConcurrency: 0}]) {
      assert.throws(() => app.tune(patch))
      assert.equal(app.config.performance, original)
    }
    for (const name of ['d', 'eventsource', 'plain', 'root1']) jobs.push(get('/r/' + name))
    // The local queue can fill before both requests reach the registry.
    for (let i = 0; i < 100 && (started < 2 || (await snapshot()).queues.audit.queued !== 2); i++) await sleep(5)
    assert.equal(started, 2)
    assert.equal((await snapshot()).queues.audit.queued, 2)
    const patch = {auditConcurrency: 1, inflateConcurrency: 3, backgroundConcurrency: 2}
    assert.deepEqual(app.tune(patch), {revision: 1, transitioning: true})
    assert.equal(app.tune(patch).revision, 1)
    await sleep(30)
    const {queues, tuning} = await snapshot()
    assert.equal(tuning.transitioning, true)
    assert.equal(queues.audit.active, 2)
    assert.equal(queues.audit.concurrency, 1)
    assert.equal(queues.inflate.concurrency, 3)
    assert.equal(queues.background.limit, 2)
    gates[0].resolve({})
    await Promise.race(jobs)
    await sleep(30)
    assert.equal(started, 2)
    assert.deepEqual((await snapshot()).tuning, {revision: 1, transitioning: false})
    assert.deepEqual(events[1], ['Concurrency settled', 1])
    assert.deepEqual(app.tune({auditConcurrency: 3}), {revision: 2, transitioning: false})
    for (let i = 0; i < 100 && started < 4; i++) await sleep(5)
    assert.equal(started, 4)
    for (const gate of gates) gate.resolve({})
    assert.ok((await Promise.all(jobs)).every(r => r.statusCode === 200))
  } finally {
    for (const gate of gates) gate.resolve({})
    await Promise.allSettled(jobs)
    await app.stop()
    await close()
  }
  assert.throws(() => app.tune({auditConcurrency: 2}), /stopped/)
})

test('releases the only connection after a 404 with a body', async ({send}) => {
  await assert.rejects(send('/missing'), {statusCode: 404})
  assert.equal((await send('/ok')).body, 'ok')
})

test('follows redirects with a body on a single connection', async ({send}) => {
  assert.equal((await send('/redirect')).body, 'ok')
})

test('isolates app pools and leaves supplied agents under caller control', () => {
  const options = {keepAlive: true}
  const first = {agent: options}
  const second = {agent: options}
  const pool = config => agentFor({config}, false)
  const a = pool(first)
  const b = pool(second)
  assert.notEqual(a, b)
  assert.equal(pool(first), a)
  const external = {agent: b}
  assert.equal(pool(external), b)
  closeAgents(external)
  closeAgents(first)
  assert.equal(a.keepAlive, false)
  assert.equal(b.keepAlive, true)
  closeAgents(second)
})

test('bounds upstream concurrency and reuses a single connection for queued requests', async () => {
  const sockets = new Set()
  const server = http.createServer((req, res) => {
    sockets.add(req.socket)
    res.end('ok')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const registry = 'http://127.0.0.1:' + server.address().port
  const app = createApp({
    server: {}, firewall: {}, agent: {maxFreeSockets: 2, http: {maxSockets: 1}, https: {maxTotalSockets: 5}}
  })
  try {
    const ctx = {config: app.config}
    const pool = agentFor(ctx, true)
    assert.equal(pool.maxFreeSockets, 2)
    assert.equal(pool.maxTotalSockets, 5)
    assert.equal(pool.maxSockets, 1000)
    const replies = await Promise.all(Array.from({length: 8}, () => sendRequest(ctx, {url: registry})))
    assert.ok(replies.every(r => r.body === 'ok'))
    assert.equal(sockets.size, 1)
  } finally {
    await app.stop()
    server.close()
  }
})

test('selects the most specific registry pool and inherits protocol limits', async () => {
  const url = 'https://example.org'
  const app = createApp({server: {}, firewall: {}, agent: {
    maxPending: 4, https: {maxSockets: 8, maxFreeSockets: 2},
    registries: {root: {url, maxSockets: 6}, nested: {url: url + '/npm/', maxSockets: 1}}
  }})
  const pool = path => {
    const {host, pathname} = new URL(url + path)
    return agentFor(app, true, host, pathname)
  }
  const nested = pool('/npm')
  try {
    assert.equal(pool('/npm/pkg?query'), nested)
    assert.equal(nested.maxSockets, 1)
    assert.equal(nested.maxFreeSockets, 2)
    assert.equal(nested.options.maxPending, 4)
    assert.equal(pool('/npm2/pkg').maxSockets, 6)
    assert.equal(pool(':8443/npm').maxSockets, 8)
    assert.equal(agentFor(app, false, 'example.org', '/npm').maxSockets, 1000)
  } finally {
    await app.stop()
  }
  assert.equal(nested.keepAlive, false)
})

test('isolates registry pools on one host through saturation and redirects', async () => {
  const release = makeDeferred()
  const sockets = new Set()
  const server = http.createServer(async (req, res) => {
    if (req.url === '/redirect') return res.writeHead(302, {location: '/a/pkg'}).end()
    sockets.add(req.socket)
    await release.promise
    res.end('ok')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const a = url + '/a', b = url + '/b'
  const app = createApp({
    server: {transport, port: 0, metricsInterval: 10}, log: {level: 'error'},
    agent: {maxPending: 1, registries: {first: {url: a, maxSockets: 4, maxTotalSockets: 1}, second: {url: b, maxSockets: 2}}},
    firewall: {'/r': {registry: a}}
  })
  await app.start()
  const base = 'http://127.0.0.1:' + app.server.address().port
  const get = url => sendRequest(app, {url, followRedirects: true})
  const pending = [get(a), get(a), get(b), get(b)]
  try {
    await assert.rejects(request({url: base + '/r/-/small'}), {statusCode: 503})
    await assert.rejects(get(url + '/redirect'), {statusCode: 503})
    await sleep(30)
    const snapshot = await request({url: base + '/metrics/snapshot'})
    assert.ok(!snapshot.body.includes(url))
    const {first, second} = JSON.parse(snapshot.body).pools.registries
    assert.deepEqual(first, {active: 1, idle: 0, queued: 1, maxSockets: 4, maxTotalSockets: 1, maxPending: 1})
    assert.equal(Object.keys(agentFor(app, false, new URL(a).host, '/a').requests).length, 0)
    assert.equal(second.active, 2)
    assert.equal(second.queued, 0)
    assert.equal(sockets.size, 3)
    release.resolve()
    await Promise.all(pending)
    assert.equal((await get(a)).body, 'ok')
    // Bun owns socket reuse independently of the configured agent.
    if (!bunFetch) assert.equal(sockets.size, 3)
  } finally {
    release.resolve()
    await Promise.allSettled(pending)
    await app.stop()
    server.close()
  }
})

test('limits queued work per protocol and resumes after saturation', async () => {
  const release = makeDeferred()
  const server = http.createServer(async (_, res) => {
    await release.promise
    res.end('ok')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const app = createApp({
    server: {transport, port: 0, metricsInterval: 10}, log: {level: 'error'},
    agent: {http: {maxSockets: 1, maxPending: 1}}, firewall: {'/r': {registry: url}}
  })
  await app.start()
  const get = () => sendRequest({config: app.config}, {url})
  const pending = [get(), get()]
  try {
    const path = 'http://127.0.0.1:' + app.server.address().port + '/r/-/small'
    await assert.rejects(request({url: path}), {statusCode: 503})
    await sleep(30)
    const snapshot = await request({url: 'http://127.0.0.1:' + app.server.address().port + '/metrics/snapshot'})
    assert.ok(!snapshot.body.includes(url))
    const {pools, errors} = JSON.parse(snapshot.body)
    assert.equal(errors, 1)
    assert.deepEqual(pools.http, {active: 1, idle: 0, queued: 1, maxSockets: 1, maxTotalSockets: null, maxPending: 1})
    const packument = {versions: {'1.0.0': {name: 'pkg', version: '1.0.0'}}}
    const rules = [{plugin: 'npm-registry-firewall/audit'}]
    await assert.rejects(getDirectives({config: app.config}, {
      packument, rules, boundContext: {name: 'pkg', registry: url}
    }), {statusCode: 503})
    release.resolve()
    await Promise.all(pending)
    assert.equal((await request({url: path})).body, 'ok')
  } finally {
    release.resolve()
    await Promise.allSettled(pending)
    await app.stop()
    server.close()
  }
})

const withStalledRegistry = async (requestTimeout, check, maxPending) => {
  const started = makeDeferred()
  let held, closed = false, reads = 0
  const server = http.createServer((req, res) => {
    if (req.url === '/-/ok') return res.end('ok')
    if (++reads > 1) return res.writeHead(500).end()
    held = res
    req.once('aborted', () => { closed = true })
    res.once('close', () => { closed = true })
    if (req.url === '/-/wait') return started.resolve(res)
    if (req.url === '/-/drip') {
      const timer = setInterval(() => res.write('x'), 20)
      res.once('close', () => clearInterval(timer))
      return res.write('x')
    }
    if (req.url === '/-/missing') res.writeHead(404)
    else if (req.url === '/-/redirect') res.writeHead(302, {location: '/-/ok'})
    else res.writeHead(200, {'content-length': 512})
    res.write('x')
    started.resolve(res)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const registry = 'http://127.0.0.1:' + server.address().port
  const app = createApp({
    server: {transport, port: 0, requestTimeout}, log: {level: 'error'},
    agent: {keepAlive: true, maxSockets: 1, maxPending}, firewall: {'/r': {registry}}
  })
  try {
    await app.start()
    const get = path => request({url: 'http://127.0.0.1:' + app.server.address().port + '/r/' + path})
    await check(get, app, started.promise, registry)
    for (let i = 0; i < 100 && !closed; i++) await sleep(5)
    assert.ok(closed)
    assert.equal(reads, 1)
  } finally {
    held?.destroy()
    await app.stop()
    server.close()
  }
}

test('releases a paused response when the client closes before drain', () =>
  withStalledRegistry(0, async (get, app, started, registry) => {
    const paused = makeDeferred()
    const streamTo = Object.assign(new EventEmitter(), {
      writeHead() {},
      write() { paused.resolve(); return false }
    })
    const pending = sendRequest(app, {url: registry + '/-/small', streamTo, tarball: true})
    await paused.promise
    // Let the parser finish the 512-byte response while the consumer is paused.
    const response = await started
    response.end(Buffer.alloc(511))
    await sleep(30)
    streamTo.emit('close')
    await pending
    assert.equal(streamTo.listenerCount('drain'), 0)
    assert.equal((await get('-/ok')).body, 'ok')
  }))

test('cancels a reused socket before headers without replaying the request', () =>
  withStalledRegistry(0, async (get, app, started, registry) => {
    await get('-/ok')
    const streamTo = new EventEmitter()
    const pending = sendRequest(app, {url: registry + '/-/wait', streamTo})
    await started
    streamTo.emit('close')
    await pending
    assert.equal((await get('-/ok')).body, 'ok')
  }))

test('resumes queued requests after cancellation before socket assignment', async ({url}) => {
  for (const keepAlive of [true, false]) {
    const app = createApp({server: {}, firewall: {}, agent: {maxSockets: 1, keepAlive}})
    const streamTo = new EventEmitter()
    const get = target => sendRequest(app, {url: url + 'small', streamTo: target})
    try {
      const first = get(streamTo)
      const next = get()
      streamTo.emit('close')
      await first
      assert.equal((await next).body, 'small')
      assert.equal(poolStats(app.config).http.queued, 0)
    } finally {
      await app.stop()
    }
  }
})

test('frees a waiting slot on disconnect before the active download finishes', () =>
  withStalledRegistry(0, async (get, app, started) => {
    const open = path => {
      const socket = connect(app.server.address().port, '127.0.0.1')
      socket.on('error', () => {})
      socket.write(`GET /r/-/${path} HTTP/1.1\r\nHost: localhost\r\n\r\n`)
      return socket
    }
    const wait = async n => {
      for (let i = 0; i < 100 && poolStats(app.config).http.queued !== n; i++) await sleep(5)
      assert.equal(poolStats(app.config).http.queued, n)
    }
    const active = open('small')
    await started
    const abandoned = open('unused')
    await wait(1)
    assert.equal(Object.keys(agentFor(app, false).requests).length, 0)
    abandoned.destroy()
    await wait(0)
    const next = get('-/ok')
    await wait(1)
    active.destroy()
    assert.equal((await next).body, 'ok')
  }, 1))

test('removes expired reads and admits other origins while the queue is full', () =>
  withStalledRegistry(100, async (_, app, started, registry) => {
    const held = sendRequest(app, {url: registry + '/held'})
    const response = await started
    const ctx = {config: app.config, upstream: {pending: new Set()}}
    const local = 'http://127.0.0.1:' + app.server.address().port
    const expired = assert.rejects(sendRequest(ctx, {url: registry + '/expired'}), {statusCode: 408})
    try {
      assert.equal(poolStats(app.config).http.queued, 1)
      assert.equal((await sendRequest(ctx, {url: local + '/healthcheck'})).statusCode, 200)
      await expired
      assert.equal(poolStats(app.config).http.queued, 0)
      assert.equal(poolStats(app.config).http.active, 1)
    } finally {
      response.end(Buffer.alloc(511))
      await Promise.all([held, expired])
    }
  }, 1))

test('rejects queued calls on shutdown without dispatching them', () =>
  withStalledRegistry(0, async (_, app, started, registry) => {
    const active = sendRequest(app, {url: registry + '/held'})
    const response = await started
    const waiting = assert.rejects(sendRequest(app, {url: registry + '/waiting'}), {statusCode: 503})
    try {
      assert.equal(poolStats(app.config).http.queued, 1)
      await app.stop()
      await waiting
    } finally {
      response.end(Buffer.alloc(511))
      await active
    }
  }))

test('reclaims idle sockets when the pool cap blocks another origin', async ({url}) => {
  const app = createApp({
    server: {transport, port: 0}, firewall: {},
    agent: {keepAlive: true, maxTotalSockets: 1, maxPending: 2}
  })
  await app.start()
  const ctx = {config: app.config, upstream: {pending: new Set()}}
  try {
    assert.equal((await sendRequest(ctx, {url: url + 'small'})).body, 'small')
    const local = 'http://127.0.0.1:' + app.server.address().port + '/healthcheck'
    assert.equal((await sendRequest(ctx, {url: local})).statusCode, 200)
    assert.equal(poolStats(app.config).http.queued, 0)
    assert.equal(poolStats(app.config).http.idle, bunFetch ? 0 : 1)
  } finally {
    await app.stop()
  }
})

for (const path of ['-/small', '-/missing', '-/redirect', 'pkg']) {
  test('releases the only socket after an unfinished registry response for ' + path, () =>
    withStalledRegistry(100, async get => {
      if (path === '-/redirect') assert.equal((await get(path)).body, 'ok')
      else await assert.rejects(get(path), {statusCode: path === '-/missing' ? 404 : 408})
      assert.equal((await get('-/ok')).body, 'ok')
    }))
}

test('enforces the total deadline even if bytes keep arriving', () =>
  withStalledRegistry(150, async (get, app) => {
    const url = 'http://127.0.0.1:' + app.server.address().port + '/r/-/drip'
    const [res] = await once(http.get(url), 'response')
    res.on('error', () => {})
    const aborted = new Promise(resolve => res.once('aborted', resolve))
    res.resume()
    await aborted
    assert.equal(res.complete, false)
    assert.equal((await get('-/ok')).body, 'ok')
  }))

test('cancels active and queued reads on stop even without a request deadline', () =>
  withStalledRegistry(0, async (get, app, started) => {
    const pool = () => poolStats(app.config).http
    const pending = Promise.allSettled([get('a'), get('b')])
    await started
    for (let i = 0; i < 100 && !pool().queued; i++) await sleep(5)
    assert.equal(pool().queued, 1)
    await app.stop()
    await pending
    assert.equal(pool().queued, 0)
  }))

test('keeps a shared metadata read alive when the first client disconnects', async () => {
  const started = makeDeferred()
  let reads = 0
  const server = http.createServer((req, res) => {
    if (++reads === 1) started.resolve(res)
    else res.writeHead(500).end()
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const registry = 'http://127.0.0.1:' + server.address().port
  const app = createApp({server: {transport, port: 0}, cache: false, firewall: {'/r': {registry}}})
  try {
    await app.start()
    const url = 'http://127.0.0.1:' + app.server.address().port + '/r/d'
    const first = http.get(url)
    first.on('error', () => {})
    const held = await started.promise
    first.destroy()
    const second = request({url, timeout: 1000})
    await sleep(30)
    const dist = {tarball: registry + '/d/-/d-1.0.0.tgz'}
    held.end(JSON.stringify({name: 'd', time: {}, 'dist-tags': {}, versions: {'1.0.0': {name: 'd', version: '1.0.0', dist}}}))
    assert.equal(JSON.parse((await second).body).name, 'd')
    assert.equal(reads, 1)
  } finally {
    await app.stop()
    server.close()
  }
})

test('keeps the request deadline while a registry response is pending', async () => {
  const release = makeDeferred()
  const server = http.createServer(async (_, res) => {
    await release.promise
    res.end('ok')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const registry = 'http://127.0.0.1:' + server.address().port
  const app = createApp({
    server: {transport, port: 0, requestTimeout: 50}, log: {level: 'error'},
    firewall: {'/r': {registry}}
  })
  try {
    await app.start()
    const url = 'http://127.0.0.1:' + app.server.address().port + '/r/-/small'
    await assert.rejects(request({url, timeout: 2000}), {statusCode: 408})
    release.resolve()
    assert.equal((await request({url})).body, 'ok')
  } finally {
    release.resolve()
    await app.stop()
    server.close()
  }
})

test('isolates routes across restarts and closes requests outside the server base', async () => {
  const create = base => createApp({server: {transport, port: 0, base}, firewall: {}})
  const a = create('/a'), b = create('/b')
  const get = (app, base) => request({url: 'http://127.0.0.1:' + app.server.address().port + base + '/healthcheck', timeout: 1000})
  try {
    await a.start()
    assert.equal((await get(a, '/a')).statusCode, 200)
    await a.stop()
    await b.start()
    await a.start()
    assert.equal((await get(b, '/b')).statusCode, 200)
    await assert.rejects(get(b, '/a'), {statusCode: 404})
    assert.equal((await get(a, '/a')).statusCode, 200)
  } finally {
    await Promise.all([a.stop(), b.stop()])
  }
})

test('releases incoming connection slots after disconnect', async () => {
  const app = createApp({server: {transport, port: 0, maxConnections: 1}, firewall: {}})
  await app.start()
  const {port} = app.server.address()
  const first = connect(port, '127.0.0.1')
  try {
    await once(first, 'connect')
    const reuse = async () => {
      first.write('GET /healthcheck HTTP/1.1\r\nHost: localhost\r\n\r\n')
      const [data] = await once(first, 'data')
      assert.match(data.toString(), /^HTTP\/1\.1 200/)
    }
    await reuse()
    const get = () => request({url: 'http://127.0.0.1:' + port + '/healthcheck'})
    await assert.rejects(get())
    await reuse()
    first.end()
    await once(first, 'close')
    assert.equal((await get()).statusCode, 200)
  } finally {
    first.destroy()
    await app.stop()
  }
})

test('rejects broken compression and redirect loops without occupying the pool', async ({send}) => {
  await assert.rejects(send('/broken'))
  await assert.rejects(send('/loop'), /Too many redirects/)
  assert.equal((await send('/ok')).body, 'ok')
})

test.smoke('relays small and large payloads intact', async ({url}) => {
  assert.equal((await request({url: url + 'small'})).body, 'small')
  assert.deepEqual((await request({url: url + 'large'})).buffer, chunk)
})

test('bounds waiting inflates by count and compressed bytes, releasing slots after errors', async () => {
  const input = gzipSync(chunk)
  for (const [inflateQueueSize, inflateQueueBytes] of [[1, input.length * 2], [2, input.length]]) {
    const queue = createInflater({inflateConcurrency: 1, inflateQueueSize, inflateQueueBytes})
    const failed = assert.rejects(queue.run({}, input.subarray(0, -4)))
    const pending = queue.run({}, input)
    await assert.rejects(queue.run({}, input), {statusCode: 503})
    await failed
    assert.deepEqual(await pending, chunk)
    const next = await Promise.all([queue.run({}, input), queue.run({}, input)])
    assert.deepEqual(next, [chunk, chunk])
    const {peakQueued, peakQueuedBytes, rejected} = queue.stats()
    assert.deepEqual([peakQueued, peakQueuedBytes, rejected], [1, input.length, 1])
    queue.stop()
  }
})

test('alternates small inflates with FIFO and counts queued time', async () => {
  const small = gzipSync('pkg'), large = gzipSync(chunk)
  const queue = createInflater({inflateConcurrency: 1, inflateSmallBytes: small.length,
    inflateQueueSize: 4, inflateQueueBytes: 4 * large.length})
  const ctx = {telemetry: {samples: new Map()}}
  const order = []
  const jobs = [large, large, large, small, small].map((buffer, i) =>
    queue.run(ctx, buffer).then(() => order.push(i)))
  assert.equal(queue.stats().smallQueued, 2)
  await assert.rejects(queue.run(ctx, small), {statusCode: 503})
  await Promise.all(jobs)
  assert.deepEqual(order, [0, 3, 1, 4, 2])
  assert.equal(queue.stats().smallQueued, 0)
  assert.equal(queue.stats().queuedBytes, 0)
  assert.equal(ctx.telemetry.samples.get('inflate-wait').data.length, 4)
  queue.stop()
})

test('counts small slot reservations before waking waiters and lets FIFO use spare capacity', async () => {
  const small = gzipSync('pkg'), large = gzipSync(chunk)
  const queue = createInflater({inflateConcurrency: 3, inflateSmallBytes: small.length,
    inflateSmallSlots: 2, inflateQueueSize: 5, inflateQueueBytes: 5 * large.length})
  const jobs = [large, large, large, large, large, small, small, small].map(data => queue.run({}, data))
  // Reserve two slots synchronously, before any codec can finish.
  queue.slots.limit = 5
  queue.slots.drain()
  assert.equal(queue.stats().smallQueued, 1)
  queue.slots.limit = 6
  queue.slots.drain()
  assert.equal(queue.stats().smallQueued, 1)
  assert.equal(queue.stats().queued, 2)
  await Promise.all(jobs)
  assert.equal(queue.stats().active, 0)
  assert.equal(queue.stats().smallActive, 0)
  const batch = [small, small, small, small].map(data => queue.run({}, data))
  assert.equal(queue.stats().smallActive, 4)
  await Promise.all(batch)
  queue.stop()
})

test('starts a new inflate backlog with a fresh small-job turn', async () => {
  const small = gzipSync('pkg'), large = gzipSync(chunk)
  const queue = createInflater({inflateConcurrency: 1, inflateSmallBytes: small.length,
    inflateQueueSize: 2, inflateQueueBytes: large.length + small.length})
  await Promise.all([queue.run({}, large), queue.run({}, small)])
  const order = []
  await Promise.all([large, large, small].map((data, i) => queue.run({}, data).then(() => order.push(i))))
  assert.deepEqual(order, [0, 2, 1])
  queue.stop()
})

test('bounds small-job overtaking and releases failed reservations after a live shrink', async () => {
  const small = gzipSync('pkg'), large = gzipSync(chunk)
  const queue = createInflater({inflateConcurrency: 2, inflateSmallBytes: small.length,
    inflateSmallSlots: 2, inflateQueueSize: 3, inflateQueueBytes: 3 * large.length})
  const first = queue.run({}, large)
  queue.slots.limit = 1
  const order = []
  const waiting = queue.run({}, large).then(() => order.push('large'))
  const failed = assert.rejects(queue.run({}, small.subarray(0, -2))).then(() => order.push('failed'))
  const last = queue.run({}, small).then(() => order.push('small'))
  await Promise.all([first, waiting, failed, last])
  assert.deepEqual(order, ['failed', 'large', 'small'])
  assert.equal(queue.stats().smallActive, 0)
  queue.stop()
})

test('frees queued warmup bytes on timeout while the inflater is still busy', async () => {
  const small = gzipSync('pkg'), large = gzipSync(chunk)
  const queue = createInflater({inflateConcurrency: 1, inflateSmallBytes: small.length,
    inflateQueueSize: 2, inflateQueueBytes: large.length + small.length})
  const round = {pending: new Set()}
  const active = queue.run({}, large)
  const first = queue.run({}, large)
  const expired = assert.rejects(queue.run({round}, small), {statusCode: 503})
  round.cancelled = true
  for (const cancel of round.pending) cancel()
  const late = assert.rejects(queue.run({round}, small), {statusCode: 503})
  const {active: running, queued, queuedBytes, smallQueued} = queue.stats()
  const replacement = queue.run({}, small)
  await Promise.all([active, first, expired, late, replacement])
  assert.deepEqual([running, queued, queuedBytes, smallQueued], [1, 1, large.length, 0])
  assert.equal(round.pending.size, 0)
  assert.equal(queue.stats().queuedBytes, 0)
  queue.stop()
})

test('cancels a reserved warmup slot without releasing queue bytes twice', async () => {
  const data = gzipSync('pkg')
  const queue = createInflater({inflateConcurrency: 1, inflateSmallBytes: data.length,
    inflateQueueSize: 1, inflateQueueBytes: data.length})
  const round = {pending: new Set()}
  const active = queue.run({}, data)
  const telemetry = {samples: new Map()}
  const skipped = assert.rejects(queue.run({round, telemetry}, data), {statusCode: 503})
  queue.slots.limit = 2
  queue.slots.drain()
  round.cancelled = true
  for (const cancel of round.pending) cancel()
  const next = queue.run({}, data)
  assert.equal(queue.stats().queuedBytes, data.length)
  await Promise.all([active, skipped, next])
  assert.equal(telemetry.samples.has('inflate-wait'), false)
  assert.equal(round.pending.size, 0)
  assert.equal(queue.stats().smallActive, 0)
  assert.equal(queue.stats().queuedBytes, 0)
  queue.stop()
})

test('cancels an active native inflate with or without a budget and admits the next client', async () => {
  const data = gzipSync(chunk)
  const queue = createInflater({inflateConcurrency: 1, inflateQueueSize: 1, inflateQueueBytes: data.length})
  for (const reserve of [undefined, () => assert.fail('charged after cancellation')]) {
    const round = {pending: new Set()}
    const active = assert.rejects(queue.run({round}, data, reserve), {statusCode: 503})
    const next = queue.run({}, data)
    assert.equal(round.pending.size, 1)
    round.cancelled = true
    for (const cancel of round.pending) cancel()
    await active
    assert.deepEqual(await next, chunk)
    assert.equal(round.pending.size, 0)
    assert.equal(queue.stats().active, 0)
    assert.equal(queue.stats().rejected, 0)
  }
  queue.stop()
})

test('stops charging streamed output when refresh expires mid-inflate', async () => {
  const queue = createInflater({inflateConcurrency: 1})
  const round = {refresh: true}
  let charged = 0
  const active = queue.run({round}, gzipSync(chunk), bytes => { charged += bytes })
  round.cancelled = true
  await assert.rejects(active, {statusCode: 503})
  assert.equal(charged, 0)
  assert.equal(queue.stats().active, 0)
  queue.stop()
})

test('skips cancelled warmup jobs and rejects pending inflates on stop', async () => {
  const input = gzipSync(chunk)
  const queue = createInflater({inflateConcurrency: 1, inflateQueueSize: 2, inflateQueueBytes: input.length * 2})
  const active = queue.run({}, input)
  const round = {}
  const skipped = assert.rejects(queue.run({round}, input), {statusCode: 503})
  const last = queue.run({}, input)
  round.cancelled = true
  await Promise.all([active, skipped])
  assert.deepEqual(await last, chunk)
  const running = queue.run({}, input)
  const waiting = assert.rejects(queue.run({}, input), {statusCode: 503})
  queue.stop()
  await waiting
  await assert.rejects(queue.run({}, input), {statusCode: 503})
  assert.deepEqual(await running, chunk)
})

test('shares one inflate per source and returns 503 when all slots are occupied', async () => {
  const cache = {has: () => true, get(key) {
    const name = key.split(':').pop()
    const versions = {'1.0.0': {name, version: '1.0.0'}, '1.0.1': {name, version: '1.0.1'}}
    const buffer = gzipSync(JSON.stringify({name, versions, time: {}, 'dist-tags': {}}))
    return {buffer, headers: {'content-encoding': 'gzip'}}
  }}
  const app = createApp({
    server: {transport, port: 0, metricsInterval: 10}, cache, warmup: false, performance: {inflateConcurrency: 1, inflateQueueSize: 0},
    firewall: {'/r': {registry: 'http://localhost', rules: [{policy: 'deny', filter: () => true}]}}
  }, {logger: {debug() {}, info() {}, error() {}}})
  const check = versions => request({url: 'http://127.0.0.1:' + app.server.address().port + '/r/_check/bulk',
    method: 'POST', body: JSON.stringify(versions)})
  const rejected = async () => {
    const url = 'http://127.0.0.1:' + app.server.address().port + '/metrics/snapshot'
    return JSON.parse((await request({url})).body).queues.inflate.rejected
  }
  try {
    await app.start()
    await assert.rejects(check(['a@1.0.0', 'b@1.0.0']), {statusCode: 503})
    for (let i = 0; i < 50 && !await rejected(); i++) await sleep(5)
    assert.equal(await rejected(), 1)
    await app.stop()
    await app.start()
    const response = await check(['a@1.0.0', 'a@1.0.1'])
    assert.deepEqual(JSON.parse(response.body), {'a@1.0.0': 'deny', 'a@1.0.1': 'deny'})
    assert.equal(await rejected(), 0)
  } finally {
    await app.stop()
  }
})

test('bounds concurrent decoded metadata across profiles until async filters finish', async () => {
  const started = makeDeferred(), release = makeDeferred()
  const json = name => Buffer.from(JSON.stringify({name, time: {}, 'dist-tags': {latest: '1.0.0'},
    versions: {'1.0.0': {name, version: '1.0.0', dist: {tarball: 'url'}}}}))
  const limit = json('a').length
  const cache = {has: () => true, get(key) {
    const name = key.slice(-1), buffer = json(name)
    if (name === 'a') return {buffer: gzipSync(buffer), headers: {'content-encoding': 'gzip'}}
    return {buffer, headers: {}}
  }}
  const registry = 'http://localhost'
  const filter = async () => { started.resolve(); await release.promise; return false }
  const app = createApp({
    server: {transport, port: 0, metricsInterval: 10}, cache, warmup: false, log: {level: 'error'},
    performance: {packumentBudgetBytes: limit},
    firewall: {'/r': {registry, rules: [{deny: {filter}}]}, '/other': {registry}}
  })
  await app.start()
  const get = path => request({url: 'http://127.0.0.1:' + app.server.address().port + path})
  const active = get('/r/a')
  try {
    await Promise.race([active, started.promise])
    await assert.rejects(get('/other/b'), {statusCode: 503})
    await sleep(30)
    const snapshot = JSON.parse((await get('/metrics/snapshot')).body)
    assert.deepEqual(snapshot.packumentBudget, {limit, used: limit, peak: limit, rejected: 1})
    assert.ok(snapshot.timerDelayMs >= 0)
    release.resolve()
    await active
    assert.equal((await get('/other/b')).statusCode, 200)
  } finally {
    release.resolve()
    await app.stop()
  }
})

test('charges decoded gzip members once per shared parse and releases partial output', async () => {
  const name = 'pkg', version = '1.0.0'
  const json = Buffer.from(JSON.stringify({name, time: {}, 'dist-tags': {}, description: 'x'.repeat(65536),
    versions: {[version]: {name, version, dist: {tarball: 'url'}}}}))
  const packed = Buffer.concat([gzipSync(json.subarray(0, -1)), gzipSync(json.subarray(-1))])
  const raw = {headers: {'content-encoding': 'gzip'}, buffer: packed}
  const config = {performance: {packumentBudgetBytes: json.length, packumentMaxDecodedBytes: json.length + 1}}
  const cacheScope = createCacheScope({has: () => true, get: () => raw}, {config})
  const inflater = createInflater({inflateConcurrency: 1, inflateQueueSize: 0})
  const ctx = {config, cacheScope, inflater, telemetry: {joins: 0}}
  const boundContext = {name, version, pipeline: [], registry: 'local', packumentPrefix: 'packument:'}
  const read = base => getPackument(ctx, {base, boundContext})
  const {budget} = cacheScope
  try {
    const [a, b] = await Promise.all([read('/a'), read('/b')])
    assert.deepEqual(a.body, b.body)
    assert.equal(budget.peak, json.length)
    assert.ok(ctx.telemetry.joins > 0)
    assert.equal(budget.used, 0)
    raw.buffer = Buffer.concat([packed, gzipSync(' ')])
    await assert.rejects(read('/a'), {statusCode: 503})
    assert.equal(budget.rejected, 1)
    assert.equal(budget.used, 0)
    raw.buffer = packed.subarray(0, -2)
    await assert.rejects(read('/a'), {statusCode: 502})
    assert.equal(budget.used, 0)
    raw.buffer = packed
    config.performance.packumentMaxDecodedBytes = json.length - 1
    await assert.rejects(read('/a'), {statusCode: 502, upstream: 'oversized'})
    assert.equal(budget.used, 0)
    assert.equal(inflater.stats().active, 0)
  } finally {
    inflater.stop()
    cacheScope.stop()
  }
})

test('skips parsing cancelled metadata after an active inflate', async () => {
  const {registry, close} = await createRegistry()
  const config = {performance: {packumentBudgetBytes: 4096}}
  const cacheScope = createCacheScope({ttl: 10000}, {config})
  const round = {hits: new Map(), pending: new Set()}
  const inflater = {async run() {
    round.cancelled = true
    return Buffer.from('invalid JSON')
  }}
  try {
    const bound = {registry, name: 'd', packumentPrefix: 'packument:'}
    await assert.rejects(loadPackument({config, cacheScope, round, inflater}, bound, true), {statusCode: 503})
    assert.equal(cacheScope.budget.peak, 0)
    assert.equal(cacheScope.cache.size(), 0)
    assert.equal(round.hits.size, 0)
  } finally {
    cacheScope.stop()
    closeAgents(config)
    await close()
  }
})

test('returns the metadata budget after failed validation or cache writes', async () => {
  const {registry, close} = await createRegistry()
  const config = {performance: {packumentBudgetBytes: 4096}}
  const cache = {has: () => false, get() {}, add() { throw Error('write failed') }}
  const cacheScope = createCacheScope(cache, {config})
  const ctx = {cacheScope, config}
  const boundContext = {registry, name: 'd', pipeline: [], packumentPrefix: 'packument:'}
  try {
    await assert.rejects(loadPackument(ctx, boundContext, true), /write failed/)
    assert.ok(cacheScope.budget.peak > 0)
    assert.equal(cacheScope.budget.used, 0)
    cache.has = () => true
    cache.get = () => ({headers: {}, buffer: Buffer.from('{"name":"other","time":{},"versions":{},"dist-tags":{}}')})
    await assert.rejects(getPackument(ctx, {boundContext}), {statusCode: 502})
    assert.equal(cacheScope.budget.used, 0)
  } finally {
    cacheScope.stop()
    closeAgents(config)
    await close()
  }
})

test('shares the first parse across routes without sharing their tarball URLs', async () => {
  const {registry, close} = await createRegistry()
  const cacheScope = createCacheScope({ttl: 10000})
  let reads = 0
  const ctx = {cacheScope, config: {}, inflater: {run(ctx, data) {
    reads++
    return gunzip(ctx, data)
  }}}
  const bound = {registry, name: 'd', pipeline: [], packumentPrefix: cachePrefix('packument', registry)}
  const read = async base => {
    const result = await getPackument(ctx, {base, boundContext: {...bound, entrypoint: base}})
    return JSON.parse(result.body).versions['0.1.0'].dist.tarball
  }
  try {
    assert.deepEqual(await Promise.all([read('/a'), read('/b')]), ['/a/d/-/d-0.1.0.tgz', '/b/d/-/d-0.1.0.tgz'])
    assert.equal(reads, 1)
    assert.equal(cacheScope.hits.size, 0)
  } finally {
    cacheScope.stop()
    closeAgents(ctx.config)
    await close()
  }
})

test('limits decisions to requested versions when the cache cannot retain the source', async () => {
  const {registry, close} = await createRegistry()
  const cacheScope = createCacheScope({ttl: 60000, limit: 1})
  const ctx = {cacheScope, config: {log: {level: 'error'}}}
  const pipeline = await getPipeline([{deny: {version: '2'}}])
  const bound = {registry, pipeline, name: 'licensed', packumentPrefix: cachePrefix('packument', registry)}
  const check = version => getPackument(ctx, {check: true, boundContext: {...bound, version}})
  try {
    const [a, b, missing] = await Promise.all(['1.0.0', '2.0.0', '3.0.0'].map(check))
    assert.deepEqual([...a.decisions], [['1.0.0', false]])
    assert.equal(b.decisions.get('2.0.0').policy, 'deny')
    assert.equal(missing.decisions.size, 0)
    assert.equal(cacheScope.cache.size(), 0)
    assert.equal(cacheScope.hits.size, 0)
  } finally {
    cacheScope.stop()
    closeAgents(ctx.config)
    await close()
  }
})

test('joins uncached metadata and version checks during inflation and releases the read on success or failure', async () => {
  const {registry, close} = await createRegistry()
  const cacheScope = createCacheScope(false)
  const ctx = {cacheScope, config: {log: {level: 'error'}}}
  const pipeline = await getPipeline([{deny: {version: '2'}}])
  const bound = {registry, pipeline, name: 'licensed', packumentPrefix: cachePrefix('packument', registry)}
  let inflates = 0
  try {
    for (const [metadata, fail] of [[false, false], [true, false], [true, true], [false, true]]) {
      const started = makeDeferred(), resume = makeDeferred()
      ctx.inflater = {async run(ctx, data) {
        inflates++
        started.resolve()
        await resume.promise
        if (fail) throw Error('inflate failed')
        return gunzip(ctx, data)
      }}
      const check = version => getPackument(ctx, {check: true, boundContext: {...bound, version}})
      const first = metadata ? getPackument(ctx, {base: '/r', boundContext: bound}) : check('1.0.0')
      await Promise.race([started.promise, first])
      const second = check('2.0.0')
      const privateRead = !fail && getPackument(ctx, {boundContext: {
        ...bound, authorization: 'Bearer private-token', packumentPrefix: cachePrefix('packument', registry, 'Bearer private-token')
      }})
      resume.resolve()
      if (fail) await Promise.all([first, second].map(p => assert.rejects(p, {statusCode: 502})))
      else {
        const [a, b, other] = await Promise.all([first, second, privateRead])
        if (metadata) assert.deepEqual(Object.keys(JSON.parse(a.body).versions), ['1.0.0'])
        else assert.equal(a.decisions.get('1.0.0'), false)
        assert.equal(b.decisions.get('2.0.0').policy, 'deny')
        assert.equal(other.packument.description, 'Private')
      }
      assert.equal(cacheScope.hits.size, 0)
    }
    assert.equal(inflates, 6)
  } finally {
    cacheScope.stop()
    closeAgents(ctx.config)
    await close()
  }
})

test('shares uncached metadata only until gzip succeeds or fails', async () => {
  const zlib = new URL('../fixtures/paused-gzip.js', import.meta.url).href
  const {events} = await import(zlib)
  const {registry, close} = await createRegistry()
  const app = createApp({
    server: {transport, port: 0}, cache: false, zlib, log: {level: 'error'}, firewall: {'/r': {registry}}
  })
  let reads = 0, release, compressed
  events.on('read', () => reads++)
  try {
    await app.start()
    const url = 'http://127.0.0.1:' + app.server.address().port + '/r/d'
    for (const error of [null, Error('gzip failed')]) {
      reads = 0
      const started = once(events, 'compress')
      compressed = request({url, gzip: true})
      release = (await started)[0]
      const plain = await request({url})
      await assert.rejects(request({url, headers: {'if-none-match': plain.headers.etag}}), {statusCode: 304})
      assert.equal(reads, 1)
      const other = await request({url, authorization: 'Bearer private-token'})
      assert.equal(JSON.parse(other.body).description, 'Private')
      assert.equal(reads, 2)
      release(error)
      release = undefined
      if (error) await assert.rejects(compressed, {statusCode: 500})
      else assert.equal((await compressed).body, plain.body)
      await request({url})
      assert.equal(reads, 3)
    }
  } finally {
    release?.()
    await compressed?.catch(() => {})
    events.removeAllListeners()
    await app.stop()
    await close()
  }
})

test('drops lower-priority downloads as soon as a fallback is complete', async () => {
  const first = makeDeferred(), second = makeDeferred(), last = makeDeferred()
  let closed = false
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/a/')) return first.resolve(res)
    if (req.url.startsWith('/b/')) return second.resolve(res)
    req.once('aborted', () => { closed = true })
    res.once('close', () => { closed = true })
    res.write('partial')
    last.resolve()
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const registry = ['a', 'b', 'c'].map(path => 'http://127.0.0.1:' + server.address().port + '/' + path)
  const app = createApp({server: {transport, port: 0}, firewall: {'/r': {registry}}})
  try {
    await app.start()
    const reply = request({url: 'http://127.0.0.1:' + app.server.address().port + '/r/-/read'})
    const [a, b] = await Promise.all([first.promise, second.promise, last.promise])
    b.end('fallback')
    for (let i = 0; !closed && i < 100; i++) await sleep(5)
    const cancelled = closed
    a.end('primary')
    assert.equal((await reply).body, 'primary')
    assert.ok(cancelled)
  } finally {
    await app.stop()
    server.close()
  }
})

test('cancels private mirror reads on selection and disconnect, including redirects', async () => {
  let primary, secondary
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/a/')) return primary.resolve(res)
    if (req.url.startsWith('/b/')) return res.writeHead(302, {location: '/redirected'}).end()
    res.setHeader('proxy-authenticate', 'Basic')
    if (req.method !== 'HEAD') res.write('partial')
    secondary.resolve(res)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const app = createApp({
    server: {transport, port: 0, requestTimeout: 0}, agent: {maxSockets: 2, keepAlive: true},
    log: {level: 'error'}, firewall: {'/r': {registry: [origin + '/a', origin + '/b']}}
  })
  try {
    await app.start()
    const url = 'http://127.0.0.1:' + app.server.address().port + '/r/-/read'
    const drained = async action => {
      for (let i = 0; i < 100 && poolStats(app.config).http.active; i++) await sleep(5)
      const {active, queued} = poolStats(app.config).http
      assert.equal(active + queued, 0, action)
    }
    const check = async action => {
      primary = makeDeferred()
      secondary = makeDeferred()
      // Deno can replay a destroyed GET on a reused client socket.
      const client = http.get(url, {agent: action === 'disconnect' ? false : undefined})
      const reply = once(client, 'response')
      const [a, b] = await Promise.all([primary.promise, secondary.promise])
      if (action === 'disconnect') {
        reply.catch(() => {})
        client.destroy()
      } else {
        if (action === 'fallback') {
          b.end(' fallback')
          a.writeHead(404).end()
        } else a.end('first')
        const [response] = await reply
        assert.equal(response.headers['proxy-authenticate'], undefined)
        assert.ok(!response.headers['transfer-encoding'] || !response.headers['content-length'])
        let body = ''
        for await (const chunk of response) body += chunk
        assert.equal(body, action === 'fallback' ? 'partial fallback' : 'first')
      }
      await drained(action)
    }
    for (const action of ['fallback', 'win', 'disconnect']) await check(action)

    primary = makeDeferred()
    secondary = makeDeferred()
    const registry = [origin + '/a', origin + '/b']
    const probe = checkTarball({config: app.config}, {registry, url: 'pkg.tgz', download: {value: 'identity'}})
    const [a] = await Promise.all([primary.promise, secondary.promise])
    a.end()
    assert.equal(await probe, registry[0] + '/pkg.tgz')
    await drained('tarball HEAD')
  } finally {
    await app.stop()
    server.close()
  }
})

test('shares pending mirror reads across routes but isolates priorities, credentials and warmup', async () => {
  const calls = []
  const server = http.createServer((req, res) => {
    calls.push(req.method + ' ' + req.url)
    if (req.method === 'HEAD') return res.end()
    if (req.headers.authorization === 'private' && req.url === '/a/pkg') return res.end('authenticated')
    if (req.headers.authorization) return res.writeHead(403).end()
    if (req.url === '/a/pkg') return res.end('primary')
    if (req.url === '/b/pkg') return res.end('secondary')
    if (req.url === '/b/missing') return res.end('fallback')
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const [a, b] = ['/a', '/b'].map(path => 'http://127.0.0.1:' + server.address().port + path)
  const config = {firewall: [{registry: [a, b]}, {registry: [a]}]}
  const cacheScope = createCacheScope(false, {config})
  const ctx = {cacheScope, config}
  const read = async (registry, authorization, name = 'pkg', round) => {
    const packumentPrefix = cachePrefix('packument', registry, authorization)
    const {raw} = await loadPackument({...ctx, round}, {registry, name, authorization, packumentPrefix})
    return raw.buffer.toString()
  }
  const head = registry => checkTarball(ctx, {registry, url: 'pkg.tgz'})
  try {
    const round = {hits: new Map(), pending: new Set()}
    assert.deepEqual(await Promise.all([
      read([a, b]), read([b, a]), read([a]), read([a], 'private'), read([a], undefined, 'pkg', round),
      head([a, b]), head([b, a]), head([a, b])
    ]), ['primary', 'secondary', 'primary', 'authenticated', 'primary', a + '/pkg.tgz', b + '/pkg.tgz', a + '/pkg.tgz'])
    assert.deepEqual(calls.sort(), ['GET /a/pkg', 'GET /a/pkg', 'GET /a/pkg', 'GET /b/pkg', 'HEAD /a/pkg.tgz', 'HEAD /b/pkg.tgz'])
    const missing = () => read([a], undefined, 'missing')
    const [fallback] = await Promise.all([read([a, b], undefined, 'missing'), assert.rejects(missing(), {statusCode: 404})])
    assert.equal(fallback, 'fallback')
    await assert.rejects(missing(), {statusCode: 404})
    assert.equal(calls.filter(s => s === 'GET /a/missing').length, 2)
    assert.equal(cacheScope.hits.size + round.hits.size, 0)
  } finally {
    closeAgents(config)
    cacheScope.stop()
    server.close()
  }
})

test('applies native gzip levels per app and preserves the decoded data', async () => {
  const compress = gzipLevel => gzip({config: {performance: {gzipLevel}}}, chunk)
  const [stored, fast] = await Promise.all([compress(0), compress(1)])
  assert.ok(stored.length > fast.length)
  for (const body of [stored, fast]) assert.ok((await gunzip({}, body)).equals(chunk))
})

test('round-trips incompressible gzip input across the native chunk boundary', async () => {
  const {Z_DEFAULT_CHUNK, Z_MIN_CHUNK} = constants
  for (const size of [0, 1, Z_DEFAULT_CHUNK - Z_MIN_CHUNK, Z_DEFAULT_CHUNK, Z_DEFAULT_CHUNK * 2]) {
    const data = randomBytes(size)
    assert.ok((await gunzip({}, await gzip({}, data))).equals(data))
  }
})

test('keeps distant gzip matches across history window boundaries', async () => {
  for (const size of [512, 1024, 4096, 8192, 16384]) {
    const data = randomBytes(size)
    data.copy(data, size * 3 / 4, 0, size / 4)
    const body = await gzip({}, data)
    assert.ok(body.length < size)
    assert.deepEqual(await gunzip({}, body), data)
  }
})

test('filters uncached metadata on every read regardless of the actual registry encoding', async () => {
  const seen = []
  const server = http.createServer((req, res) => {
    seen.push(req.headers['accept-encoding'])
    const entries = ['1.0.0', '2.0.0'].map(version => [version, {name: 'd', version, dist: {tarball: registry + '/d.tgz'}}])
    const json = JSON.stringify({name: 'd', versions: Object.fromEntries(entries), time: {}, 'dist-tags': {latest: '1.0.0'}})
    if (seen.length === 1) res.end(json)
    else res.writeHead(200, {'content-encoding': 'gzip'}).end(gzipSync(json))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const registry = 'http://127.0.0.1:' + server.address().port
  const app = createApp({
    server: {transport, port: 0}, log: {level: 'error'}, cache: false, packumentEncoding: 'identity',
    firewall: {'/r': {registry, rules: [{name: 'other', policy: 'deny'}, {version: '2', policy: 'deny'}]}}
  })
  try {
    await app.start()
    const url = 'http://127.0.0.1:' + app.server.address().port + '/r/d'
    for (const gzip of [false, true]) {
      const {body} = await request({url, gzip})
      assert.deepEqual(Object.keys(JSON.parse(body).versions), ['1.0.0'])
    }
    assert.deepEqual(seen, ['identity', 'identity'])
    assert.equal(app.cache.size(), 0)
  } finally {
    await app.stop()
    server.close()
  }
})

test('bounds packuments before cache admission and releases the registry socket', async () => {
  const pkg = Buffer.from(JSON.stringify({
    name: 'd', time: {}, 'dist-tags': {latest: '1.0.0'},
    versions: {'1.0.0': {name: 'd', version: '1.0.0', dist: {tarball: 'https://example.org/d.tgz'}}},
    description: 'é'.repeat(32768)
  }))
  const gzip = gzipSync(pkg)
  let body, chunked
  const server = http.createServer((req, res) => {
    if (req.url === '/-/large') return res.end(pkg)
    if (body !== pkg) res.setHeader('content-encoding', 'gzip')
    if (chunked) res.write(body)
    else res.setHeader('content-length', body.length)
    res.end(chunked ? undefined : body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const registry = 'http://127.0.0.1:' + server.address().port
  const run = async (packumentMaxBytes, packumentMaxDecodedBytes, zlib = 'node:zlib') => {
    const app = createApp({
      server: {transport, port: 0}, cache: {ttl: 1}, warmup: false, agent: {maxSockets: 1},
      performance: {packumentMaxBytes, packumentMaxDecodedBytes, inflateConcurrency: 1},
      zlib, firewall: {'/r': {registry}}
    }, {logger: {debug() {}, info() {}, error() {}}})
    try {
      await app.start()
      const url = 'http://127.0.0.1:' + app.server.address().port + '/r/'
      body = packumentMaxBytes ? Buffer.concat([gzip, Buffer.alloc(1)]) : gzip
      for (chunked of [false, true]) {
        await assert.rejects(request({url: url + 'd'}), {statusCode: 502})
        assert.equal(app.cache.size(), 0)
      }
      body = pkg
      await assert.rejects(request({url: url + '_check/d/1.0.0'}), {statusCode: 502})
      assert.equal(app.cache.size(), 0)
      assert.deepEqual((await request({url: url + '-/large'})).buffer, pkg)
      const broken = JSON.parse(pkg)
      delete broken.versions['1.0.0'].dist
      delete broken.description
      body = gzipSync(JSON.stringify(broken))
      await assert.rejects(request({url: url + 'd'}), {statusCode: 502})
      assert.equal(app.cache.size(), 0)
      body = packumentMaxBytes ? gzip : gzipSync(pkg.toString().replace('é', 'x'))
      assert.equal((await request({url: url + 'd'})).statusCode, 200)
      assert.equal(app.cache.size(), 1)
    } finally {
      await app.stop()
    }
  }
  try {
    await run(gzip.length, pkg.length)
    await run(0, pkg.length - 1)
    if (!process.versions.bun && !process.versions.deno) await run(0, pkg.length - 1, 'fflate')
  } finally {
    server.close()
  }
})

test('applies current packument limits to entries from a cache provider', async () => {
  const json = Buffer.from(JSON.stringify({name: 'd', versions: {}, time: {}, 'dist-tags': {}, padding: randomBytes(16384).toString('hex')}))
  const gzip = gzipSync(json)
  const joined = Buffer.concat([gzip, gzipSync(' ')])
  let entry
  const cache = {has: () => true, get: () => entry}
  const app = createApp({
    server: {transport, port: 0}, log: {level: 'error'}, cache, warmup: false,
    performance: {packumentMaxBytes: joined.length, packumentMaxDecodedBytes: json.length - 1},
    firewall: {'/r': {registry: 'http://127.0.0.1'}}
  })
  try {
    await app.start()
    const url = 'http://127.0.0.1:' + app.server.address().port + '/r/_check/d/1.0.0'
    entry = {buffer: json, headers: {}}
    await assert.rejects(request({url}), {statusCode: 502})
    entry = {buffer: gzip, headers: {'content-encoding': 'gzip'}}
    await assert.rejects(request({url}), {statusCode: 502})
    entry.buffer = joined
    await assert.rejects(request({url}), {statusCode: 502})
  } finally {
    await app.stop()
  }
})

test('bounds the gunzip estimate independently of the reported size', () => {
  const input = Buffer.alloc(1024)
  const estimate = (size, options, limit) => {
    input.writeUInt32LE(size, input.length - 4)
    return inflateOptions(input, options, limit).chunkSize
  }
  assert.equal(estimate(48000), 48001)
  assert.equal(estimate(0xffffffff), 64 * input.length)
  assert.equal(estimate(48000, {inflateRatio: 64, inflateMaxChunkBytes: 32768}), 32768)
  assert.equal(estimate(48000, undefined, 24000), 24000)
  assert.equal(estimate(0), undefined)
  assert.equal(estimate(1023), undefined)
  assert.equal(estimate(1024), 4096)
  assert.equal(estimate(4095), 4096)
  assert.equal(estimate(4096), 4097)
  assert.equal(estimate(8192), 8193)
  assert.equal(estimate(8192, undefined, 8192), undefined)
  assert.equal(estimate(16383), 16384)
  assert.equal(estimate(1024, undefined, 2048), undefined)
  assert.equal(estimate(1024, {inflateRatio: 64, inflateMaxChunkBytes: 0}), undefined)
})

test('keeps gunzip output intact across chunk sizes and rejects truncation', async () => {
  const body = randomBytes(96 * 1024)
  const input = gzipSync(body)
  for (const inflateMaxChunkBytes of [0, 32768, 262144]) {
    const ctx = {config: {performance: {inflateMaxChunkBytes, inflateRatio: 2}}}
    const output = await gunzip(ctx, input)
    assert.deepEqual(output, body)
    assert.ok(output.buffer.byteLength < 2 * body.length)
    await assert.rejects(gunzip(ctx, input.subarray(0, -4)))
  }
  const joined = Buffer.concat([input, gzipSync('!')])
  assert.deepEqual(await gunzip({}, joined), Buffer.concat([body, Buffer.from('!')]))
  const first = Buffer.alloc(65536), last = Buffer.alloc(2048)
  const members = Buffer.concat([gzipSync(first), gzipSync(last)])
  assert.equal(inflateOptions(members).chunkSize, 4096)
  assert.deepEqual(await gunzip({}, members), Buffer.concat([first, last]))
  await assert.rejects(gunzip({}, members, first.length))
  const invalid = Buffer.from(input)
  invalid.writeUInt32LE(0xffffffff, invalid.length - 4)
  await assert.rejects(gunzip({}, invalid))
})

for (const path of ['stream', 'known']) test('streams before upstream finishes /' + path, async ({url, finish}) => {
  const [res] = await once(http.get(url + path), 'response')
  const chunks = []
  res.on('data', data => {
    chunks.push(data)
    if (chunks.length === 1) finish()
  })
  await once(res, 'end')
  const part = path === 'known' ? chunk.subarray(0, 512) : chunk
  assert.deepEqual(Buffer.concat(chunks), Buffer.concat([part, part]))
})

test('scopes forwarded headers to the profile, cache variant and redirect origin', async () => {
  const calls = []
  const other = http.createServer((req, res) => res.end(JSON.stringify(req.headers)))
  other.listen(0, '127.0.0.1')
  await once(other, 'listening')
  const upstream = http.createServer(({headers, url}, res) => {
    calls.push(headers)
    if (url === '/-/away') return res.writeHead(302, {location: 'http://127.0.0.1:' + other.address().port}).end()
    if (url === '/-/local') return res.writeHead(302, {location: '/-/echo'}).end()
    if (url === '/-/echo') return res.end(JSON.stringify(headers))
    const entry = {name: 'pkg', version: '1.0.0', dist: {tarball: 'url'}}
    res.end(JSON.stringify({name: 'pkg', description: headers['x-team'], versions: {'1.0.0': entry}, time: {}, 'dist-tags': {}}))
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const registry = 'http://127.0.0.1:' + upstream.address().port
  const forwardHeaders = ['Authorization', 'X-Team', 'X-Local']
  const app = createApp({
    server: {transport, port: 0}, log: {level: 'error'}, cache: {ttl: 1}, warmup: false,
    firewall: {
      '/default': {registry}, '/none': {registry, forwardHeaders: []},
      '/list': {registry, forwardHeaders}, '/all': {registry, forwardHeaders: '*'},
      '/fixed': {registry, forwardHeaders, token: 'fixed'}
    }
  })
  try {
    await app.start()
    const base = 'http://127.0.0.1:' + app.server.address().port
    const get = async (path, team = 'one', body) => {
      const headers = {'X-Team': team, 'X-Local': 'local', cookie: 'secret', connection: 'keep-alive, X-Local'}
      const res = await request({url: base + path, headers, authorization: 'Bearer test', method: body ? 'POST' : 'GET', body})
      return JSON.parse(res.body)
    }
    const replies = await Promise.all(['one', 'two', 'one'].map(team => get('/list/pkg', team)))
    assert.deepEqual(replies.map(r => r.description), ['one', 'two', 'one'])
    assert.equal((await get('/list/pkg')).description, 'one')
    assert.equal(calls.length, 2)
    for (const h of calls) {
      assert.equal(h.authorization, 'Bearer test')
      assert.equal(h.cookie, undefined)
      assert.equal(h['x-local'], undefined)
    }
    for (const key of app.cache.store.keys()) assert.doesNotMatch(key, /Bearer|one|two/)
    await get('/list/_check/pkg/1.0.0', 'three')
    assert.equal(calls[calls.length - 1]['x-team'], 'three')
    await get('/list/_check/bulk', 'four', '["pkg@1.0.0"]')
    assert.equal(calls[calls.length - 1]['x-team'], 'four')
    await get('/none/pkg')
    assert.equal(calls[calls.length - 1].authorization, undefined)
    await get('/fixed/pkg')
    assert.equal(calls[calls.length - 1].authorization, 'Bearer fixed')
    const local = await get('/list/-/local')
    assert.equal(local.authorization, 'Bearer test')
    assert.equal(local.host, new URL(registry).host)
    assert.equal(local.cookie, undefined)
    assert.equal((await get('/default/-/echo')).authorization, undefined)
    const all = await get('/all/-/echo')
    assert.equal(all.cookie, 'secret')
    assert.equal(all['x-local'], undefined)
    assert.equal(all['accept-encoding'], 'identity')
    const away = await get('/all/-/away')
    for (const key of ['authorization', 'cookie', 'x-team']) assert.equal(away[key], undefined)
  } finally {
    await app.stop()
    upstream.close()
    other.close()
  }
})

test('streams private tarballs with metadata credentials only after a policy decision', async () => {
  const calls = []
  let pending
  const upstream = http.createServer((req, res) => {
    const auth = req.headers.authorization
    if (!auth) return res.writeHead(401).end()
    if (req.url === '/pkg') {
      const versions = {}
      for (const version of ['1.0.0', '2.0.0']) {
        versions[version] = {name: 'pkg', version, dist: {tarball: registry + '/pkg/-/pkg-' + version + '.tgz'}}
      }
      return res.end(JSON.stringify({name: 'pkg', versions, time: {}, 'dist-tags': {}}))
    }
    calls.push([req.method, auth, req.headers['x-client-id']])
    if (auth === 'Bearer service') {
      pending = res
      res.writeHead(200, {'content-length': 6})
      return res.write('abc')
    }
    res.end(chunk)
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const registry = 'http://127.0.0.1:' + upstream.address().port
  const profile = {registry, proxyTarballs: true, rules: [{deny: {version: '2'}}]}
  const app = createApp({
    server: {transport, port: 0}, log: {level: 'error'}, warmup: false,
    firewall: {'/r': profile, '/fixed': {...profile, token: 'service', forwardHeaders: ['X-Client-ID']}}
  })
  try {
    await app.start()
    const base = 'http://127.0.0.1:' + app.server.address().port
    app.config.server.entrypoint = base
    const get = (url, method = 'GET') => request({url, method, authorization: 'Bearer client', headers: {'x-client-id': 'ci'}})
    const pkg = JSON.parse((await get(base + '/r/pkg')).body)
    const url = pkg.versions['1.0.0'].dist.tarball
    assert.equal(url, base + '/r/pkg/-/pkg-1.0.0.tgz')
    await assert.rejects(get(url.replace('1.0.0', '2.0.0')), {statusCode: 403})
    assert.deepEqual(calls, [])
    assert.deepEqual((await get(url)).buffer, chunk)
    assert.equal((await get(url, 'HEAD')).body, '')
    // Even a six-byte archive must start reaching the client before the upstream finishes.
    const client = http.get(url.replace('/r/', '/fixed/'), {headers: {'x-client-id': 'ci', authorization: 'Bearer ignored'}})
    client.setTimeout(1500, () => client.destroy(Error('First bytes were buffered')))
    const [response] = await once(client, 'response')
    let body = ''
    for await (const part of response) {
      body += part
      if (body === 'abc') pending.end('def')
    }
    assert.equal(body, 'abcdef')
    assert.deepEqual(calls, [
      ['GET', 'Bearer client', undefined], ['HEAD', 'Bearer client', undefined], ['GET', 'Bearer service', 'ci']
    ])
  } finally {
    await app.stop()
    upstream.close()
  }
})

test('negotiates the HTTP encoding separately from the tarball format', async () => {
  const tgz = gzipSync(chunk)
  const seen = []
  let encoding
  const upstream = http.createServer((req, res) => {
    if (req.url === '/pkg') {
      const entry = {name: 'pkg', version: '1.0.0', dist: {tarball: 'pkg.tgz'}}
      return res.end(JSON.stringify({name: 'pkg', versions: {'1.0.0': entry}, time: {}, 'dist-tags': {}}))
    }
    seen.push(req.headers['accept-encoding'])
    if (encoding) res.setHeader('content-encoding', encoding)
    res.end(encoding === 'gzip' ? gzipSync(tgz) : tgz)
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const registry = 'http://127.0.0.1:' + upstream.address().port
  const app = createApp({
    server: {transport, port: 0}, log: {level: 'error'}, warmup: false,
    firewall: {'/r': {registry, proxyTarballs: true, forwardHeaders: '*'}}
  })
  try {
    await app.start()
    const base = 'http://127.0.0.1:' + app.server.address().port + '/r'
    const get = async (value, path = '/pkg/-/pkg-1.0.0.tgz') => {
      const headers = {'accept-encoding': value}
      const [res] = await once(http.get(base + path, {headers}), 'response')
      const parts = []
      for await (const part of res) parts.push(part)
      return {code: res.statusCode, encoding: res.headers['content-encoding'], body: Buffer.concat(parts)}
    }
    assert.equal((await get('*;q=0')).code, 406)
    assert.deepEqual(seen, [])
    const plain = await get('br, gzip, identity;q=1, *;q=0')
    assert.equal(plain.encoding, undefined)
    assert.deepEqual(plain.body, tgz)
    assert.equal(seen.pop(), 'identity')
    const onlyGzip = 'gzip, identity;q=0'
    assert.equal((await get(onlyGzip)).code, 502)
    encoding = 'gzip'
    const zipped = await get(onlyGzip)
    assert.equal(seen.pop(), onlyGzip)
    assert.equal(zipped.encoding, 'gzip')
    assert.deepEqual(zipped.body, gzipSync(tgz))
    for (const value of ['identity', 'gzip;q=0, *;q=1, identity;q=0']) {
      const rejected = await get(value)
      assert.equal(rejected.code, 502)
      assert.equal(rejected.encoding, undefined)
      assert.equal(rejected.body.toString(), 'Bad Gateway')
    }
    assert.equal((await get('identity', '/-/other')).code, 502)
    assert.equal((await get('br, identity;q=0', '/pkg')).code, 406)
    assert.equal((await get('gzip;q=0.1, identity;q=1', '/pkg')).encoding, undefined)
    assert.equal((await get('gzip, *;q=0', '/pkg')).encoding, 'gzip')
  } finally {
    await app.stop()
    upstream.close()
  }
})

test('bounds archive streams, rejects incomplete replies and releases a single socket', async () => {
  const pkg = JSON.stringify({name: 'pkg', time: {}, 'dist-tags': {}, versions: {
    '1.0.0': {name: 'pkg', version: '1.0.0', dist: {tarball: 'url'}}
  }})
  let reply, calls = 0, closed = 0
  const server = http.createServer((req, res) => {
    if (req.url === '/pkg') return res.end(pkg)
    if (req.url === '/-/ok') return res.end('ok')
    calls++
    let done = false
    const release = () => {
      if (!done) closed++
      done = true
    }
    req.once('aborted', release)
    res.once('close', release)
    reply(res)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const registry = 'http://127.0.0.1:' + server.address().port
  const app = createApp({
    server: {transport, port: 0, requestTimeout: 750, upstreamIdleTimeout: 100, metricsInterval: 10},
    cache: {ttl: 1}, warmup: false, agent: {keepAlive: true, maxSockets: 1},
    performance: {proxyMaxBytes: 6}, firewall: {'/r': {registry, proxyTarballs: true}}
  }, {logger: {debug() {}, info() {}, error() {}}})
  try {
    await app.start()
    const base = 'http://127.0.0.1:' + app.server.address().port
    const url = base + '/r/pkg/-/pkg-1.0.0.tgz'
    const get = (url, method) => request({url, method, timeout: 2000})
    const released = async n => {
      assert.equal((await get(base + '/r/-/ok')).body, 'ok')
      for (let i = 0; closed < n && i < 50; i++) await sleep(5)
      assert.equal(calls, n)
      assert.equal(closed, n)
    }
    const reject = async (send, code = 502, path = url) => {
      reply = send
      const n = calls + 1
      await assert.rejects(get(path), {statusCode: code})
      await released(n)
    }
    await reject(res => res.writeHead(200, {'content-length': 7}).flushHeaders())
    await reject(res => res.write('1234567'))
    await reject(res => res.end())
    await reject(res => res.writeHead(206).end('abc'))
    const extra = res => res.writeHead(200, {'content-length': 2}).end('abc')
    if (bunFetch) {
      // Bun's HTTP parser exposes exactly the declared bytes.
      reply = extra
      const n = calls + 1
      assert.equal((await get(url)).body, 'ab')
      await released(n)
    } else await reject(extra)
    await reject(res => {
      const {socket} = res
      res.writeHead(200, {'content-length': 6, connection: 'close'}).end('abc')
      setImmediate(() => socket.destroy())
    }, 502, base + '/r/-/short')
    await reject(res => res.writeHead(200, {'content-length': 6}).flushHeaders(), 504)
    await reject(() => {}, 504)
    // Once bytes have reached the client, the only honest failure is a broken stream.
    for (const finish of [res => res.write('4567'), res => res.destroy(), () => {}]) {
      let pending
      reply = res => { pending = res; res.write('123') }
      const n = calls + 1
      const [response] = await once(http.get(url), 'response')
      const [first] = await once(response, 'data')
      assert.equal(first.toString(), '123')
      const done = new Promise(resolve => response.once('aborted', resolve))
      response.on('error', () => {})
      finish(pending)
      await done
      assert.equal(response.complete, false)
      await released(n)
    }
    reply = res => res.writeHead(200, {'content-length': 6}).end('123456')
    assert.equal((await get(url, 'HEAD')).headers['content-length'], '6')
    assert.equal((await get(url)).body, '123456')
    // The full transfer exceeds the idle timeout, but every chunk makes progress.
    reply = async res => {
      for (const part of ['1', '2', '3']) {
        res.write(part)
        await sleep(45)
      }
      res.end('456')
    }
    assert.equal((await get(url)).body, '123456')
    await sleep(30)
    const {upstream, pools} = JSON.parse((await get(base + '/metrics/snapshot')).body)
    assert.equal(upstream.oversized, 3)
    assert.equal(upstream.idle, 3)
    assert.ok(upstream.invalid >= (bunFetch ? 4 : 5))
    assert.equal(pools.http.active + pools.http.queued, 0)
  } finally {
    await app.stop()
    server.close()
  }
})

test('rejects malformed registry data before caching it and bounds audit responses', async () => {
  const pkg = JSON.stringify({name: 'pkg', time: {}, 'dist-tags': {}, versions: {
    '1.0.0': {name: 'pkg', version: '1.0.0', dist: {tarball: 'url'}}
  }})
  let metadata, audit, encoding, reads = 0
  const server = http.createServer((req, res) => {
    req.resume()
    if (req.method === 'POST') {
      if (!audit) return res.writeHead(500).end()
      return res.writeHead(200, {'content-encoding': 'gzip'}).end(audit)
    }
    reads++
    if (encoding) res.setHeader('content-encoding', encoding)
    res.end(metadata)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const registry = 'http://127.0.0.1:' + server.address().port
  const app = createApp({
    server: {transport, port: 0}, cache: {ttl: 1}, warmup: false, agent: {maxSockets: 1},
    performance: {auditMaxBytes: 64},
    firewall: {'/r': {registry, rules: [{plugin: [['npm-registry-firewall/audit', {critical: 'deny'}]]}]}}
  }, {logger: {debug() {}, info() {}, error() {}}})
  try {
    await app.start()
    const url = 'http://127.0.0.1:' + app.server.address().port + '/r/pkg'
    const invalid = ['{', pkg.replace('"pkg"', '"other"'), pkg.replace('"versions":', '"versions":[],"other":'),
      pkg.replace('"version":"1.0.0"', '"version":"2.0.0"'), Buffer.concat([Buffer.from(pkg.slice(0, -1) + ',"x":"'), Buffer.from([255]), Buffer.from('"}')])]
    for (metadata of invalid) {
      await assert.rejects(request({url}), {statusCode: 502})
      assert.equal(app.cache.size(), 0)
    }
    metadata = gzipSync(pkg).subarray(0, -5)
    for (encoding of ['gzip', 'br']) {
      await assert.rejects(request({url}), {statusCode: 502})
      assert.equal(app.cache.size(), 0)
    }
    encoding = undefined
    metadata = pkg
    await assert.rejects(request({url}), {statusCode: 500})
    for (audit of [Buffer.alloc(65), gzipSync(' '.repeat(64) + '{}'), Buffer.from('bad gzip')]) {
      await assert.rejects(request({url}), {statusCode: 502})
      assert.equal(app.cache.size(), 1)
    }
    audit = gzipSync('{}')
    assert.equal(JSON.parse((await request({url})).body).name, 'pkg')
    assert.equal(reads, invalid.length + 3)
  } finally {
    await app.stop()
    server.close()
  }
})

test('drops a stalled upload and rejects invalid UTF-8 before registry access', async () => {
  let reads = 0
  const server = http.createServer((req, res) => { reads++; res.end('ok') }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const registry = 'http://127.0.0.1:' + server.address().port
  const app = createApp({server: {transport, port: 0, requestTimeout: 150}, log: {level: 'error'}, firewall: {'/r': {registry}}})
  try {
    await app.start()
    const url = 'http://127.0.0.1:' + app.server.address().port + '/r/_check/bulk'
    // Keep both uploads open regardless of the runtime's HTTP client buffering.
    const bodyStart = '["pkg@1"]'
    for (const [header, data] of [
      ['Content-Length: 20', bodyStart],
      ['Transfer-Encoding: chunked', bodyStart.length.toString(16) + '\r\n' + bodyStart + '\r\n']
    ]) {
      const socket = connect(app.server.address().port, '127.0.0.1')
      try {
        socket.write(`POST /r/_check/bulk HTTP/1.1\r\nHost: localhost\r\n${header}\r\n\r\n${data}`)
        const [response] = await once(socket, 'data')
        assert.match(response.toString(), /^HTTP\/1\.1 408 /)
      } finally {
        socket.destroy()
      }
    }
    const body = Buffer.concat([Buffer.from('["pkg@'), Buffer.from([255]), Buffer.from('"]')])
    await assert.rejects(request({url, method: 'POST', body}), {statusCode: 400})
    assert.equal((await request({url, method: 'POST', body: '[]'})).statusCode, 200)
    assert.equal(reads, 0)
  } finally {
    await app.stop()
    server.close()
  }
})
