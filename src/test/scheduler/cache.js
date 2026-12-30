import {strict as assert} from 'node:assert'
import * as fc from 'fast-check'
import {cached, createCacheScope} from '../../main/js/cache.js'
import {createWarmupQueue} from '../../main/js/firewall/warmup.js'

// Schedule the side effect itself, not just delivery of an already committed write.
const step = (s, label) => s.schedule(Promise.resolve(), label)
const scope = provider => createCacheScope(provider, {config: {refresh: {interval: 1000}}})

const sharing = fc.asyncProperty(fc.array(fc.integer({min: 0, max: 3}), {maxLength: 16}),
  fc.constantFrom('load', 'write'), fc.scheduler(), async (extra, failure, s) => {
    const stored = new Map(), loads = new Map()
    const error = Error('first attempt')
    const cacheScope = scope({
      has: key => stored.has(key),
      get: key => stored.get(key),
      async add(key, value) {
        await step(s, 'write ' + key)
        if (key === 0 && failure === 'write' && loads.get(key) === 1) throw error
        stored.set(key, value)
      }
    })
    const keys = [0, 1, ...extra, 0, 1]
    const read = key => cached({cacheScope}, key, async () => {
      loads.set(key, (loads.get(key) ?? 0) + 1)
      await step(s, 'load ' + key)
      if (key === 0 && failure === 'load' && loads.get(key) === 1) throw error
      return 'value-' + key
    })
    try {
      const results = await s.waitFor(Promise.allSettled(keys.map(read)))
      for (const [i, key] of keys.entries()) {
        assert.equal(loads.get(key), 1)
        if (key === 0) assert.equal(results[i].reason, error)
        else assert.equal(results[i].value, 'value-' + key)
      }
      assert.equal(cacheScope.hits.size, 0)
      assert.equal(cacheScope.writers.size, 0)
      assert.equal(stored.has(0), false)
      assert.deepEqual(await s.waitFor(Promise.all(keys.map(read))), keys.map(k => 'value-' + k))
      assert.equal(stored.get(0), 'value-0')
      for (const key of keys) assert.equal(loads.get(key), key === 0 ? 2 : 1)
      assert.equal(cacheScope.hits.size + cacheScope.writers.size, 0)
    } finally { await cacheScope.stop() }
  })

// Switching the first caller during shrinking would invalidate the fixed task IDs below.
const clientStartsFirst = fc.noShrink(fc.boolean())
const refresh = fc.asyncProperty(fc.boolean(), clientStartsFirst, fc.scheduler(), async (asyncWrites, clientFirst, s) => {
  let stored
  const cacheScope = scope(asyncWrites ? {
    has: () => stored !== undefined,
    get: () => stored,
    async add(key, value) {
      await step(s, 'commit ' + value)
      stored = value
    }
  } : {ttl: 60000, limit: 1024})
  const round = {refresh: true, hits: new Map()}
  const load = async value => {
    await step(s, 'read ' + value)
    return value
  }
  try {
    const updateCache = () => cached({cacheScope, round}, 'pkg', () => load('refresh'))
    // When refresh starts first the client must miss before refresh can populate the cache.
    const first = clientFirst ? undefined : updateCache()
    const started = Promise.withResolvers()
    const client = cached({cacheScope}, 'pkg', () => {
      started.resolve()
      return load('client')
    })
    // A provider lookup can be asynchronous. Wait for the actual load to begin.
    await Promise.race([started.promise, client])
    const update = first ?? step(s, 'start refresh').then(updateCache)
    assert.deepEqual(await s.waitFor(Promise.all([client, update])), ['client', 'refresh'])
    assert.equal(await cacheScope.cache.get('pkg'), clientFirst ? 'refresh' : 'client')
    assert.equal(cacheScope.hits.size + cacheScope.writers.size + round.hits.size, 0)
  } finally { await cacheScope.stop() }
})

const background = fc.asyncProperty(fc.integer({min: 1, max: 4}),
  fc.array(fc.boolean(), {minLength: 5, maxLength: 12}), fc.constantFrom('finish', 'cancel', 'stop'),
  fc.scheduler(), async (limit, failures, action, s) => {
    const queue = createWarmupQueue(4, 16, limit)
    const round = {pending: new Set()}
    let active = 0, closed = false
    const started = []
    const jobs = failures.map((fail, i) => queue.run({round}, async () => {
      started.push({i, closed, active: ++active})
      try {
        await step(s, 'task ' + i)
        if (fail) throw Error('task ' + i)
        return i
      } finally { active-- }
    }))
    const results = Promise.allSettled(jobs)
    try {
      if (action !== 'finish') {
        await s.waitFor(step(s, action))
        closed = true
        if (action === 'stop') queue.stop()
        else {
          round.cancelled = true
          for (const cancel of round.pending) cancel()
        }
      }
      const settled = await s.waitFor(results)
      assert.ok(started.length >= limit)
      if (!closed) assert.equal(started.length, failures.length)
      for (const [index, task] of started.entries()) {
        assert.equal(task.i, index)
        assert.equal(task.closed, false)
        assert.ok(task.active <= limit)
        if (failures[index]) assert.equal(settled[index].reason.message, 'task ' + index)
        else assert.equal(settled[index].value, index)
      }
      for (const result of settled.slice(started.length)) assert.deepEqual(result, {status: 'fulfilled', value: undefined})
      assert.deepEqual(queue.stats().background, {active: 0, waiting: 0, limit})
      assert.equal(round.pending.size, 0)
    } finally { queue.stop() }
  })

const suites = {sharing, refresh, background}
const [suite = 'all', runs = '100', rawSeed = '42', path] = process.argv.slice(2)
const numRuns = Number(runs), seed = Number(rawSeed)
assert(suite === 'all' || Object.hasOwn(suites, suite), 'Use all, sharing, refresh or background')
assert(!path || suite !== 'all', 'Replay one suite at a time')
assert(Number.isInteger(numRuns) && numRuns >= 1 && numRuns <= 10000, 'Use 1..10000 runs per suite')
assert(Number.isInteger(seed) && seed === (seed | 0), 'Use a signed 32-bit seed')
for (const [name, property] of Object.entries(suites)) {
  if (suite !== 'all' && suite !== name) continue
  const report = () => ({
    onAllRunsComplete({failed, counterexamplePath, numRuns: completed}) {
      if (!failed) console.log(`${name}: ${completed} passed (seed ${seed})`)
      else if (counterexamplePath != null) {
        console.error(`Replay: node src/test/scheduler/cache.js ${name} ${numRuns} ${seed} ${counterexamplePath}`)
      }
    }
  })
  // Force stale completions in both directions before exploring random schedules.
  const examples = name === 'refresh' ? [
    [false, true, fc.schedulerFor([2, 3, 1])], // start refresh, finish refresh, finish client
    [false, false, fc.schedulerFor([2, 1])] // finish client, finish refresh
  ] : []
  await fc.assert(property, {seed, numRuns, path, examples, plugins: [report]})
}
