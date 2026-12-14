import {assert, testFactory} from '../test-utils.js'
import {createWarmupQueue} from '../../main/js/firewall/warmup.js'
import {makeDeferred} from '../../main/js/util.js'
import {createRegistry} from '../fixtures/registry.js'
import {createCacheScope} from '../../main/js/cache.js'
import {loadConfig} from '../../main/js/config.js'
import {firewall} from '../../main/js/firewall/middleware.js'

const test = testFactory('warmup', import.meta)

test('shares background slots, skips cancelled waiters and releases slots on failure and stop', async () => {
  const queue = createWarmupQueue(2, 4, 1)
  const round = {pending: new Set()}
  const gate = makeDeferred(), entered = makeDeferred()
  const first = queue.run({}, () => gate.promise)
  const skipped = queue.run({round}, () => assert.fail('cancelled job'))
  queue.add({}, 'next', () => entered.resolve())
  assert.deepEqual(queue.stats().background, {active: 1, waiting: 2, limit: 1})
  for (const cancel of round.pending) cancel()
  await skipped
  assert.equal(queue.stats().background.waiting, 1)
  gate.reject(Error('failed'))
  await assert.rejects(first, /failed/)
  await entered.promise
  const last = makeDeferred()
  const running = queue.run({}, () => last.promise)
  const stopped = queue.run({}, () => assert.fail('stopped job'))
  queue.stop()
  await stopped
  last.resolve()
  await running
  assert.deepEqual(queue.stats().background, {active: 0, waiting: 0, limit: 1})
})

// Drain each generation explicitly so the tests need no timers or network timing assumptions.
const walk = async (graph, options, evict = false) => {
  const {registry, close} = await createRegistry({graph})
  const config = loadConfig({server: {}, firewall: {}, ...options})
  const cacheScope = createCacheScope({ttl: 60000})
  const pending = []
  const names = []
  const queue = {add(ctx, key, task) {
    names.push(key.split(':').pop())
    return pending.push(() => task(ctx))
  }}
  const handler = firewall({registry, rules: [], queue})
  try {
    const req = {method: 'GET', routeParams: {name: 'root'}, headers: {}, base: '/r'}
    await handler({config, cacheScope}, req, {writeHead() {}, end(body) {
      assert.deepEqual(Object.keys(JSON.parse(body).versions['1.0.0'].dependencies), graph.root)
    }})
    while (pending.length) {
      assert.ok(names.length <= Object.keys(graph).length, 'dependency cycle')
      if (evict) for (const key of cacheScope.cache.store.keys()) cacheScope.cache.del(key)
      await Promise.all(pending.splice(0).map(task => task()))
    }
    return names
  } finally {
    cacheScope.stop()
    await close()
  }
}

test('shares the warmup budget across a chain and parallel branches', async () => {
  const chain = {root: ['a'], a: ['b'], b: ['c'], c: []}
  assert.deepEqual(await walk(chain, {warmupLimit: 2}), ['a', 'b'])
  assert.deepEqual(await walk(chain, {warmupLimit: 0}), [])
  assert.deepEqual(await walk(chain, {warmup: 1}), ['a'])
  const graph = {root: ['a', 'b'], a: ['c'], b: ['d'], c: [], d: []}
  const names = await walk(graph, {warmupLimit: 3})
  assert.deepEqual(names.slice(0, 2), ['a', 'b'])
  assert.equal(names.length, 3)
})

test('never revisits a dependency or the root after eviction', async () => {
  const graph = {root: ['a', 'b'], a: ['c'], b: ['c'], c: ['root', 'a', 'd'], d: []}
  assert.deepEqual(await walk(graph, {warmupLimit: 4}, true), ['a', 'b', 'c', 'd'])
})

test('bounds an unlimited-depth walk by default', async () => {
  const graph = {root: ['p0']}
  for (let i = 0; i < 150; i++) graph['p' + i] = i === 149 ? [] : ['p' + (i + 1)]
  const names = await walk(graph, {warmup: true})
  assert.equal(names.length, 128)
  assert.equal(names[127], 'p127')
})

test('bounds queued work, skips duplicates and releases slots on failure', async () => {
  const queue = createWarmupQueue(1, 2)
  const gate = makeDeferred()
  const done = makeDeferred()
  const events = []
  const duplicate = () => events.push('duplicate')
  const logger = {warn: () => events.push('failure')}

  queue.add({logger}, 'a', () => gate.promise)
  queue.add({logger}, 'a', duplicate)
  queue.add({logger}, 'b', () => events.push('b'))
  queue.add({logger}, 'b', duplicate)
  assert.ok(queue.add({id: 'c'}, 'c', ctx => {
    events.push(ctx.id)
    done.resolve()
  }))
  assert.equal(queue.add({}, 'overflow', duplicate), false)
  assert.deepEqual(events, [])
  gate.reject(new Error('registry unavailable'))
  await done.promise
  assert.deepEqual(events, ['failure', 'b', 'c'])
})

test('drops queued work and rejects new work after stop', async () => {
  const queue = createWarmupQueue(1)
  const gate = makeDeferred()
  let started = 0
  queue.add({}, 'a', () => gate.promise)
  queue.add({}, 'b', () => started++)
  queue.stop()
  gate.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(started, 0)
  assert.equal(queue.add({}, 'c', () => started++), false)
})

test('uses explicit prefetch budgets independently of startup lists', async () => {
  const graph = {root: ['a', 'b'], a: ['c'], b: [], c: []}
  assert.deepEqual(await walk(graph, {warmup: {packages: ['a']}}), [])
  assert.deepEqual(await walk(graph, {warmup: false, prefetch: {depth: 1}}), ['a', 'b'])
  assert.deepEqual(await walk(graph, {warmup: {}, prefetch: {depth: 3, limit: 1}}), ['a'])
  assert.deepEqual(await walk(graph, {warmup: 1, prefetch: false}), [])
})
