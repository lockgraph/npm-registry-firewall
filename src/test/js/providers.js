import {assert, testFactory} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {createApp, request} from '../../main/js/index.js'

const test = testFactory('providers', import.meta)
const adapter = () => {
  const entries = new Map()
  return {
    entries, closed: false,
    async add(key, value, ttl) { this.ttl = ttl; entries.set(key, value) },
    async get(key) { return entries.get(key) ?? null },
    async has(key) { return entries.has(key) },
    async del(key) { entries.delete(key) },
    async close() { this.closed = true }
  }
}
const start = async (registry, configCache, optionsCache) => {
  const app = createApp({
    server: {port: 0}, log: {level: 'error'}, warmup: false,
    cache: configCache,
    firewall: {'/r': {registry, rules: [{plugin: [['npm-registry-firewall/audit', {critical: 'deny'}]]}]}}
  }, {cache: optionsCache})
  await app.start()
  return app
}
const get = (app, path) => request({url: `http://127.0.0.1:${app.server.address().port}${path}`})

test('routes packuments and audit arrays to isolated providers and keeps custom providers open', async () => {
  const {registry, close} = await createRegistry()
  const packument = adapter(), audit = adapter()
  const app = await start(registry, {packument: {ttl: 1}, audit: {ttl: 1}}, {packument, audit})
  try {
    assert.equal(app.caches.packument, packument)
    assert.equal(app.caches.audit, audit)
    assert.equal((await get(app, '/r/eventsource')).statusCode, 200)
    const pack = [...packument.entries.values()]
    const advisories = [...audit.entries.values()]
    assert.equal(pack.length, 1)
    assert.equal(audit.ttl, 3600000)
    assert.equal(packument.ttl, undefined)
    const [key] = audit.entries.keys()
    assert.equal(await app.cache.has(key), true)
    assert.equal(await app.cache.get(key), advisories[0])
    await app.cache.del(key)
    assert.equal(audit.entries.size, 0)
    assert.equal(packument.entries.size, 1)
    assert.equal(Buffer.isBuffer(pack[0].buffer), true)
    assert.deepEqual(advisories, [[{severity: 'critical', vulnerable_versions: '<1.1.1'}]])
    assert.ok([...packument.entries.keys()][0].startsWith('packument:'))
    assert.ok(key.startsWith('audit:'))
  } finally {
    await app.stop(); await close()
  }
  assert.equal(packument.closed, false)
  assert.equal(audit.closed, false)
})

test('null and omitted kinds disable only their own cache', async () => {
  const {registry, close} = await createRegistry()
  const audit = adapter()
  const app = await start(registry, {packument: null, audit})
  try {
    assert.equal(app.caches.audit, audit)
    assert.equal(app.caches.packument, undefined)
    assert.equal((await get(app, '/r/eventsource')).statusCode, 200)
    assert.equal(audit.entries.size, 1)
  } finally {
    await app.stop(); await close()
  }
  assert.equal(audit.closed, false)
})

test('rejects shared file directories and rolls back partial initialization', () => {
  const create = cache => createApp({server: {}, firewall: {}, cache})
  const file = {ttl: 1, limit: 5000, dir: './private'}
  assert.throws(() => create({packument: file, audit: {...file, dir: 'private/'}}), /separate cache directories/)
  assert.throws(() => create({packument: {ttl: 1}, audit: {memoryLimit: 100}}), /requires cache.dir/)
})
