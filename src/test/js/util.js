import {testFactory, assert} from '../test-utils.js'
import {flatten, expand, makeDeferred, tryQueue} from '../../main/js/util.js'

const test = testFactory('util', import.meta)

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
