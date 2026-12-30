// node src/test/k6/run.js [requests per second] [seconds] [optional p99 budget in ms]
import {strict as assert} from 'node:assert'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {createApp} from '../../main/js/core.js'
import {createRegistry} from '../fixtures/registry.js'

const [rate = 200, seconds = 10, p99] = process.argv.slice(2).map(Number)
assert(Number.isInteger(rate) && rate >= 1 && rate <= 10000, 'Use 1..10000 requests/s')
assert(Number.isInteger(seconds) && seconds >= 1 && seconds <= 300, 'Use 1..300 seconds')
assert(rate * seconds >= 5, 'Allow at least one request per operation')
assert(p99 === undefined || Number.isFinite(p99) && p99 > 0, 'Use a positive p99 budget in ms')

const memory = () => {
  const {rss, heapUsed} = process.memoryUsage()
  return {rss, heapUsed}
}

async function load(port, registry) {
  const script = fileURLToPath(new URL('./scenario.js', import.meta.url))
  const child = spawn('k6', ['run', '--quiet', '--no-color', '--no-usage-report', script], {
    stdio: 'inherit',
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot,
      PORT: port, REGISTRY: registry, RATE: rate, SECONDS: seconds, P99_MS: p99
    }
  })
  const stop = () => child.kill('SIGTERM')
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const timer = setTimeout(() => child.kill('SIGKILL'), (seconds + 20) * 1000)
  try {
    const [code] = await once(child, 'close')
    process.exitCode = code ?? 1
  } finally {
    clearTimeout(timer)
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

const fixture = await createRegistry()
// A denied archive is part of the workload. Keep unexpected errors visible.
const logger = {
  debug() {}, info() {}, warn() {},
  error(...args) {
    if (args[0] !== 'HTTP' || args[1] !== 403) console.error(...args)
  }
}
let app
try {
  const rules = [
    {deny: {name: 'eventsource@1.1.0'}},
    {allow: {name: 'eventsource@1.1.1'}},
    {warn: {org: '@antongolub'}}
  ]
  app = createApp({
    server: {host: '127.0.0.1', port: 0, metrics: null},
    firewall: {'/npm': {registry: fixture.registry, rules}},
    cache: {ttl: 10, limit: 1024 * 1024}, prefetch: false
  }, {logger})
  await app.start()
  const cpu = process.cpuUsage()
  await load(app.server.address().port, fixture.registry)
  console.log(JSON.stringify({process: 'proxy + fixture', cpuMicros: process.cpuUsage(cpu), loadEnd: memory()}))
} finally {
  try { await app?.stop() } finally { await fixture.close() }
}
await new Promise(resolve => setTimeout(resolve, 500))
console.log(JSON.stringify({stopped: true, idleMs: 500, ...memory(), resources: process.getActiveResourcesInfo?.()}))
