import http from 'node:http'
import {Buffer} from 'node:buffer'
import {once} from 'node:events'
import {testFactory, assert} from '../test-utils.js'
import {createApp, request, runInCtx} from '../../main/js/index.js'
import {closeAgents, getAgent} from '../../main/js/http/agent.js'

const chunk = Buffer.alloc(32768, 0xab)

const test = testFactory('http', import.meta, async () => {
  let finish
  const server = http.createServer((req, res) => {
    if (req.url === '/-/stream') {
      finish = () => res.end(chunk)
      return res.write(chunk)
    }
    if (req.url === '/-/large') return res.end(chunk)
    if (req.url === '/-/small') return res.end('small')
    if (req.url === '/broken') return res.writeHead(200, {'content-encoding': 'gzip'}).end('bad gzip')
    if (req.url === '/loop') return res.writeHead(302, {location: '/loop'}).end('moved')
    if (req.url === '/missing') return res.writeHead(404).end('not found')
    if (req.url === '/redirect') return res.writeHead(302, {location: base + '/ok'}).end('moved')
    res.end('ok')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const agent = new http.Agent({keepAlive: true, maxSockets: 1})
  const app = createApp({server: {port: 0}, firewall: {'/r': {registry: base}}})
  await app.start()
  return {
    url: 'http://127.0.0.1:' + app.server.address().port + '/r/-/',
    finish: () => finish(),
    send: path => runInCtx({config: {agent}}, () => request({url: base + path, followRedirects: true})),
    async close() {
      await app.stop()
      agent.destroy()
      server.close()
    }
  }
})

test('releases the only connection after a 404 with a body', async ({send}) => {
  await assert.rejects(send('/missing'), {statusCode: 404})
  assert.equal((await send('/ok')).body, 'ok')
})

test('follows redirects with a body on a single connection', async ({send}) => {
  assert.equal((await send('/redirect')).body, 'ok')
})

test('isolates app pools and leaves supplied agents under caller control', () => {
  const options = {keepAlive: true}
  const first = {agent: options}
  const second = {agent: options}
  const pool = config => runInCtx({config}, () => getAgent(false))
  const a = pool(first)
  const b = pool(second)
  assert.notEqual(a, b)
  assert.equal(pool(first), a)
  const external = {agent: b}
  assert.equal(pool(external), b)
  closeAgents(external)
  closeAgents(first)
  assert.equal(a.keepAlive, false)
  assert.equal(b.keepAlive, true)
  closeAgents(second)
})

test('rejects broken compression and redirect loops without occupying the pool', async ({send}) => {
  await assert.rejects(send('/broken'))
  await assert.rejects(send('/loop'), /Too many redirects/)
  assert.equal((await send('/ok')).body, 'ok')
})

test.smoke('relays small and large payloads intact', async ({url}) => {
  assert.equal((await request({url: url + 'small'})).body, 'small')
  assert.deepEqual((await request({url: url + 'large'})).buffer, chunk)
})

test('delivers the first chunk before the registry finishes', async ({url, finish}) => {
  const [res] = await once(http.get(url + 'stream'), 'response')
  const chunks = []
  res.on('data', data => {
    chunks.push(data)
    if (chunks.length === 1) finish()
  })
  await once(res, 'end')
  assert.deepEqual(Buffer.concat(chunks), Buffer.concat([chunk, chunk]))
})
