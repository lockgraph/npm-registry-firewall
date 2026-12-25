import http from 'node:http'
import {assert, testFactory, transport} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {als, createApp, createLogger, createRouter, ctx, getCache, getConfig, getCtx, runInCtx} from '../../main/js/index.js'
import {createApp as createCore, createLogger as coreLogger} from '../../main/js/core.js'
import {makeDeferred} from '../../main/js/util.js'

const test = testFactory('context', import.meta, createRegistry)

// Use a plain HTTP client so the public request() adapter cannot touch ALS in this test.
const get = (app, path, ip = '127.0.0.1') => new Promise((resolve, reject) => {
  const headers = {'x-forwarded-for': ip, 'accept-encoding': 'gzip'}
  http.get({host: '127.0.0.1', port: app.server.address().port, path, headers}, res => {
    res.resume()
    res.on('end', () => resolve(res.statusCode))
    res.on('error', reject)
  }).on('error', reject)
})

test('keeps built-in requests and scheduled work off ALS and separates log scopes', async ({registry}) => {
  const records = []
  const refreshed = makeDeferred()
  const prefetched = makeDeferred()
  const {info, debug} = console
  const {getStore, run} = als
  let reads = 0, runs = 0
  let app
  try {
    console.info = console.debug = line => {
      const row = JSON.parse(line)
      records.push(row)
      if (row.message === 'refresh finished') refreshed.resolve()
      if (row.scope === 'prefetch' && row.message.includes('unzip packument d ')) prefetched.resolve()
    }
    als.getStore = function () { reads++; return getStore.call(this) }
    als.run = function (...args) { runs++; return run.apply(this, args) }
    app = createApp({
      server: {transport, port: 0}, log: {level: 'debug'}, cache: {ttl: 1},
      warmup: {packages: ['plain'], blocking: true, popular: 2},
      prefetch: {depth: 1}, refresh: {interval: 50, packages: ['plain']},
      firewall: {'/r': {registry, rules: [{plugin: 'npm-registry-firewall/audit'}]}}
    })
    await app.start()
    assert.equal(await get(app, '/r/ranges', '10.0.0.1'), 200)
    await prefetched.promise
    assert.equal(await get(app, '/r/_check/eventsource/1.1.1'), 200)
    assert.equal(await get(app, '/r/d/-/d-0.1.0.tgz'), 302)
    assert.equal(await get(app, '/metrics'), 200)
    assert.equal(await get(app, '/other'), 404)
    await refreshed.promise
  } finally {
    await app?.stop()
    console.info = info
    console.debug = debug
    als.run = run
    als.getStore = getStore
  }
  assert.equal(reads, 0)
  assert.equal(runs, 0)
  assert.equal(new Set(records.map(row => row.appId)).size, 1)
  const service = records.filter(row => row.scope === 'app')
  assert.ok(service.length >= 2 && service.every(row => row.appId && !row.traceId && !row.clientIp))
  const request = records.find(row => row.message === 'GET /r/ranges')
  assert.equal(request.scope, 'request')
  assert.equal(request.clientIp, '10.0.0.1')
  assert.ok(request.traceId)
  for (const row of records.filter(row => row.scope === 'prefetch')) assert.equal(row.traceId, request.traceId)
  const jobs = records.filter(row => ['warmup', 'refresh'].includes(row.scope))
  assert.ok(jobs.every(row => row.traceId && !row.clientIp && row.traceId !== request.traceId))
  assert.notEqual(jobs.find(row => row.scope === 'warmup').traceId, jobs.find(row => row.scope === 'refresh').traceId)
})

