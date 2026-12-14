import http from 'node:http'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {performance} from 'node:perf_hooks'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {gzipSync, gunzipSync} from 'node:zlib'
import assert from 'node:assert'

const host = '127.0.0.1'
const concurrency = 32
const filter = process.argv.includes('--filter')
const audit = process.argv.includes('--audit')
const bulk = process.argv.includes('--bulk')
const cold = process.argv.includes('--cold')
const prefetch = process.argv.includes('--prefetch')
const many = process.argv.includes('--many')
const policy = process.argv.includes('--policy')
const memory = process.argv.includes('--memory')
const transport = process.argv.includes('--uws') ? 'uws' : 'node'
const mib = bytes => +(bytes / 1048576).toFixed(1)
const snapshot = () => {
  const {rss, heapUsed, external, arrayBuffers} = process.memoryUsage()
  return {rssMB: mib(rss), heapMB: mib(heapUsed), externalMB: mib(external), buffersMB: mib(arrayBuffers)}
}

// Fork a fresh proxy per case. Only the proxy contributes to CPU and memory figures.
async function serve(root, registry, mode, dir) {
  const entry = process.argv.includes('--core') ? 'core.js' : 'index.js'
  const {createApp} = await import(pathToFileURL(resolve(root, 'src/main/js', entry)))
  const cache = {ttl: 1, dir: dir || undefined, limit: 64 * 1024 * 1024}
  if (mode === 'hybrid') cache.memoryLimit = 1024 * 1024
  const rule = audit ? {plugin: [['npm-registry-firewall/audit', {critical: 'deny'}]]} : filter
    ? {policy: 'deny', filter: ({entry}) => entry.version !== '1.0.0'}
    : {policy: 'deny', name: /^pkg/, version: many || bulk || cold ? '>=2' : '2.0.0'}
  const app = createApp({
    server: {host, port: 0, transport}, log: {level: 'error'}, cache: cold ? false : cache, warmup: prefetch,
    firewall: {'/r': {registry, rules: [rule]}}
  })
  await app.start()
  process.send(app.server.address().port)
  await once(process, 'message')
  global.gc()
  const samples = []
  const timer = memory && setInterval(() => samples.push(snapshot()), 500)
  const start = process.cpuUsage()
  process.send('ready')
  await once(process, 'message')
  const {user, system} = process.cpuUsage(start)
  if (timer) clearInterval(timer)
  const peak = process.resourceUsage().maxRSS
  await app.stop()
  global.gc()
  if (memory) {
    await new Promise(resolve => setTimeout(resolve, 1000))
    global.gc()
  }
  process.send({cpu: user + system, peakMB: mib(peak * 1024), ...snapshot(), samples: memory ? samples : undefined})
  process.disconnect()
}

async function measure(root, registry, path, count, check, gzip = false, post) {
  const headers = gzip ? {'accept-encoding': 'gzip'} : undefined
  const mode = process.argv.includes('--hybrid-cache') ? 'hybrid' : process.argv.includes('--file-cache') ? 'file' : 'memory'
  const dir = mode !== 'memory' && mkdtempSync(join(tmpdir(), 'nrf-bench-'))
  const args = [root, registry, mode, dir || '', ...process.argv.slice(2).filter(arg => arg.startsWith('--'))]
  const child = fork(fileURLToPath(import.meta.url), args, {execArgv: ['--expose-gc']})
  const exited = once(child, 'exit').then(([code]) => { throw Error(`Proxy exited early (${code})`) })
  const receive = () => Promise.race([once(child, 'message'), exited])
  const agent = new http.Agent({keepAlive: true, maxSockets: concurrency})
  const redirect = path.endsWith('.tgz') && registry + path.slice('/r'.length)
  try {
    const [port] = await receive()
    let index = 0
    const get = collect => new Promise((resolve, reject) => {
      const target = path === '/r/pkg-*' ? '/r/pkg-' + String(index++ % 128).padStart(3, '0') : path
      http.request({host, path: target, port, agent, headers, method: post ? 'POST' : 'GET', timeout: 10000}, res => {
        let size = 0
        const data = []
        res.on('data', chunk => {
          size += chunk.length
          if (collect) data.push(chunk)
        })
        res.on('error', reject)
        res.on('end', () => (redirect ? res.statusCode === 302 && res.headers.location === redirect : res.statusCode === 200)
          ? resolve(collect ? Buffer.concat(data) : size)
          : reject(new Error(`HTTP ${res.statusCode}`)))
      }).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')) }).end(post)
    })
    const body = await get(true)
    check(gzip ? gunzipSync(body) : body)
    const load = async n => {
      let i = 0
      const times = []
      await Promise.all(Array.from({length: concurrency}, async () => {
        while (i++ < n) {
          const t = performance.now()
          assert.equal(await get(false), body.length)
          times.push(performance.now() - t)
        }
      }))
      return times
    }
    await load(count / 4)
    child.send('start')
    await receive()
    const start = performance.now()
    const times = await load(count)
    const rps = Math.round(count * 1000 / (performance.now() - start))
    child.send('stop')
    const [{cpu, ...usage}] = await receive()
    times.sort((a, b) => a - b)
    const percentile = p => +times[Math.ceil(count * p) - 1].toFixed(2)
    console.log(JSON.stringify({transport, path, gzip, filter, audit, many, prefetch, cache: cold ? 'off' : mode, count, concurrency, rps, p95ms: percentile(.95), p99ms: percentile(.99),
      cpuUs: +(cpu / count).toFixed(1), ...usage}))
  } finally {
    agent.destroy()
    if (child.connected) child.kill()
    if (dir) rmSync(dir, {recursive: true, force: true})
  }
}

