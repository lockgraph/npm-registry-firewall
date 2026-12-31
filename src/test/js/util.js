import {testFactory, assert} from '../test-utils.js'
import {flatten, expand, makeDeferred, time, tryQueue} from '../../main/js/util.js'
import {createLogger, log} from '../../main/js/logger.js'

const test = testFactory('util', import.meta)

test('keeps log fields separate within one millisecond and follows clock changes', () => {
  const {now} = Date, {info} = console
  const lines = []
  let ms = 1000
  try {
    Date.now = () => ms
    console.info = line => lines.push(JSON.parse(line))
    for (const traceId of ['a', 'b']) log({logExtra: {traceId}}, 'info', 'GET', '/' + traceId)
    const logger = createLogger({extra: {scope: 'app', traceId: 'default'}})
    for (ms of [1001, 999]) log({logger, logExtra: {traceId: 'c'}}, 'info', {ms})
  } finally {
    Date.now = now
    console.info = info
  }
  assert.deepEqual(lines.map(row => row.timestamp), [1000, 1000, 1001, 999].map(t => new Date(t).toISOString()))
  assert.deepEqual(lines.map(row => row.traceId), ['a', 'b', 'c', 'c'])
  assert.deepEqual(lines.map(row => row.message), ['GET /a', 'GET /b', '{"ms":1001}', '{"ms":999}'])
  assert.equal(lines[2].scope, 'app')
})

test('gives custom log formatters their own copy of request fields', () => {
  const logExtra = {traceId: 'original'}
  const logger = createLogger({formatter: ({extra}) => {
    extra.traceId = 'edited'
    return extra.traceId
  }})
  const {info} = console
  try {
    console.info = line => assert.equal(line, 'edited')
    log({logger, logExtra}, 'info', 'test')
  } finally { console.info = info }
  assert.equal(logExtra.traceId, 'original')
})

test('skips disabled timers and reports both outcomes to a custom logger', async () => {
  const task = Promise.resolve(42)
  assert.equal(time({}, () => task, 'gzip'), task)
  const messages = []
  const ctx = {config: {log: {level: 'error'}}, logger: {debug: msg => messages.push(msg)}}
  assert.equal(await time(ctx, () => task, 'gzip'), 42)
  await assert.rejects(time(ctx, async () => { throw Error('failed') }, 'unzip'), /failed/)
  assert.match(messages[0], /^gzip took \d+ms$/)
  assert.match(messages[1], /^unzip took \d+ms$/)
})

test('flatten', () => {
  const obj = {
    foo: 'bar',
    baz: [{a: 'a'}, {b: {c: 'd'}}, 1]
  }
  assert.deepEqual(flatten(obj), {
    'foo': 'bar',
    'baz.0.a': 'a',
    'baz.1.b.c': 'd',
    'baz.2': 1
  })
})

test('expand', () => {
  assert.deepEqual(expand({
    'foo': 'bar',
    'baz.0.a': 'a',
    'baz.1.b.c': 'd',
    'baz.2': 1
  }), {
    foo: 'bar',
    baz: [{a: 'a'}, {b: {c: 'd'}}, 1]
  })
})

test('preserves registry priority without waiting for lower-priority results', async () => {
  const first = makeDeferred()
  const last = makeDeferred()
  const started = []
  const result = tryQueue(i => {
    started.push(i)
    return [first.promise, 'second', last.promise][i]
  }, [0], [1], [2])
  assert.deepEqual(started, [0, 1, 2])
  first.resolve('first')
  assert.equal(await result, 'first')
  last.reject(Error('late failure'))
  await assert.rejects(tryQueue(i => Promise.reject(Error(i)), ['first'], ['second']), /first/)
})

test('tryQueue', async() => {
  const fn = async (i) => {
    if (i === 0) { throw new Error('broken') }
    return i
  }

  assert.equal(await tryQueue(fn, [0], [0], [3]), 3)

  try {
    await tryQueue(fn, [0])
  } catch (err) {
    assert.equal(err.message, 'broken')
  }
})
