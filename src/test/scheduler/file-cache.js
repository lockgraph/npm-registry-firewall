import {Buffer} from 'node:buffer'
import {mkdtempSync, promises as fs, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mock} from 'node:test'
import {assert, testFactory} from '../test-utils.js'
import {createFileCache} from '../../main/js/file-cache.js'

const test = testFactory('file cache boundaries', import.meta)

// Each case owns its directory and clock. Real file operations still run asynchronously.
const fixture = run => async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nrf-disk-'))
  const stores = [], warnings = []
  let now = Date.now()
  mock.method(Date, 'now', () => now)
  const open = options => {
    const cache = createFileCache({ttl: 60000, limit: 1024, dir, ...options}, {
      logger: {warn: (...args) => warnings.push(args)}
    })
    stores.push(cache)
    return cache
  }
  try {
    await run({open, dir, warnings, advance: ms => { now += ms }})
  } finally {
    mock.restoreAll()
    try { await Promise.all(stores.map(store => store.close())) }
    finally { rmSync(dir, {recursive: true, force: true}) }
  }
}

test('enforces the pending write limit and releases capacity for the next burst', fixture(async ({open}) => {
  const cache = open()
  for (const prefix of ['a', 'b']) {
    await Promise.all(Array.from({length: 17}, (_, i) => cache.add(prefix + i, 'v')))
    for (let i = 0; i < 16; i++) assert.ok(cache.has(prefix + i))
    assert.equal(cache.has(prefix + 16), false)
  }
  assert.equal(cache.size(), 32)
  assert.equal(cache.byteLength(), 96)
}))

test('preserves an exact fit across identical writes, replacement and restart', fixture(async ({open, dir}) => {
  const options = {limit: 4, memoryLimit: 4}
  const cache = open(options)
  await cache.add('key', 'ok')
  await cache.get('key')
  await cache.get('key')
  assert.equal(cache.memoryByteLength(), 4)
  await cache.add('key', 'ok')
  assert.equal(cache.memoryByteLength(), 0)
  assert.equal(cache.byteLength(), 4)
  await cache.add('key', 'too long')
  assert.equal(await cache.get('key'), 'ok')
  const data = Buffer.from([10, 0, 255])
  await cache.add('key', data)
  assert.deepEqual(await cache.get('key'), data)
  await cache.close()
  assert.equal(readdirSync(dir).length, 1)
  const restored = open(options)
  assert.equal(restored.byteLength(), 4)
  assert.deepEqual(await restored.get('key'), data)
  await restored.del('key')
  await restored.del('key')
  assert.equal(restored.byteLength(), 0)
  assert.deepEqual(readdirSync(dir), [])
}))

test('checks expiry at admission, before and after disk I/O, and on restart', fixture(async ({open, advance}) => {
  const cache = open({memoryLimit: 8})
  await cache.add('infinite', 'v', Infinity)
  await cache.add('zero', 'v', 0)
  const queued = cache.add('queued', 'v', 1)
  advance(1)
  await queued
  assert.equal(cache.size(), 0)
  for (const key of ['read', 'lookup', 'restart']) await cache.add(key, 'v', 1.5)
  await cache.get('lookup')
  await cache.get('lookup')
  assert.equal(cache.memorySize(), 1)
  advance(1)
  assert.ok(cache.has('lookup'))
  const pending = cache.get('read')
  advance(1)
  assert.equal(await pending, null)
  assert.equal(cache.has('lookup'), false)
  assert.equal(await cache.get('lookup'), null)
  assert.equal(cache.memorySize(), 0)
  assert.equal(cache.size(), 1)
  await cache.close()
  assert.equal(open().size(), 0)
}))

test('a replaced entry cannot finish a late read or populate memory', fixture(async ({open}) => {
  const cache = open({memoryLimit: 32})
  await cache.add('key', 'first')
  await cache.get('key')
  const entered = Promise.withResolvers(), resume = Promise.withResolvers()
  const original = fs.open
  let closed = false
  mock.method(fs, 'open', async (...args) => {
    const handle = await original(...args)
    return {
      stat: () => handle.stat(),
      async readFile() {
        const data = await handle.readFile()
        entered.resolve()
        await resume.promise
        return data
      },
      async close() {
        await handle.close()
        closed = true
      }
    }
  }, {times: 1})
  const pending = cache.get('key')
  try {
    await Promise.race([entered.promise, pending])
    await cache.add('key', 'second')
  } finally { resume.resolve() }
  assert.equal(await pending, null)
  assert.ok(closed)
  assert.equal(cache.memorySize(), 0)
  assert.equal(await cache.get('key'), 'second')
}))

