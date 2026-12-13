import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {assert, sleep, testFactory} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {createApp, request} from '../../main/js/index.js'
import {cachePrefix, createCacheScope} from '../../main/js/cache.js'

const test = testFactory('file cache', import.meta)
const usingCache = async (opts, run) => {
  const scope = createCacheScope(opts)
  try {
    await run(scope.cache)
  } finally {
    await scope.stop()
  }
}

const temporary = async run => {
  const dir = mkdtempSync(join(tmpdir(), 'nrf-'))
  try {
    await run({dir, ttl: 60000, limit: 65536})
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

test('reuses raw metadata and advisories offline with new rules after restart', () => temporary(async cache => {
  const {registry, close} = await createRegistry()
  const start = async denyLatest => {
    const rules = [{plugin: ['npm-registry-firewall/audit', {critical: 'deny'}]}]
    if (denyLatest) rules.unshift({policy: 'deny', version: '1.1.1'})
    const app = createApp({
      server: {port: 0}, cache: {...cache, ttl: 5}, warmup: false, log: {level: 'error'},
      firewall: {'/npm': {registry, rules}}
    })
    await app.start()
    return app
  }
  const get = async (app, path) => JSON.parse((await request({
    url: 'http://127.0.0.1:' + app.server.address().port + '/npm/' + path
  })).body)
  const first = await start(false)
  try {
    assert.deepEqual(Object.keys((await get(first, 'eventsource')).versions), ['1.1.1'])
    assert.equal(first.cache.size(), 2)
  } finally {
    await first.stop()
    await close()
  }
  const second = await start(true)
  try {
    for (const version of ['1.1.0', '1.1.1']) {
      assert.deepEqual(await get(second, '_check/eventsource/' + version), {['eventsource@' + version]: 'deny'})
    }
  } finally {
    await second.stop()
  }
}))

test('hashes keys, preserves binary values and rejects corrupted files', () => temporary(async opts => {
  const key = '../@team/secret'
  const value = {headers: {'content-encoding': 'gzip'}, buffer: Buffer.from([0, 10, 255])}
  await usingCache(opts, async cache => {
    await cache.add(key, value)
    const files = readdirSync(opts.dir)
    assert.equal(files.length, 1)
    assert.ok(!files[0].includes('secret'))
    const path = join(opts.dir, files[0])
    const data = readFileSync(path)
    assert.equal(data.includes(key), false)
    assert.equal(cache.byteLength(), data.length)
    assert.deepEqual(await cache.get(key), value)
    data[data.length - 1] ^= 1
    writeFileSync(path, data)
    assert.equal(await cache.get(key), null)
    assert.equal(await cache.has(key), false)
    assert.equal(cache.byteLength(), 0)
  })
}))

test('isolates private metadata and registry order on disk', () => temporary(async opts => {
  const key = (registry, token) => cachePrefix('packument', registry, token) + '@org/pkg'
  await usingCache(opts, async cache => {
    await cache.add(key(['a', 'b'], 'secret'), 'private')
  })
  await usingCache(opts, async cache => {
    assert.equal(await cache.get(key(['a', 'b'])), null)
    assert.equal(await cache.get(key(['a', 'b'], 'other')), null)
    assert.equal(await cache.get(key(['b', 'a'], 'secret')), null)
    assert.equal(await cache.get(key(['a', 'b'], 'secret')), 'private')
  })
}))

test('bounds concurrent writes and preserves unrelated files', () => temporary(async opts => {
  const note = join(opts.dir, 'notes.txt')
  writeFileSync(note, 'keep')
  await usingCache({...opts, limit: 256}, async cache => {
    const value = 'a'.repeat(160)
    await Promise.all(['a', 'b'].map(key => cache.add(key, value)))
    assert.equal(cache.size(), 1)
    await cache.add('a', 'x'.repeat(500))
    assert.equal(await cache.get('a'), value)
    await cache.add('a', 'new')
    assert.equal(await cache.get('a'), 'new')
    assert.equal(readdirSync(opts.dir).length, 2)
    await cache.del('a')
    assert.equal(cache.byteLength(), 0)
    assert.deepEqual(readdirSync(opts.dir), ['notes.txt'])
  })
}))

test('drains writes on stop and keeps original expiry across restarts', () => temporary(async opts => {
  const first = createCacheScope(opts)
  const data = Buffer.from([1, 2, 3])
  const pending = first.cache.add('keep', data)
  await first.stop()
  await pending
  await first.cache.add('late', data)
  const [file] = readdirSync(opts.dir)
  writeFileSync(join(opts.dir, file + '.tmp'), 'incomplete')
  await usingCache(opts, async cache => {
    assert.deepEqual(readdirSync(opts.dir), [file])
    assert.deepEqual(await cache.get('keep'), data)
    await cache.add('expire', [], 20)
  })
  await sleep(30)
  await usingCache(opts, async cache => {
    assert.equal(await cache.get('expire'), null)
    assert.deepEqual(readdirSync(opts.dir), [file])
    await cache.add('expire', [], 20)
    await sleep(30)
    assert.equal(cache.has('expire'), false)
    assert.equal(await cache.get('expire'), null)
    assert.equal(cache.size(), 1)
  })
}))

test('survives missing entries and a failed write', () => temporary(async opts => {
  await usingCache(opts, async cache => {
    await cache.add('pkg', [])
    rmSync(opts.dir, {recursive: true})
    assert.equal(await cache.get('pkg'), null)
    assert.deepEqual(await cache.add('pkg', []), [])
    assert.equal(cache.size(), 0)
  })
}))

test('sweeps expired files and enforces a lower limit on restart', () => temporary(async opts => {
  await usingCache({...opts, evictionTimeout: 10}, async cache => {
    await cache.add('keep', 'large')
    await cache.add('expire', 'small', 20)
    for (let i = 0; i < 50 && cache.size() > 1; i++) await sleep(10)
    assert.equal(cache.size(), 1)
    assert.equal(readdirSync(opts.dir).length, 1)
  })
  await usingCache({...opts, limit: 1}, async cache => {
    assert.equal(cache.size(), 0)
    assert.deepEqual(readdirSync(opts.dir), [])
  })
}))

test('requires a directory, TTL and explicit disk budget', () => temporary(async opts => {
  for (const invalid of [{dir: ''}, {ttl: 0}, {limit: undefined}, {limit: -1}, {limit: Infinity}]) {
    assert.throws(() => createCacheScope({...opts, ...invalid}), /cache/)
  }
}))
