import http from 'node:http'
import {connect} from 'node:net'
import {Buffer} from 'node:buffer'
import {once} from 'node:events'
import {assert, testFactory, transport, objectContaining, sleep, smokeOnly} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {advisory, createApp, createServer, request, runInCtx} from '../../main/js/index.js'
import {createCacheScope} from '../../main/js/cache.js'
import {getPipeline} from '../../main/js/firewall/engine/common.js'
import {makeDeferred} from '../../main/js/util.js'

const test = testFactory('app', import.meta, async () => {
  const {registry, close} = await createRegistry()
  const warmups = []
  const release = makeDeferred()
  const done = makeDeferred()
  let processed = 0
  const observe = async ({entry}) => {
    if (entry.name.startsWith('root') && entry.name.includes('-')) {
      await release.promise
      if (++processed === 6) done.resolve()
    }
    return false
  }
  observe.warmup = ({name}) => warmups.push(name)
  const app = createApp({
    server: {transport, host: '127.0.0.1', port: 0},
    log: {level: 'error'},
    zlib: smokeOnly || process.versions.bun ? 'node:zlib' : 'fflate',
    cache: {ttl: 1, limit: 4096},
    warmup: 1,
    performance: {prefetchConcurrency: 2, prefetchQueueSize: 4},
    firewall: {
      '/blocked': {registry, rules: [{policy: 'deny', name: 'd'}]},
      '/releases': {registry, rules: [{policy: 'deny', name: 'releases@1.0.0-RC.1'}]},
      '/mirrors': {registry: [registry + '/missing', registry]},
      '/limited': {registry, rules: [{plugin: [[observe, {}]]}]},
      '/second': {registry, rules: [{plugin: [[observe, {}]]}]},
      '/registry': {
        registry,
        rules: [{plugin: [['npm-registry-firewall/audit', {critical: 'deny'}]]}]
      },
      '/npm-proxy': {registry},
      '*': {registry}
    }
  })
  await app.start()
  const base = `http://127.0.0.1:${app.server.address().port}`
  app.config.server.entrypoint = base
  return {
    base, registry,
    warmups,
    release,
    done,
    send: (path, opts) => request({url: base + path, ...opts}),
    async close() {
      await app.stop()
      await close()
    }
  }
})

test('applies the OSI preset to metadata, bulk checks and direct tarball requests', async ({registry}) => {
  const app = createApp({
    server: {transport, port: 0}, log: {level: 'error'}, cache: {ttl: 1, limit: 65536},
    firewall: {'/r': {registry, extends: './examples/osi-compliant-licenses.json', rules: [{policy: 'warn', name: 'licensed'}]}}
  })
  try {
    await app.start()
    const base = 'http://127.0.0.1:' + app.server.address().port + '/r/'
    const pkg = await request({url: base + 'licensed'})
    assert.deepEqual(Object.keys(JSON.parse(pkg.body).versions), ['1.0.0'])
    const body = '["licensed@1.0.0","licensed@2.0.0"]'
    const result = await request({url: base + '_check/bulk', method: 'POST', body})
    assert.deepEqual(JSON.parse(result.body), {'licensed@1.0.0': 'warn', 'licensed@2.0.0': 'deny'})
    await assert.rejects(request({url: base + 'licensed/-/licensed-2.0.0.tgz'}), {statusCode: 403})
  } finally { await app.stop() }
})

test('keeps opposite envelope rules distinct in range checks and cached decisions', async ({registry}) => {
  const route = deny => ({registry, rules: [{deny}, {allow: {}}]})
  const app = createApp({
    server: {transport, port: 0}, log: {level: 'error'}, cache: {ttl: 1, limit: 65536},
    firewall: {
      '/one': route({version: '1.x'}),
      '/two': route({'!version': '1.x'}),
      '/name': route({'!name': 'licensed@1.x'}),
      '/other': route({'!name': 'licensed'})
    }
  })
  try {
    await app.start()
    const base = 'http://127.0.0.1:' + app.server.address().port
    const body = '["licensed@1.0.0","licensed@2.0.0"]'
    for (const [path, first, second] of [['one', 'deny', 'allow'], ['two', 'allow', 'deny'],
      ['name', 'allow', 'deny'], ['other', 'allow', 'allow'], ['one', 'deny', 'allow']]) {
      const url = base + '/' + path + '/_check/bulk'
      const res = await request({url, method: 'POST', body})
      assert.deepEqual(JSON.parse(res.body), {'licensed@1.0.0': first, 'licensed@2.0.0': second}, path)
    }
  } finally { await app.stop() }
})