test('concurrent plugins retain their request context across awaits and immutable log records', async ({registry}) => {
  const records = []
  const enter = makeDeferred(), release = makeDeferred()
  const plugin = async ({boundContext}) => {
    if (boundContext.name === 'd') {
      enter.resolve()
      await release.promise
    }
    const {traceId, clientIp} = getCtx().logExtra
    records.push({traceId, clientIp, boundContext, cache: getCache(), config: getConfig()})
    boundContext.logger.info('plugin', boundContext.name)
  }
  const lines = []
  const logger = createLogger({formatter: row => {
    if (row.msgChunks[0] === 'plugin') lines.push(row)
    return row.msgChunks.join(' ')
  }})
  const app = createApp({
    server: {transport, port: 0}, cache: {ttl: 1}, warmup: false,
    firewall: {'/r': {registry, rules: [{plugin}]}}
  }, {logger})
  try {
    await app.start()
    const first = get(app, '/r/d', '10.0.0.1')
    await enter.promise
    assert.equal(await get(app, '/r/plain', '10.0.0.2'), 200)
    release.resolve()
    assert.equal(await first, 200)
    assert.deepEqual(records.map(row => row.clientIp), ['10.0.0.2', '10.0.0.1'])
    assert.notEqual(records[0].traceId, records[1].traceId)
    for (const [i, row] of records.entries()) {
      assert.equal(row.cache, app.cache)
      assert.equal(row.config, app.config)
      assert.equal(row.traceId, row.boundContext.traceId)
      assert.equal(row.clientIp, row.boundContext.clientIp)
      assert.equal(lines[i].extra.traceId, row.traceId)
      assert.equal(lines[i].extra.clientIp, row.clientIp)
    }
  } finally {
    release.resolve()
    await app.stop()
  }
})

test('preserves public middleware and ambient context across asynchronous errors', async () => {
  const router = createRouter([
    ctx({id: 'outer'}),
    async (req, res, next) => { await Promise.resolve(); throw Error('failed') },
    (err, req, res, next) => { res.id = getCtx().id; res.message = err.message }
  ])
  const res = {}
  await router({method: 'GET', url: '/'}, res)
  assert.deepEqual(res, {id: 'outer', message: 'failed'})
  assert.equal(getCtx().id, undefined)
})

test('attributes shared audit work to all contributing traces within one app', async ({registry}) => {
  const {createAuditQueue, warmAudit} = await import('../../main/js/firewall/plugins/audit.js')
  const {createCacheScope} = await import('../../main/js/cache.js')
  const batches = []
  const logger = coreLogger({formatter: ({extra}) => {
    batches.push(extra)
    return 'audit batch'
  }})
  const first = {logger, auditQueue: createAuditQueue(), cacheScope: createCacheScope({ttl: 10000})}
  const second = {logger, auditQueue: createAuditQueue(), cacheScope: createCacheScope({ttl: 10000})}
  const audit = (app, appId, traceId, name) => warmAudit({
    ...app, logExtra: {appId, scope: 'request', traceId, clientIp: traceId}
  }, {name, registry})
  try {
    await Promise.all([
      audit(first, 'a', 'one', 'd'),
      audit(first, 'a', 'two', 'eventsource'),
      audit(second, 'b', 'three', 'plain')
    ])
    assert.equal(batches.length, 2)
    const combined = batches.find(row => row.appId === 'a')
    assert.equal(combined.scope, 'audit')
    assert.deepEqual(combined.traceIds, ['one', 'two'])
    assert.ok(combined.traceId && !combined.clientIp)
    assert.equal(batches.find(row => row.appId === 'b').traceId, 'three')
  } finally {
    first.cacheScope.stop()
    second.cacheScope.stop()
  }
})

test('opens one compatibility scope for all versions checked by a custom filter', async ({registry}) => {
  const identities = []
  const filter = async ({boundContext, logger}) => {
    await Promise.resolve()
    assert.equal(typeof logger.info, 'function')
    assert.equal(logger, boundContext.logger)
    identities.push([boundContext.traceId, getCtx().logExtra.traceId])
    return false
  }
  const app = createApp({
    server: {transport, port: 0}, log: {level: 'error'}, warmup: false,
    firewall: {'/r': {registry, rules: [{policy: 'deny', filter}]}}
  })
  const {run} = als
  let calls = 0
  try {
    await app.start()
    als.run = function (...args) { calls++; return run.apply(this, args) }
    assert.equal(await get(app, '/r/eventsource'), 200)
    assert.equal(calls, 1)
    assert.equal(identities.length, 2)
    const [[id]] = identities
    assert.ok(id)
    assert.deepEqual(identities, [[id, id], [id, id]])
  } finally {
    als.run = run
    await app.stop()
  }
})