test('a failed rename cleans its temporary file and allows the next write', fixture(async ({open, dir, warnings}) => {
  const cache = open()
  mock.method(fs, 'rename', async () => { throw Object.assign(Error('quota'), {code: 'ENOSPC'}) }, {times: 1})
  assert.equal(await cache.add('a', 'value'), 'value')
  assert.deepEqual(warnings, [['file cache:', 'ENOSPC']])
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(cache.byteLength(), 0)
  await cache.add('a', 'retry')
  assert.equal(await cache.get('a'), 'retry')
}))

test('transient read and delete failures keep the entry available for retry', fixture(async ({open, warnings}) => {
  const cache = open()
  await cache.add('key', 'data')
  const busy = async () => { throw Object.assign(Error('busy'), {code: 'EBUSY'}) }
  mock.method(fs, 'open', busy, {times: 1})
  assert.equal(await cache.get('key'), null)
  assert.equal(await cache.get('key'), 'data')
  mock.method(fs, 'unlink', busy, {times: 1})
  await cache.del('key')
  assert.equal(await cache.get('key'), 'data')
  assert.equal(cache.byteLength(), 6)
  assert.deepEqual(warnings, [['file cache:', 'EBUSY'], ['file cache:', 'EBUSY']])
  await cache.del('key')
  assert.equal(cache.byteLength(), 0)
}))

test('expiry queued behind a replacement never deletes the newer entry', fixture(async ({open, advance}) => {
  const cache = open()
  await cache.add('key', 'old', 1)
  advance(1)
  const write = cache.add('key', 'fresh')
  const expired = cache.get('key')
  assert.equal(await expired, null)
  await write
  assert.equal(await cache.get('key'), 'fresh')
  assert.equal(cache.size(), 1)
}))

test('restart leaves similarly named files alone and skips incomplete entries', fixture(async ({open, dir}) => {
  const cache = open()
  await cache.add('a', 'ok')
  await cache.close()
  const [file] = readdirSync(dir)
  const preserved = ['copy-' + file, file + '.old']
  for (const name of [...preserved, file + '.tmp']) writeFileSync(join(dir, name), 'other')
  const restored = open()
  assert.deepEqual(readdirSync(dir).sort(), [file, ...preserved].sort())
  assert.equal(await restored.get('a'), 'ok')
}))

test('close drains admitted writes and prevents late reads and mutations', fixture(async ({open, dir}) => {
  const cache = open({memoryLimit: 8})
  await cache.add('old', 'v')
  const read = cache.get('old')
  const write = cache.add('new', 'v')
  const closing = cache.close()
  assert.equal(cache.has('old'), false)
  assert.equal(await cache.get('old'), null)
  await Promise.all([closing, write])
  assert.equal(await read, null)
  await cache.add('late', 'v')
  await cache.del('old')
  assert.equal(cache.byteLength() + cache.memoryByteLength(), 0)
  assert.equal(cache.size() + cache.memorySize(), 0)
  assert.equal(readdirSync(dir).length, 2)
  const restored = open()
  assert.ok(restored.has('old') && restored.has('new'))
  assert.equal(restored.has('late'), false)
}))

test('reports truncated and missing files and releases their disk quota', fixture(async ({open, warnings, dir}) => {
  const cache = open()
  await cache.add('a', 'value')
  const path = () => join(dir, readdirSync(dir)[0])
  writeFileSync(path(), 'x')
  assert.equal(await cache.get('a'), null)
  assert.equal(cache.byteLength(), 0)
  await cache.add('b', null)
  rmSync(path())
  assert.equal(await cache.get('b'), null)
  assert.equal(cache.size(), 0)
  assert.deepEqual(warnings, [['file cache:', 'size mismatch'], ['file cache:', 'ENOENT']])
}))

test('rejects invalid limits before opening storage', fixture(async ({open}) => {
  for (const opts of [{dir: ' '}, {limit: 0}, {limit: 1.5}, {ttl: Infinity}, {evictionTimeout: 0}]) {
    assert.throws(() => open(opts), /cache.dir requires/)
  }
  assert.throws(() => open({memoryLimit: -1}), /cache.memoryLimit/)
}))
