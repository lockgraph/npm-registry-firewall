import {assert, testFactory} from '../test-utils.js'
import {createWarmupQueue} from '../../main/js/firewall/warmup.js'
import {getCtx, runInCtx} from '../../main/js/als.js'
import {makeDeferred} from '../../main/js/util.js'

const test = testFactory('warmup', import.meta)

test('bounds queued work, skips duplicates and releases slots on failure', async () => {
  const queue = createWarmupQueue(1, 2)
  const gate = makeDeferred()
  const done = makeDeferred()
  const events = []
  const duplicate = () => events.push('duplicate')
  const logger = {warn: () => events.push('failure')}

  runInCtx({logger}, () => {
    queue.add('a', () => gate.promise)
    queue.add('a', duplicate)
    queue.add('b', () => events.push('b'))
    queue.add('b', duplicate)
  })
  runInCtx({id: 'c'}, () => {
    assert.ok(queue.add('c', () => {
      events.push(getCtx().id)
      done.resolve()
    }))
  })
  assert.equal(queue.add('overflow', duplicate), false)
  assert.deepEqual(events, [])
  gate.reject(new Error('registry unavailable'))
  await done.promise
  assert.deepEqual(events, ['failure', 'b', 'c'])
})

test('drops queued work and rejects new work after stop', async () => {
  const queue = createWarmupQueue(1)
  const gate = makeDeferred()
  let started = 0
  queue.add('a', () => gate.promise)
  queue.add('b', () => started++)
  queue.stop()
  gate.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(started, 0)
  assert.equal(queue.add('c', () => started++), false)
})
