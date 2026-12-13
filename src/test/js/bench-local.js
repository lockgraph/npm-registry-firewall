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
const mib = bytes => +(bytes / 1048576).toFixed(1)

// Fork a fresh proxy per case. Only the proxy contributes to CPU and memory figures.
async function serve(root, registry, mode, dir) {
  const {createApp} = await import(pathToFileURL(resolve(root, 'src/main/js/index.js')))
  const cache = {ttl: 1, dir, limit: 64 * 1024 * 1024}
  if (mode === 'hybrid') cache.memoryLimit = 1024 * 1024
  const app = createApp({
    server: {host, port: 0}, log: {level: 'error'}, cache, warmup: false,
    firewall: {'/r': {registry, rules: [{policy: 'deny', name: /^pkg/, version: '2.0.0'}]}}
  })
  await app.start()
  process.send(app.server.address().port)
  await once(process, 'message')
  global.gc()
  const start = process.cpuUsage()
  process.send('ready')
  await once(process, 'message')
  const {user, system} = process.cpuUsage(start)
  const peak = process.resourceUsage().maxRSS
  await app.stop()
  global.gc()
  const {rss, heapUsed} = process.memoryUsage()
  process.send({cpu: user + system, peakMB: mib(peak * 1024), rssMB: mib(rss), heapMB: mib(heapUsed)})
  process.disconnect()
}

async function measure(root, registry, path, count, check, gzip = false) {
  const headers = gzip ? {'accept-encoding': 'gzip'} : undefined
  const mode = process.argv.includes('--hybrid-cache') ? 'hybrid' : process.argv.includes('--file-cache') ? 'file' : 'memory'
  const dir = mode !== 'memory' && mkdtempSync(join(tmpdir(), 'nrf-bench-'))
  const child = fork(fileURLToPath(import.meta.url), [root, registry, mode, dir].filter(Boolean), {execArgv: ['--expose-gc']})
  const exited = once(child, 'exit').then(([code]) => { throw Error(`Proxy exited early (${code})`) })
  const receive = () => Promise.race([once(child, 'message'), exited])
  const agent = new http.Agent({keepAlive: true, maxSockets: concurrency})
  try {
    const [port] = await receive()
    let index = 0
    const get = collect => new Promise((resolve, reject) => {
      const target = path === '/r/pkg-*' ? '/r/pkg-' + String(index++ % 128).padStart(3, '0') : path
      http.get({host, path: target, port, agent, headers, timeout: 10000}, res => {
        let size = 0
        const data = []
        res.on('data', chunk => {
          size += chunk.length
          if (collect) data.push(chunk)
        })
        res.on('error', reject)
        res.on('end', () => res.statusCode === 200
          ? resolve(collect ? Buffer.concat(data) : size)
          : reject(new Error(`HTTP ${res.statusCode}`)))
      }).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')) })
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
    const [{cpu, ...memory}] = await receive()
    times.sort((a, b) => a - b)
    const percentile = p => +times[Math.ceil(count * p) - 1].toFixed(2)
    console.log(JSON.stringify({path, gzip, cache: mode, count, concurrency, rps, p95ms: percentile(.95), p99ms: percentile(.99),
      cpuUs: +(cpu / count).toFixed(1), ...memory}))
  } finally {
    agent.destroy()
    if (child.connected) child.kill()
    if (dir) rmSync(dir, {recursive: true, force: true})
  }
}

async function benchmark(root = '.') {
  const payload = Buffer.alloc(512 * 1024, 97)
  const server = http.createServer((req, res) => {
    const pkg = metadata.get(req.url)
    if (pkg) return res.writeHead(200, {'content-encoding': 'gzip'}).end(pkg)
    res.end(req.url === '/-/large' ? payload : 'ok')
  })
  server.listen(0, host)
  await once(server, 'listening')
  const registry = `http://${host}:${server.address().port}`
  const metadata = new Map()
  for (let i = -1; i < 128; i++) {
    const name = i < 0 ? 'pkg' : 'pkg-' + String(i).padStart(3, '0')
    const versions = {}
    for (const version of ['1.0.0', '2.0.0']) {
      versions[version] = {name, version, dist: {tarball: `${registry}/${name}/-/${name}-${version}.tgz`}}
    }
    metadata.set('/' + name, gzipSync(JSON.stringify({name, versions, time: {}, 'dist-tags': {latest: '2.0.0'}})))
  }
  const filtered = b => assert.deepEqual(Object.keys(JSON.parse(b).versions), ['1.0.0'])
  try {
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
