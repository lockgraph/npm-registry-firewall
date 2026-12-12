import {assert, testFactory, objectContaining} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {createApp, request} from '../../main/js/index.js'

const test = testFactory('app', import.meta, async () => {
  const {registry, close} = await createRegistry()
  const warmups = []
  const observe = () => false
  observe.warmup = ({name}) => warmups.push(name)
  const app = createApp({
    server: {host: '127.0.0.1', port: 0},
    log: {level: 'error'},
    zlib: process.versions.bun ? 'node:zlib' : 'fflate',
    cache: {ttl: 1, limit: 4096},
    firewall: {
      '/limited': {registry, rules: [{plugin: [[observe, {}]]}]},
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
    base,
    warmups,
    send: (path, opts) => request({url: base + path, ...opts}),
    async close() {
      await app.stop()
      await close()
    }
  }
})

test('serves uncached packages without warming their dependencies', async ({send, warmups}) => {
  const res = await send('/limited/oversized')
  assert.equal(res.statusCode, 200)
  assert.deepEqual(warmups, ['oversized'])
})

test('returns healthcheck', async ({send}) => {
  const res = await send('/healthcheck/')
  assert.equal(res.statusCode, 200)
  assert.equal(res.body, '{"status":"OK"}')
})

for (const [name, path, method, statusCode] of [
  ['returns metrics', '/metrics/', 'GET', 200],
  ['404 if not found', '/registry/not-found/path/on/remote', 'GET', 404],
  ['gets tarball if allowed', '/registry/@antongolub/git-root/-/git-root-1.5.6.tgz', 'GET', 302],
  ['denies blocked tarball', '/registry/eventsource/-/eventsource-1.1.0.tgz', 'GET', 403],
  ['reads packument via HEAD', '/registry/d', 'HEAD', 200],
  ['405 if not allowed', '/registry/d', 'PUT', 405],
  ['works as proxy', '/npm-proxy/d', 'GET', 200],
  ['uses default proxy if specified', '/unknown/d', 'GET', 200]
]) {
  test(name, async ({send}) => {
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

test('provides check API', async ({send}) => {
  const res = await send('/registry/_check/bulk', {method: 'POST', body: '["eventsource@1.1.0"]'})
  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.body), {'eventsource@1.1.0': 'deny'})
})