test('serves uncached packages without warming their dependencies', async ({send, warmups}) => {
  const res = await send('/limited/oversized')
  assert.equal(res.statusCode, 200)
  assert.deepEqual(warmups, ['oversized'])
})

test('shares the configured prefetch slots across routes and applies depth to every sibling', async ({send, warmups, release, done}) => {
  // An anonymous copy must not suppress a dependency fetch with credentials.
  await send('/npm-proxy/root1-a')
  const authorization = 'Bearer private-token'
  warmups.length = 0
  const children = () => warmups.filter(name => name.includes('-')).sort()
  try {
    await Promise.all([send('/limited/root1', {authorization}), send('/second/root2')])
    assert.equal(children().length, 2)
    assert.equal((await send('/registry/d')).statusCode, 200)
  } finally {
    release.resolve()
  }
  await done.promise
  assert.deepEqual(children(), ['root1-a', 'root1-b', 'root1-c', 'root2-a', 'root2-b', 'root2-c'])
  assert.ok(!warmups.includes('grandchild'))
  assert.equal(JSON.parse((await send('/npm-proxy/root1-a', {authorization})).body).description, 'Private')
  assert.equal(JSON.parse((await send('/npm-proxy/root1-a')).body).description, 'root1-a')
})

test.smoke('returns healthcheck', async ({send}) => {
  const res = await send('/healthcheck/')
  assert.equal(res.statusCode, 200)
  assert.equal(res.body, '{"status":"OK"}')
})

for (const [name, path, method, statusCode, run = test] of [
  ['returns metrics', '/metrics/', 'GET', 200],
  ['404 if not found', '/registry/not-found/path/on/remote', 'GET', 404],
  ['gets tarball if allowed', '/registry/@antongolub/git-root/-/git-root-1.5.6.tgz', 'GET', 302, test.smoke],
  ['reads scoped metadata with an encoded slash', '/registry/@antongolub%2fgit-root/', 'GET', 200],
  ['checks scoped tarballs with an encoded slash', '/registry/@antongolub%2Fgit-root/-/git-root-1.5.6.tgz', 'HEAD', 302],
  ['rejects writes to tarball routes', '/registry/d/-/d-0.1.0.tgz', 'PUT', 405],
  ['denies blocked tarball', '/registry/eventsource/-/eventsource-1.1.0.tgz', 'GET', 403, test.smoke],
  ['checks tarball HEAD against the same rules', '/registry/eventsource/-/eventsource-1.1.0.tgz', 'HEAD', 403],
  ['rejects a mismatched archive name locally', '/npm-proxy/d/-/other-0.1.0.tgz', 'HEAD', 404],
  ['hides fully denied metadata', '/blocked/d', 'GET', 404],
  ['denies tarball when all versions are denied', '/blocked/d/-/d-0.1.0.tgz', 'GET', 403],
  ['returns 404 for an unknown tarball version', '/npm-proxy/d/-/d-0.2.0.tgz', 'GET', 404],
  ['finds a tarball on the second registry', '/mirrors/d/-/d-0.1.0.tgz', 'GET', 302],
  ['checks uppercase prerelease tarballs', '/releases/releases/-/releases-1.0.0-RC.1.tgz', 'GET', 403],
  ['serves versions with build metadata', '/releases/releases/-/releases-1.0.0+build-name.tgz', 'GET', 302],
  ['keeps version-like suffixes in prereleases', '/releases/releases/-/releases-2.0.0-beta-1.0.0.tgz', 'GET', 302],
  ['reads packument via HEAD', '/registry/d', 'HEAD', 200],
  ['405 if not allowed', '/registry/d', 'PUT', 405],
  ['works as proxy', '/npm-proxy/d', 'GET', 200],
  ['uses default proxy if specified', '/unknown/d', 'GET', 200]
]) {
  run(name, async ({send}) => {
    const response = send(path, {method})
    if (statusCode >= 300) await assert.rejects(response, {statusCode})
    else assert.equal((await response).statusCode, statusCode)
  })
}

