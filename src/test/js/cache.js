import {testFactory, objectContaining, assert, sleep} from '../test-utils.js'
import { createCache } from '../../main/js/cache.js'

const test = testFactory('cache', import.meta, () => {
  const cache = createCache({ttl: 1000, evictionTimeout: 200})
  return {cache, close: () => clearInterval(cache.timer)}
})

test('add, get and remove entry', ({cache}) => {
  cache.add('foo', 'bar', 1000)
  objectContaining(cache.store.get('foo'), {key: 'foo', value: 'bar', byteLength: 6})
  assert.equal(cache.get('foo'), 'bar')
  cache.del('foo')
  assert.equal(cache.get('foo'), null)
})

test('invalidate by ttl', async ({cache}) => {
  cache.add('baz', 'quz', 100)
  assert.equal(cache.get('baz'), 'quz')
  await sleep(400)
  assert.equal(cache.get('baz'), null)
})
