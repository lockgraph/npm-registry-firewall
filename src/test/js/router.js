import {assert, testFactory} from '../test-utils.js'
import {createRouter} from '../../main/js/index.js'

const test = testFactory('router', import.meta)

test('matches mount boundaries and extracts scoped parameters on each request', async () => {
  const router = createRouter([
    ['GET', [/^\/(.+)\/(\d+)$/g, ['name', 'id']], (req, res) => { res.params = req.routeParams }]
  ], '/registry/')
  for (const sep of ['%2f', '%2F', '/']) {
    const res = {}
    await router({method: 'GET', url: '/registry/@org' + sep + 'pkg/42/'}, res)
    assert.deepEqual(res.params, {name: '@org/pkg', id: '42'})
  }
  let misses = 0
  await router({method: 'GET', url: '/registry2/pkg/42'}, {}, () => misses++)
  assert.equal(misses, 1)
})

test('dispatches once and skips unused routes', async () => {
  const calls = []
  const router = createRouter([
    (req, res, next) => { next(); next() },
    ['POST', () => calls.push('post')],
    ['ALL', '/pkg', () => calls.push('first')],
    () => calls.push('second')
  ])
  await router({method: 'GET', url: '/pkg/a'}, {})
  assert.deepEqual(calls, ['first'])
})

test('routes sync throws and async rejections to the error handler', async () => {
  for (const fail of [() => { throw Error('sync') }, async () => { throw Error('async') }]) {
    const calls = []
    const router = createRouter([
      fail,
      () => calls.push('unexpected'),
      (err, req, res, next) => calls.push(err.message)
    ])
    await router({method: 'GET', url: '/'}, {})
    assert.deepEqual(calls, [fail.constructor.name === 'AsyncFunction' ? 'async' : 'sync'])
  }
})

test('resets parameters and delivers a late error once after next()', async () => {
  const calls = []
  const router = createRouter([
    ['GET', [/^\/(.+)$/y, ['name']], (req, res, next) => {
      calls.push(req.routeParams.name)
      next()
      next(Error('late'))
      next(Error('duplicate'))
    }],
    req => calls.push(req.routeParams),
    (err, req, res, next) => calls.push(err.message),
    (err, req, res, next) => calls.push(err.message)
  ], '*')
  for (const name of ['a', 'b']) await router({method: 'GET', url: '/registry/' + name}, {})
  assert.deepEqual(calls, ['a', {}, 'late', 'b', {}, 'late'])
})

test('keeps parameters local to each match and skips disabled paths', async () => {
  const calls = []
  const router = createRouter([
    ['ALL', false, () => assert.fail('disabled route')],
    ['ALL', '/pkg', (req, res, next) => {
      calls.push(req.routeParams)
      req.routeParams.id = req.id
      next()
    }],
    ['GET', /^\/pkg$/, req => calls.push(req.routeParams)],
    req => calls.push(req.routeParams)
  ])
  for (const id of [1, 2]) await router({method: 'GET', url: '/pkg', id}, {})
  await router({method: 'GET', url: '/pkg2'}, {})
  assert.deepEqual(calls, [{id: 1}, {}, {id: 2}, {}, {}])
  assert.equal(new Set(calls).size, calls.length)
})