test('reads packument via GET', async ({send, base}) => {
  const res = await send('/registry/d')
  assert.equal(res.statusCode, 200)
  objectContaining(JSON.parse(res.body), {
    name: 'd',
    description: 'Property descriptor factory',
    versions: {
      '0.1.0': {
        name: 'd',
        version: '0.1.0',
        dist: {tarball: base + '/registry/d/-/d-0.1.0.tgz'}
      }
    }
  })
})

test('304 if etag matches if-none-match', async ({send}) => {
  const {headers: {etag}} = await send('/registry/d')
  await assert.rejects(send('/registry/d', {headers: {'if-none-match': etag}}), {statusCode: 304})
})

test.smoke('gzip preserves rewritten metadata with and without denied versions', async ({send, base}) => {
  for (const route of ['/npm-proxy', '/registry']) {
    const path = route + '/eventsource'
    const [plain, zipped] = await Promise.all([send(path), send(path, {gzip: true})])
    assert.equal(zipped.headers['content-encoding'], 'gzip')
    assert.equal(zipped.body, plain.body)
    assert.equal(zipped.headers.etag, plain.headers.etag)
    assert.equal(JSON.parse(zipped.body).versions['1.1.1'].dist.tarball, base + path + '/-/eventsource-1.1.1.tgz')
    assert.equal(Number(zipped.headers['content-length']), zipped._buffer.length)
    assert.match(zipped.headers.vary, /accept-encoding/i)
  }
})

test('accepts uncompressed registry metadata and sends gzip HEAD without a body', async ({send}) => {
  const res = await send('/registry/plain', {gzip: true})
  const head = await send('/registry/plain', {gzip: true, method: 'HEAD'})
  assert.equal(JSON.parse(res.body).name, 'plain')
  assert.equal(head.body, '')
  for (const key of ['content-length', 'content-encoding', 'etag']) assert.equal(head.headers[key], res.headers[key])
})

test('honors explicit gzip opt-out', async ({base}) => {
  const [res] = await once(http.get(base + '/registry/d', {headers: {'accept-encoding': 'br, gzip;q=0'}}), 'response')
  res.resume()
  assert.equal(res.headers['content-encoding'], undefined)
})

test('validates the final metadata even when versions stay the same', async ({send}) => {
  const {headers: {etag}} = await send('/registry/d')
  const headers = {'if-none-match': etag}
  const other = await send('/npm-proxy/d', {headers})
  const privateCopy = await send('/registry/d', {headers, authorization: 'Bearer private-token'})
  assert.notEqual(other.headers.etag, etag)
  assert.notEqual(privateCopy.headers.etag, etag)
  assert.equal(JSON.parse(privateCopy.body).description, 'Private')
})

test('a metadata validator cannot change a tarball policy decision', async ({send}) => {
  const {headers: {etag}} = await send('/registry/eventsource')
  const headers = {'if-none-match': etag}
  await assert.rejects(send('/registry/eventsource/-/eventsource-1.1.0.tgz', {headers}), {statusCode: 403})
})

test('preserves prerelease case in inline ranges', async ({send}) => {
  const res = await send('/releases/releases')
  assert.deepEqual(Object.keys(JSON.parse(res.body).versions), ['1.0.0-rc.1', '1.0.0+build-name', '2.0.0-beta-1.0.0'])
})

test('preserves the policy when the last version is filtered out', async ({send}) => {
  const res = await send('/blocked/_check/d/0.1.0')
  assert.deepEqual(JSON.parse(res.body), {'d@0.1.0': 'deny'})
})

test.smoke('provides check API', async ({send}) => {
  const res = await send('/registry/_check/bulk', {method: 'POST', body: '["eventsource@1.1.0"]'})
  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.body), {'eventsource@1.1.0': 'deny'})
})