async function benchmark(root = '.') {
  const payload = Buffer.alloc(512 * 1024, 97)
  const advisories = gzipSync(JSON.stringify({pkg: [{severity: 'critical', vulnerable_versions: '>=2'}]}))
  const server = http.createServer((req, res) => {
    if (audit && req.url === '/-/npm/v1/security/advisories/bulk') {
      req.resume()
      return res.writeHead(200, {'content-encoding': 'gzip'}).end(advisories)
    }
    const pkg = metadata.get(req.url)
    if (pkg) return res.writeHead(200, {'content-encoding': 'gzip'}).end(pkg)
    res.end(req.url === '/-/large' ? payload : 'ok')
  })
  server.listen(0, host)
  await once(server, 'listening')
  const registry = `http://${host}:${server.address().port}`
  const metadata = new Map()
  const length = bulk ? 64 : many ? 256 : filter || policy || audit || cold ? 64 : 2
  const releases = Array.from({length}, (_, i) => (i + 1) + '.0.0')
  for (let i = -1; i < 128; i++) {
    const name = i < 0 ? 'pkg' : 'pkg-' + String(i).padStart(3, '0')
    const versions = {}
    for (const version of releases) {
      versions[version] = {name, version, dist: {tarball: `${registry}/${name}/-/${name}-${version}.tgz`}}
    }
    if (prefetch && name === 'pkg') {
      versions['1.0.0'].dependencies = Object.fromEntries(Array.from({length: 96}, (_, i) =>
        ['pkg-' + String(i).padStart(3, '0'), '*']))
    }
    metadata.set('/' + name, gzipSync(JSON.stringify({name, versions, time: {}, 'dist-tags': {latest: '2.0.0'}})))
  }
  const filtered = b => assert.deepEqual(Object.keys(JSON.parse(b).versions), ['1.0.0'])
  try {
    if (bulk) {
      const entries = releases.map((v, i) => many && !audit ? 'pkg-' + String(i).padStart(3, '0') + '@' + v : 'pkg@' + v)
      const expected = Object.fromEntries(entries.slice(1).map(key => [key, 'deny']))
      return await measure(root, registry, '/r/_check/bulk', audit ? 512 : 4096,
        b => assert.deepEqual(JSON.parse(b), expected), false, JSON.stringify(entries))
    }
    if (cold) return await measure(root, registry, '/r/pkg-*', 2048, filtered)
    if (prefetch) return await measure(root, registry, '/r/pkg', 24576, filtered)
    if (memory) return await measure(root, registry, '/r/-/large', 12 * 1024, b => assert.ok(b.equals(payload)))
    if (policy) {
      await measure(root, registry, '/r/pkg/-/pkg-1.0.0.tgz', 12800, b => assert.equal(b.length, 0))
      await measure(root, registry, '/r/_check/pkg/2.0.0', 12800, b => assert.deepEqual(JSON.parse(b), {'pkg@2.0.0': 'deny'}))
      return
    }
    if (many || filter || audit) {
      await measure(root, registry, '/r/pkg', 3200, filtered)
      if (many) await measure(root, registry, '/r/pkg-*', 1600, filtered)
      return
    }
    await measure(root, registry, '/healthcheck', 48000, b => assert.equal(JSON.parse(b).status, 'OK'))
    await measure(root, registry, '/r/pkg', 12800, filtered)
    await measure(root, registry, '/r/pkg', 12800, filtered, true)
    await measure(root, registry, '/r/pkg-*', 12800, filtered)
    await measure(root, registry, '/r/-/small', 16000, b => assert.equal(String(b), 'ok'))
    await measure(root, registry, '/r/-/large', 1024, b => assert.ok(b.equals(payload)))
  } finally {
    server.close()
  }
}

if (process.send) await serve(...process.argv.slice(2))
else await benchmark(process.argv.slice(2).find(arg => !arg.startsWith('--')))