test('binds plugin loggers to the request and its background dependency reads', async ({registry}) => {
  const records = []
  const done = makeDeferred()
  const logger = coreLogger({formatter: ({extra, msgChunks: [event, name]}) => {
    if (event === 'check' || event === 'warm') records.push([event, name, extra.scope, extra.traceId])
    if (event === 'check' && name === 'd') done.resolve()
    return event
  }})
  const plugin = ({boundContext}) => { boundContext.logger.info('check', boundContext.name) }
  plugin.warmup = ({logger, name}) => logger.info('warm', name)
  const app = createCore({
    server: {transport, port: 0}, cache: {ttl: 1}, prefetch: {depth: 1},
    firewall: {'/r': {registry, rules: [{plugin}]}}
  }, {logger})
  try {
    await app.start()
    assert.equal(await get(app, '/r/ranges'), 200)
    await done.promise
    const id = records[0][3]
    assert.ok(id)
    assert.deepEqual(records, [
      ['warm', 'ranges', 'request', id], ['check', 'ranges', 'request', id],
      ['warm', 'd', 'prefetch', id], ['check', 'd', 'prefetch', id]
    ])
  } finally { await app.stop() }
})

test('core plugins, filters and providers keep explicit traces without ALS', async ({registry}) => {
  const traces = []
  const records = []
  const started = makeDeferred(), release = makeDeferred()
  const plugin = async ({boundContext}) => {
    const {name, logger, traceId, clientIp} = boundContext
    if (name === 'd') {
      started.resolve()
      await release.promise
    }
    traces.push({name, traceId, clientIp})
    logger.info('check', name)
  }
  plugin.warmup = async ({logger, name}) => {
    await Promise.resolve()
    logger.info('warm', name)
  }
  const filter = ({logger, name}) => { logger.info('filter', name); return false }
  const logger = coreLogger({formatter: row => {
    if (['check', 'filter', 'warm'].includes(row.msgChunks[0])) records.push(row)
    return row.msgChunks.join(' ')
  }})
  const cache = {has: () => false, get() {}, add() {}}
  const popularity = {record() {}, top: () => []}
  const app = createCore({
    server: {transport, port: 0}, prefetch: {depth: 1}, warmup: {packages: ['plain'], blocking: true, popular: 1},
    firewall: {'/r': {registry, rules: [{plugin}, {filter, policy: 'deny'}]}}
  }, {logger, cache, popularity})
  const {run, getStore} = als
  let calls = 0
  try {
    als.run = function (...args) { calls++; return run.apply(this, args) }
    als.getStore = function () { calls++; return getStore.call(this) }
    await app.start()
    const first = get(app, '/r/d', '10.0.0.1')
    await started.promise
    assert.equal(await get(app, '/r/plain', '10.0.0.2'), 200)
    release.resolve()
    assert.equal(await first, 200)
  } finally {
    release.resolve()
    await app.stop()
    als.getStore = getStore
    als.run = run
  }
  assert.equal(calls, 0)
  assert.deepEqual(traces.map(row => row.clientIp), ['10.0.0.2', '10.0.0.1'])
  assert.notEqual(traces[0].traceId, traces[1].traceId)
  assert.equal(records[0].extra.scope, 'warmup')
  assert.equal(records[0].extra.clientIp, undefined)
  for (const {name, traceId, clientIp} of traces) {
    const rows = records.filter(row => row.extra.traceId === traceId)
    assert.deepEqual(rows.map(row => row.msgChunks[0]), ['warm', 'check', 'filter'])
    assert.ok(rows.every(row => row.msgChunks[1] === name && row.extra.clientIp === clientIp))
  }
})

test('standalone audit inherits a legacy cache and resolves to the built-in plugin in pipelines', async () => {
  const {default: audit} = await import('npm-registry-firewall/audit')
  const {getPipeline} = await import('../../main/js/firewall/engine/plugins.js')
  const {createCacheScope} = await import('../../main/js/cache.js')
  const cacheScope = createCacheScope({has: () => true, get: () => [{severity: 'critical', vulnerable_versions: '*'}]})
  const args = {entry: {name: 'pkg', version: '1.0.0'}, options: {critical: 'deny'}, boundContext: {registry: 'local'}}
  assert.equal(await runInCtx({cacheScope}, () => audit(args)), 'deny')
  await assert.rejects(getPipeline([{plugin: [audit, {exclude: ['bad']}]}]), /audit.exclude/)
})