test('handles scoped names, duplicates and invalid bulk inputs', async ({send}) => {
  const entries = ['eventsource@1.1.1', '@antongolub/git-root@1.5.6', 'eventsource@1.1.0', 'eventsource@1.1.0', 'd@0.1.0']
  const post = (route, values) => send(route + '/_check/bulk', {method: 'POST', body: JSON.stringify(values)})
  assert.deepEqual(JSON.parse((await post('/registry', entries)).body), {'eventsource@1.1.0': 'deny'})
  assert.deepEqual(JSON.parse((await post('/blocked', entries)).body), {'d@0.1.0': 'deny'})
  assert.equal((await post('/blocked', [])).body, '{}')
  assert.equal((await post('/registry', ['@antongolub%2Fgit-root@1.5.6'])).body, '{}')
  for (const data of [{}, [null], ['unknown@1.0.0', 'bad'], ['.@1'], ['..@1'], ['@org/..@1.0.0'], ['@org%2f%2Fpkg@1.0.0']]) {
    await assert.rejects(post('/registry', data), {statusCode: 400})
  }
})

test('evaluates a package once per bulk request in input order', async ({registry}) => {
  const denials = []
  const logger = {
    info(message) { if (message.startsWith('denied ')) denials.push(message) },
    debug() {}, error() {}
  }
  const check = advisory({registry, rules: [{policy: 'deny', name: /./}]})
  const scoped = ['/', '%2F', '%2f'].map(s => '@antongolub' + s + 'git-root@1.5.6')
  const entries = ['eventsource@1.1.1', 'plain@1.0.0', 'eventsource@1.1.0', 'eventsource@1.1.2', ...scoped]
  const req = {routeParams: {}, json: async () => entries}
  let result
  await runInCtx({logger}, check, req, {json: value => { result = value }})
  assert.deepEqual(Object.keys(result), entries)
  assert.equal(result['eventsource@1.1.0'], 'deny')
  assert.equal(result['eventsource@1.1.2'], undefined)
  assert.equal(denials.length, 3)
})

test('rechecks static bulk rules when a worker takes the next package after waiting', async ({registry}) => {
  const rules = [{deny: {name: ['plain', 'root1']}}, {warn: {name: 'root*'}}]
  const pipeline = await getPipeline(rules)
  const config = {performance: {bulkConcurrency: 2}, log: {level: 'error'}}
  const ctx = {config, pipelines: new Map([[rules, pipeline]])}
  const req = {routeParams: {}, json: () => ['plain@1.0.0', 'root1@1.0.0', 'root2@1.0.0']}
  let policies
  const check = () => runInCtx(ctx, advisory({registry, rules}), req, {json: value => { policies = Object.values(value) }})
  const pending = check()
  await Promise.resolve() // The first two reads have started.
  pipeline[0][1].name[1] = 'root2'
  await pending
  assert.deepEqual(policies, ['deny', 'deny', 'deny'])
  await check()
  assert.deepEqual(policies, ['deny', 'warn', 'deny'])
})

test('preserves duplicate bulk filter calls and the last input decision', async ({registry}) => {
  let calls = 0, result
  const filter = () => ++calls === 1
  const check = advisory({registry, rules: [{deny: {filter}}]})
  const req = {routeParams: {}, json: async () => ['d@0.1.0', 'd@0.1.0']}
  const ctx = {config: {performance: {bulkConcurrency: 1}}}
  await runInCtx(ctx, check, req, {json: value => { result = value }})
  assert.equal(calls, 2)
  assert.deepEqual(result, {'d@0.1.0': undefined})
})

test('refills a free bulk slot before the first lookup finishes and preserves input order', async ({registry}) => {
  const first = makeDeferred(), started = makeDeferred()
  const entries = ['d@0.1.0', 'plain@1.0.0', 'root1-a@1.0.0', 'root2-a@1.0.0']
  const filter = async ({boundContext: {name}}) => {
    if (name === 'd') {
      started.resolve()
      await first.promise
    }
    if (name === 'plain') await started.promise
    if (name === 'root1-a') first.resolve()
    return true
  }
  const ctx = {config: {performance: {bulkConcurrency: 2}, log: {level: 'error'}}}
  const check = advisory({registry, rules: [{policy: 'deny', filter}]})
  let result
  await runInCtx(ctx, check, {routeParams: {}, json: async () => entries}, {json: value => { result = value }})
  assert.deepEqual(Object.keys(result), entries)
})

