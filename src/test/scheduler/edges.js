import {Buffer} from 'node:buffer'
import {setImmediate} from 'node:timers/promises'
import {assert, testFactory} from '../test-utils.js'
import {cached, createCacheScope, shareInFlight} from '../../main/js/cache.js'
import {createWarmupQueue} from '../../main/js/firewall/warmup.js'
import {makeDeferred} from '../../main/js/util.js'

const test = testFactory('scheduler', import.meta)

test('counts joined readers separately from hits, misses and response lifetimes', async () => {
  const cacheScope = createCacheScope({ttl: 60000})
  const telemetry = {hits: 0, misses: 0, joins: 0}
  const ctx = {cacheScope, telemetry}
  const response = makeDeferred()
  try {
    const first = cached(ctx, 'pkg', () => 'value')
    assert.equal(cached(ctx, 'pkg', assert.fail), first)
    assert.equal(await first, 'value')
    assert.deepEqual(telemetry, {hits: 0, misses: 1, joins: 1})
    assert.equal(await cached(ctx, 'pkg', assert.fail), 'value')
    const body = shareInFlight(ctx, 'body', async () => 'ready', response.promise)
    await body
    assert.equal(shareInFlight(ctx, 'body', assert.fail, response.promise), body)
    assert.deepEqual(telemetry, {hits: 1, misses: 1, joins: 1})
    response.resolve()
    await response.promise
    assert.equal(cacheScope.hits.size, 0)
  } finally {
    response.resolve()
    cacheScope.stop()
  }
})

test('skips cancelled loads with and without storage', async () => {
  for (const opts of [false, {ttl: 60000}]) {
    const cacheScope = createCacheScope(opts)
    try {
      const round = {cancelled: true}
      const telemetry = {hits: 0, misses: 0, joins: 0}
      assert.equal(await cached({cacheScope, round}, 'pkg', assert.fail), undefined)
      assert.equal(await cached({cacheScope, telemetry}, 'pkg', () => 'fresh'), 'fresh')
      assert.equal(telemetry.misses, opts ? 1 : 0)
    } finally { cacheScope.stop() }
  }
})

test('returns the result but skips a rejected, cancelled or stopped write', async () => {
  for (const action of ['reject', 'cancel', 'stop', 'accept']) {
    const cacheScope = createCacheScope({ttl: 60000})
    const store = cacheScope.cache
    const round = {refresh: true, hits: new Map()}
    const gate = makeDeferred()
    try {
      const result = cached({cacheScope, round}, 'pkg', () => gate.promise, undefined, () => action !== 'reject')
      if (action === 'cancel') round.cancelled = true
      if (action === 'stop') cacheScope.stop()
      gate.resolve('value')
      assert.equal(await result, 'value')
      assert.equal(store.has('pkg'), action === 'accept', action)
    } finally { cacheScope.stop() }
  }
})

test('applies the audit TTL override only to shared and custom stores', async () => {
  const memory = {ttl: 60000}
  let customTtl
  const custom = {has: () => false, get() {}, add(key, value, ttl) { customTtl = ttl }}
  for (const opts of [memory, {audit: memory}, {audit: custom}]) {
    const cacheScope = createCacheScope(opts)
    try {
      const start = Date.now()
      await cached({cacheScope}, 'audit:pkg', () => [], 5000)
      const store = cacheScope.caches.audit
      if (store === custom) assert.equal(customTtl, 5000)
      else {
        const ttl = opts.audit ? memory.ttl : 5000
        const expiry = store.store.get('audit:pkg').validTill
        assert.ok(expiry >= start + ttl && expiry <= Date.now() + ttl)
      }
    } finally { cacheScope.stop() }
  }
})

test('keeps standalone buffers and non-buffer values intact', async () => {
  const cacheScope = createCacheScope({ttl: 60000})
  try {
    for (const buffer of [Buffer.alloc(32), 'text']) {
      const result = await cached({cacheScope}, typeof buffer, () => ({buffer}))
      assert.equal(result.buffer, buffer)
    }
    assert.equal(await cached({cacheScope}, 'absent', () => undefined), undefined)
  } finally { cacheScope.stop() }
})

test('deduplicates running and queued prefetches, drains after errors and stops admission', async () => {
  const queue = createWarmupQueue(1, 2, 1)
  const gate = makeDeferred()
  const warnings = [], started = []
  const logger = {warn: (...args) => warnings.push(args)}
  const add = (key, task) => queue.add({logger}, key, () => {
    started.push(key)
    return task()
  })
  try {
    assert.equal(add('a', () => gate.promise), true)
    assert.equal(add('a', assert.fail), true)
    assert.equal(add('b', () => { throw Error('failed') }), true)
    assert.equal(add('b', assert.fail), true)
    assert.equal(add('c', () => Promise.reject(null)), true)
    assert.equal(add('overflow', assert.fail), false)
    assert.deepEqual(started, ['a'])
    assert.deepEqual(queue.stats().prefetch, {workers: 1, queued: 2, concurrency: 1, capacity: 2})
    gate.resolve()
    await setImmediate()
    assert.deepEqual(started, ['a', 'b', 'c'])
    assert.deepEqual(warnings, [['warmup error', 'b', 'failed'], ['warmup error', 'c', 'null']])
    assert.equal(queue.stats().prefetch.workers, 0)
    const last = makeDeferred()
    assert.equal(add('a', () => last.promise), true)
    assert.equal(add('b', assert.fail), true)
    queue.stop()
    assert.equal(queue.stats().prefetch.queued, 0)
    assert.equal(add('new', assert.fail), false)
    last.resolve()
    await setImmediate()
    assert.deepEqual(started, ['a', 'b', 'c', 'a'])
  } finally {
    gate.resolve()
    queue.stop()
  }
})

test('cancellation frees waiters immediately while all slots are occupied', async () => {
  const queue = createWarmupQueue(1, 2, 1)
  const round = {pending: new Set()}
  const gate = makeDeferred()
  const active = queue.run({}, () => gate.promise)
  try {
    const waiting = queue.run({round}, assert.fail)
    assert.equal(queue.stats().background.waiting, 1)
    round.cancelled = true
    for (const cancel of round.pending) cancel()
    assert.equal(queue.stats().background.waiting, 0)
    await waiting
    assert.equal(round.pending.size, 0)
    const skipped = queue.run({round}, assert.fail)
    assert.equal(queue.stats().background.waiting, 0)
    await skipped
    queue.stop()
    const stopped = queue.run({}, assert.fail)
    assert.equal(queue.stats().background.waiting, 0)
    await stopped
  } finally {
    queue.stop()
    gate.resolve()
    await active
  }
})

test('skips work cancelled after a slot grant but before the task resumes', async () => {
  const queue = createWarmupQueue(1, 2, 1)
  const round = {pending: new Set()}
  try {
    const gate = makeDeferred()
    const first = queue.run({}, () => gate.promise)
    const second = queue.run({round}, assert.fail)
    const third = queue.run({}, () => 'next')
    gate.resolve()
    // The slot release queues the waiter behind this continuation.
    await gate.promise
    round.cancelled = true
    assert.deepEqual(await Promise.all([first, second, third]), [undefined, undefined, 'next'])
    assert.equal(round.pending.size, 0)
    assert.equal(queue.stats().background.active, 0)
  } finally { queue.stop() }
})
