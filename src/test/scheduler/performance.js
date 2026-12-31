import {assert, testFactory} from '../test-utils.js'
import {createSlots, createTuning, defaults, performanceOptions} from '../../main/js/performance.js'

const test = testFactory('resource limits', import.meta)

test('enforces the documented bounds and keeps defaults immutable', () => {
  const zeroAllowed = new Set([
    'versionCacheSize', 'rangeCacheSize', 'packumentMaxBytes', 'packumentMaxDecodedBytes',
    'packumentBudgetBytes', 'proxyBufferBytes', 'inflateMaxChunkBytes', 'inflateConcurrency',
    'inflateSmallBytes', 'inflateSmallSlots', 'inflateQueueSize', 'inflateQueueBytes',
    'bulkMaxBytes', 'auditBatchDelay', 'backgroundConcurrency'
  ])
  assert.equal(performanceOptions(), defaults)
  assert.deepEqual(performanceOptions({}), defaults)
  assert.ok(Object.isFrozen(defaults))
  assert.equal(defaults.packumentMaxBytes, 67108864)
  assert.equal(defaults.packumentMaxDecodedBytes, 134217728)
  assert.equal(defaults.auditMaxBytes, 8388608)
  assert.equal(defaults.proxyMaxBytes, 536870912)
  assert.equal(defaults.inflateMaxChunkBytes, 262144)
  assert.equal(defaults.inflateQueueBytes, 16777216)
  assert.equal(defaults.proxyBufferBytes, 16384)
  assert.equal(defaults.bulkMaxBytes, 1048576)
  for (const key of Object.keys(defaults)) {
    const min = key === 'gzipLevel' ? -1 : zeroAllowed.has(key) ? 0 : 1
    const max = key === 'gzipLevel' ? 9 : 2147483647
    for (const value of [min, max]) {
      const options = performanceOptions({[key]: value})
      assert.equal(options[key], value)
      assert.ok(Object.isFrozen(options))
    }
    for (const value of [min - 1, max + 1, 1.5, '2', NaN]) {
      assert.throws(() => performanceOptions({[key]: value}), {name: 'TypeError', message: 'Invalid performance.' + key})
    }
  }
  for (const value of [null, [], 1]) assert.throws(() => performanceOptions(value), /Expected performance options/)
  assert.throws(() => performanceOptions({unknown: 1}), /Invalid performance.unknown/)
})

test('release notifies only at the target, then grants the first vacant slot', () => {
  const started = [], targets = []
  const slots = createSlots(0, new Set(['next']), job => started.push(job))
  for (let i = 0; i < 3; i++) slots.take()
  slots.limit = 1
  slots.onTarget = () => targets.push(slots.active)
  slots.release()
  slots.release()
  assert.deepEqual(targets, [1])
  assert.deepEqual(started, [])
  slots.release()
  assert.deepEqual(started, ['next'])
  assert.equal(slots.active, 1)
  slots.release()
  assert.deepEqual(targets, [1])
})

test('reserves slots before waking the preferred jobs and drains the rest without a limit', () => {
  const waiting = new Set(['a', 'b', 'c'])
  const started = []
  const slots = createSlots(1, waiting, job => {
    assert.ok(!waiting.has(job))
    started.push([job, slots.active])
  }, () => waiting.has('c') ? ['c'] : waiting)
  slots.drain()
  assert.deepEqual(started, [['c', 1]])
  assert.equal(slots.take(), false)
  slots.limit = 0
  slots.drain()
  assert.deepEqual(started, [['c', 1], ['a', 2], ['b', 3]])
  for (const _ of started) slots.release()
  assert.equal(slots.active, 0)
})

const fixture = (inflateConcurrency = 2) => {
  const events = [], started = [], waiting = new Set()
  const background = createSlots(2, waiting, job => started.push(job))
  const audit = createSlots(2, new Set(), assert.fail)
  const inflate = inflateConcurrency && createSlots(inflateConcurrency, new Set(), assert.fail)
  const app = {
    config: {performance: performanceOptions({backgroundConcurrency: 2, auditConcurrency: 2, inflateConcurrency})},
    logger: {info: (...args) => events.push(args)},
    auditQueue: {slots: audit},
    inflater: inflate ? {slots: inflate} : undefined
  }
  const tuning = createTuning(app, {slots: background})
  return {app, tuning, background, audit, inflate, events, waiting, started}
}

test('invalid live updates are atomic and no-op updates keep their revision', () => {
  for (const initial of [0, 2]) {
    const {app, tuning, audit, events} = fixture(initial)
    const before = app.config.performance
    assert.throws(() => tuning.update(null), /Expected concurrency options/)
    for (const invalid of [{auditQueueSize: 1}, {inflateConcurrency: initial ? 0 : 1}]) {
      assert.throws(() => tuning.update({auditConcurrency: 4, ...invalid}), /Cannot tune .* live/)
    }
    assert.equal(app.config.performance, before)
    assert.equal(audit.limit, 2)
    assert.deepEqual(tuning.update({auditConcurrency: 2}), {revision: 0, transitioning: false})
    assert.deepEqual(events, [])
    tuning.stop()
  }
})

test('settles only after the last pool reaches its new limit and wakes queued work on growth', () => {
  const {app, tuning, background, audit, inflate, events, waiting, started} = fixture()
  for (const pool of [background, audit, inflate]) {
    assert.ok(pool.take())
    assert.ok(pool.take())
  }
  waiting.add('next')
  const patch = {backgroundConcurrency: 1, auditConcurrency: 1, inflateConcurrency: 1}
  const status = tuning.update(patch)
  assert.deepEqual(status, {revision: 1, transitioning: true})
  assert.deepEqual(events, [['Concurrency updated', {...status, ...patch}]])
  assert.equal(app.config.performance.auditConcurrency, 1)
  assert.equal(inflate.limit, 1)
  background.release()
  audit.release()
  assert.deepEqual(started, [])
  assert.deepEqual(tuning.update({}), status)
  inflate.release()
  assert.deepEqual(tuning.update({}), {revision: 1, transitioning: false})
  assert.equal(status.transitioning, true)
  assert.deepEqual(events[1], ['Concurrency settled', 1])
  assert.deepEqual(tuning.update({backgroundConcurrency: 2}), {revision: 2, transitioning: false})
  assert.deepEqual(started, ['next'])
  assert.equal(audit.limit, 1)
  tuning.stop()
})

test('new targets supersede a transition and shutdown detaches settlement callbacks', () => {
  const {tuning, background, events} = fixture(0)
  background.take()
  background.take()
  assert.equal(tuning.update({backgroundConcurrency: 1}).transitioning, true)
  assert.deepEqual(tuning.update({backgroundConcurrency: 0}), {revision: 2, transitioning: false})
  assert.equal(tuning.update({backgroundConcurrency: 1}).transitioning, true)
  tuning.stop()
  background.release()
  background.release()
  assert.equal(events.length, 3)
})