test('stops scheduling bulk reads after a sibling fails', async ({registry}) => {
  const slow = makeDeferred()
  let reads = 0
  const cacheScope = createCacheScope({has: () => true, get(key) {
    reads++
    if (key.endsWith(':bad')) throw Error('failed lookup')
    return slow.promise
  }})
  const ctx = {cacheScope, config: {performance: {bulkConcurrency: 2}}}
  const req = {routeParams: {}, json: async () => ['slow@1', 'bad@1', 'next@1']}
  await assert.rejects(runInCtx(ctx, advisory({registry, rules: []}), req, {}), /failed lookup/)
  slow.resolve({headers: {}, buffer: Buffer.from('{"versions":{},"time":{},"dist-tags":{}}')})
  await sleep(0)
  assert.equal(reads, 2)
  assert.equal(cacheScope.hits.size, 0)
  cacheScope.stop()
})

test('keeps requested versions and stops scheduling bulk extensions after disconnect', async ({registry}) => {
  const versions = Array.from({length: 65}, (_, i) => '0.' + i + '.0')
  const seen = []
  const res = {json: () => assert.fail('sent a response after disconnect')}
  const filter = ({boundContext}) => {
    seen.push(boundContext.version)
    res.destroyed = true
    return false
  }
  const check = advisory({registry, rules: [{policy: 'deny', filter}]})
  const req = {routeParams: {}, json: async () => versions.map(v => 'd@' + v)}
  await check(req, res)
  assert.deepEqual(seen, versions.slice(0, 32))
  seen.length = 0
  res.destroyed = false
  await runInCtx({config: {performance: {bulkConcurrency: 3}}}, check, req, res)
  assert.deepEqual(seen, versions.slice(0, 3))
})

test('bounds bulk bodies and array length before package lookups', async ({send, base}) => {
  const post = body => send('/registry/_check/bulk', {method: 'POST', body})
  await assert.rejects(post('['), {statusCode: 400})
  // Send only headers, even when the runtime's HTTP client buffers them.
  const socket = connect(Number(new URL(base).port), '127.0.0.1')
  try {
    socket.write(`POST /registry/_check/bulk HTTP/1.1\r\nHost: localhost\r\nContent-Length: ${1024 * 1024 + 1}\r\n\r\n`)
    const [response] = await once(socket, 'data')
    assert.match(response.toString(), /^HTTP\/1\.1 400 /)
  } finally { socket.destroy() }
  await assert.rejects(post(JSON.stringify(Array(4097).fill('missing@1'))), {statusCode: 400})
  assert.equal((await send('/healthcheck')).statusCode, 200)
})

test('limits fixed and chunked bulk bodies in bytes before checking packages', async ({registry}) => {
  const body = Buffer.from('["d@é"]')
  const seen = []
  const filter = ({boundContext}) => { seen.push(boundContext.version) }
  const app = createApp({
    server: {transport, port: 0}, log: {level: 'error'}, cache: {ttl: 1}, warmup: false,
    performance: {bulkMaxBytes: body.length},
    firewall: {'/r': {registry, rules: [{policy: 'deny', filter}]}}
  })
  await app.start()
  const url = 'http://127.0.0.1:' + app.server.address().port + '/r/_check/bulk'
  const splitPost = async (suffix, length) => {
    const headers = length && {'content-length': length}
    const req = http.request(url, {method: 'POST', headers})
    const split = body.indexOf('é') + 1
    req.write(body.subarray(0, split))
    // Decode another complete body while this request has a partial UTF-8 character.
    if (length) await request({url, method: 'POST', body: '[]'})
    req.write(body.subarray(split))
    req.end(suffix)
    const [res] = await once(req, 'response')
    res.resume()
    await once(res, 'end')
    return res.statusCode
  }
  try {
    await assert.rejects(request({url, method: 'POST', body: body + ' '}), {statusCode: 400})
    assert.equal(await splitPost(' '), 400)
    assert.equal(app.cache.size(), 0)
    assert.equal(await splitPost(''), 200)
    assert.equal(await splitPost('', body.length), 200)
    assert.equal((await request({url, method: 'POST', body})).body, '{}')
    assert.deepEqual(seen, ['é', 'é', 'é'])
  } finally {
    await app.stop()
  }
})

test.smoke('keeps concurrent metadata filtering and tarball rewrites local to each route', async ({send, base}) => {
  const [filtered, full] = await Promise.all([send('/registry/eventsource'), send('/npm-proxy/eventsource')])
  const a = JSON.parse(filtered.body).versions
  const b = JSON.parse(full.body).versions
  assert.deepEqual(Object.keys(a), ['1.1.1'])
  assert.deepEqual(Object.keys(b), ['1.1.0', '1.1.1'])
  const path = '/eventsource/-/eventsource-1.1.1.tgz'
  assert.equal(a['1.1.1'].dist.tarball, base + '/registry' + path)
  assert.equal(b['1.1.1'].dist.tarball, base + '/npm-proxy' + path)
})

test('bounds decoded package names and versions across routes before registry reads', async ({send}) => {
  const name = '@' + 'x'.repeat(211) + '%2Fp'
  const version = '1.0.0-' + 'v'.repeat(250)
  const post = entry => send('/registry/_check/bulk', {method: 'POST', body: JSON.stringify(['missing@1', entry])})
  // Valid boundary values reach the fixture, which has no such package.
  await assert.rejects(send('/registry/' + name), {statusCode: 404})
  await assert.rejects(post(name + '@' + version), {statusCode: 404})
  assert.equal((await send('/registry/_check/d/' + version)).statusCode, 200)
  for (const path of [name + 'x', 'p'.repeat(215), name + 'x/-/px-1.0.0.tgz',
    '_check/' + name + 'x/1.0.0', '_check/d/' + version + 'x', 'p'.repeat(1000) + '?a=b']) {
    await assert.rejects(send('/registry/' + path), {statusCode: 400})
  }
  for (const entry of [name + 'x@1', 'x'.repeat(215) + '@1', 'd@' + version + 'x', 'p'.repeat(1000)]) {
    await assert.rejects(post(entry), {statusCode: 400})
  }
  await assert.rejects(send('/registry/eventsource/-/eventsource-1.1.0.tgz?x=1'), {statusCode: 403})
})

test('bounds the raw URL before a standalone server calls a custom router', async () => {
  assert.throws(() => createServer({maxUrlBytes: Infinity}), /server.maxUrlBytes/)
  // The native µWS parser rejects a 4 KiB request target before dispatch.
  const maxUrlBytes = transport === 'uws' ? 1024 : undefined
  let calls = 0
  const server = createServer({
    transport, host: '127.0.0.1', port: 0, maxUrlBytes,
    router(req, res) { calls++; res.end() }
  })
  await server.start()
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/?'.padEnd(maxUrlBytes ?? 4096, 'x')
    assert.equal((await request({url})).statusCode, 200)
    await assert.rejects(request({url: url + 'x'}), {statusCode: 414})
    assert.equal(calls, 1)
  } finally { await server.stop() }
})

test('bounds the raw URL including query and the aggregate request headers', async ({registry}) => {
  const app = createApp({server: {transport, port: 0, maxUrlBytes: 64, maxHeaderSize: 512},
    firewall: {'/r': {registry}}, log: {level: 'error'}})
  await app.start()
  const url = 'http://127.0.0.1:' + app.server.address().port
  try {
    const [health] = await once(http.get(url + '/healthcheck/'.padEnd(64, '/')), 'response')
    health.resume()
    assert.equal(health.statusCode, 200)
    for (const path of ['/r/d?', '/r/-/']) {
      await assert.rejects(request({url: url + path.padEnd(65, 'x')}), {statusCode: 414})
    }
    const headers = {'x-one': 'a'.repeat(300), 'x-two': 'b'.repeat(300)}
    await assert.rejects(request({url: url + '/healthcheck', headers}), {statusCode: 431})
    assert.equal((await request({url: url + '/healthcheck'})).statusCode, 200)
  } finally {
    await app.stop()
  }
})
