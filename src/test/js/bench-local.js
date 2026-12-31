import http from 'node:http'
import {createHash} from 'node:crypto'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {getHeapStatistics} from 'node:v8'
import {performance} from 'node:perf_hooks'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {gzipSync, gunzipSync} from 'node:zlib'
import assert from 'node:assert'
import {ciProfile, defaultLanes} from './bench-ci.js'
import {defaults} from '../../main/js/performance.js'

const host = '127.0.0.1'
const option = name => process.argv.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3)
const number = (name, fallback, min = 1) => {
  const value = Number(option(name) ?? fallback)
  assert(Number.isSafeInteger(value) && value >= min, 'Invalid --' + name)
  return value
}
const jobs = process.argv.includes('--ci') ? number('jobs', 32) : 0
const concurrency = number('concurrency', jobs ? jobs * defaultLanes : 32)
const rounds = number('rounds', 1)
const packages = number('packages', jobs ? 4096 : 128)
const cacheMB = number('cache-mb', 64)
const literal = process.argv.includes('--literal')
const ruleCount = number('rules', literal ? packages : jobs ? 32 : 1)
const names = number('names', 0, 0)
const routeToken = process.argv.includes('--route-token')
const bytes = number('bytes', 0, 0)
const dependencies = number('dependencies', Math.min(jobs ? 1000 : 96, packages), jobs ? 1 : 0)
assert(dependencies <= packages, '--dependencies exceeds --packages')
const regex = process.argv.includes('--regex')
const scopes = process.argv.includes('--scopes')
const pkgName = i => (scopes ? '@bench/pkg-' : 'pkg-') + String(i % packages).padStart(String(packages - 1).length, '0')
const filter = process.argv.includes('--filter')
const audit = process.argv.includes('--audit')
const info = process.argv.includes('--info')
const bulk = process.argv.includes('--bulk')
const many = process.argv.includes('--many')
const slowEvery = number('slow-every', 0, 0)
const slowMs = number('slow-ms', 10)
const bulkBytes = number('bulk-bytes', 0, 0)
const bulkRepeat = number('bulk-repeat', 1)
assert(bulk || bulkRepeat === 1, 'Use --bulk-repeat with --bulk')
const tags = process.argv.includes('--tags')
const mixed = tags || process.argv.includes('--mixed')
const latest = mixed || process.argv.includes('--latest')
const dated = process.argv.includes('--dated')
const license = option('license')
const publisher = process.argv.includes('--publisher')
assert(license === undefined || license === 'mit' || license === 'osi', 'Use --license=mit or --license=osi')
assert(!(license || publisher) || !(filter || audit), 'License and publisher checks require standard rules')
const integrity = !!jobs || process.argv.includes('--integrity')
const diverse = process.argv.includes('--diverse')
const mirrors = process.argv.includes('--mirrors')
const ranges = process.argv.includes('--ranges')
const sameName = process.argv.includes('--same-name')
const rotateVersions = process.argv.includes('--rotate-versions')
const policy = rotateVersions || process.argv.includes('--policy')
const denied = process.argv.includes('--denied')
assert(!denied || ![bulk, policy, filter, audit, latest, process.argv.includes('--gzip')].some(Boolean),
  'Use --denied with standard metadata rules and plain responses')
assert(!regex || !ranges && (names || scopes && ruleCount > 1), 'Use --regex with --names or --scopes --rules=2 or more, without --ranges')
assert(!scopes || ![audit, filter, names, ranges, bulk, policy].some(Boolean), 'Use --scopes with standard metadata rules')
assert(!names || !(audit || filter || latest || diverse || bulk), 'Use --names with fixed releases and standard rules')
assert(!ranges || names || ruleCount > 1, 'Use --ranges with --names or --rules=2 or more')
assert(!sameName || ranges && names > 1, 'Use --same-name with --ranges --names=2 or more')
assert(!mirrors || !bulk, 'Use --mirrors with package metadata')
assert(!policy || !(mirrors || diverse || latest || bulk), 'Use --policy with fixed releases and one registry')
const rotating = [names, scopes, ranges, mirrors, latest, diverse, dated].some(Boolean)
const cold = rotateVersions || rotating || process.argv.includes('--cold')
assert(!literal || cold && ruleCount >= packages && !(names || ranges || scopes || filter || audit || bulk && !many),
  'Use --literal with --cold, one standard rule per package or more, and --many for bulk')
const identity = process.argv.includes('--identity')
let registryReads = 0, registryBytes = 0
const prefetch = process.argv.includes('--prefetch')
const memory = process.argv.includes('--memory')
const sustained = process.argv.includes('--sustained')
const idleMs = number('idle', memory || rounds > 1 ? 1000 : 0, 0)
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const length = number('versions', latest ? 512 : bulk ? 64 : many || jobs ? 256 : filter || policy || audit || cold ? 64 : 2, 2)
assert(!jobs || ![rotating, filter, audit, policy, denied, bulk, many, prefetch, license, publisher,
  option('requests') !== undefined, process.argv.includes('--gzip')].some(Boolean), 'Use --ci separately from other scenarios')
assert(jobs || option('jobs') === undefined, 'Use --jobs with --ci')
const interleave = process.argv.includes('--interleave')
assert(jobs || !interleave, 'Use --interleave with --ci')
const firstWave = process.argv.includes('--first-wave')
assert(jobs || !firstWave, 'Use --first-wave with --ci')
const ci = jobs && ciProfile({jobs, concurrency, dependencies, packages, versions: length, pkgName, interleave,
  shared: number('shared-percent', 60, 0), tailVersions: number('tail-versions', 32, 2)})
assert(!(latest || diverse || dated) || !(bulk || filter || audit), 'Use standard rules for --latest, --diverse and --dated')
const transport = process.argv.includes('--uws') ? 'uws' : 'node'
const batches = audit && cold ? {auditRequests: 0, maxBatchSize: 0} : undefined
const mib = bytes => +(bytes / 1048576).toFixed(1)
const snapshot = (includeResources = false) => {
  const {rss, heapUsed, heapTotal, external, arrayBuffers} = process.memoryUsage()
  const usage = {rssMB: mib(rss), heapMB: mib(heapUsed), heapTotalMB: mib(heapTotal), externalMB: mib(external), buffersMB: mib(arrayBuffers)}
  if (includeResources && process.getActiveResourcesInfo) {
    const resources = Object.create(null)
    for (const type of process.getActiveResourcesInfo()) resources[type] = (resources[type] || 0) + 1
    usage.resources = resources
  }
  return usage
}

const absentOrgs = i => regex ? [new RegExp('^absent-' + i), /^@other/] : ['absent-' + i, '@other-' + i]

function absentRule(_, i) {
  if (ranges) return {policy: 'deny', version: '^' + (length + i + 1) + '.0.0'}
  if (scopes) return {policy: 'deny', org: absentOrgs(i)}
  return {policy: 'deny', name: ['absent-' + i, '@org/other-' + i], version: '^1.0.0'}
}

const deniedVersion = ci ? '1.0.0' : denied ? '*' : latest ? length + (diverse ? '.x' : '.0.0')
  : length > 2 || many || bulk || cold ? '>=2' : '2.0.0'

function makeRules() {
  const rule = audit ? {plugin: [['npm-registry-firewall/audit', {critical: 'deny'}]]} : filter
    ? {policy: 'deny', filter: ({entry}) => entry.version !== '1.0.0'}
    : {policy: 'deny', name: scopes ? '@bench/*' : /^pkg/, version: deniedVersion}
  if (dated) rule.dateRange = ['2020-01-01', '9999-12-31']
  if (license) rule.license = license
  if (publisher) rule.username = 'ci'
  if (literal) return Array.from({length: ruleCount}, (_, i) => ({...rule, name: pkgName(i)}))
  if (names) {
    rule.name = [...Array.from({length: names - 1}, (_, i) => 'absent-' + i), 'pkg*']
    if (regex) rule.name = rule.name.map(name => new RegExp('^' + name.replace('*', '.+')))
    if (ranges) {
      rule.name = rule.name.map((name, i) => sameName && i < names - 1
        ? `pkg*@${i + 1}.1.0` : name + '@' + deniedVersion)
      delete rule.version
    }
  }
  const rules = Array.from({length: ruleCount - 1}, absentRule)
  rules.push(rule)
  return rules
}

function proxyConfig(registry, mode, dir) {
  const cache = {ttl: 1, dir: dir || undefined, limit: cacheMB * 1024 * 1024}
  if (mode === 'hybrid') cache.memoryLimit = 1024 * 1024
  const config = option('config')
  const performance = config && JSON.parse(readFileSync(config, 'utf8')).performance
  assert(!config || performance?.constructor === Object, '--config must contain a performance object')
  const route = {registry, rules: makeRules(), token: routeToken ? 'benchmark' : undefined}
  const pair = [registry, registry + '/mirror']
  return {
    packumentEncoding: identity ? 'identity' : 'gzip',
    performance,
    server: {host, port: 0, transport}, log: {level: info ? 'info' : 'error'}, cache: cold ? false : cache, warmup: prefetch,
    firewall: mirrors ? {'/r': {...route, registry: pair}, '/s': {...route, registry: pair.slice().reverse()}} : {'/r': route}
  }
}

// Reading page tables can be expensive. Keep it outside the traffic window.
const checkpoint = () => {
  const usage = snapshot(memory)
  if (!memory) return usage
  const heap = getHeapStatistics()
  usage.heapPhysicalMB = mib(heap.total_physical_size)
  usage.heapLimitMB = mib(heap.heap_size_limit)
  if (process.platform !== 'linux') return usage
  let rollup
  try { rollup = readFileSync('/proc/self/smaps_rollup', 'utf8') }
  catch { return usage } // procfs can be restricted in containers.
  for (const [, key, kb] of rollup.matchAll(/^(Pss|Anonymous|Swap):\s+(\d+)/gm)) {
    usage[key.toLowerCase() + 'MB'] = mib(Number(kb) * 1024)
  }
  return usage
}

// Give native buffers a turn to finalize before checking what the live app retains.
const retained = async (delay = 0) => {
  global.gc()
  if (memory || idleMs) {
    await pause(delay)
    global.gc()
  }
  return checkpoint()
}

// Fork a fresh proxy per case. Only the proxy contributes to CPU and memory figures.
async function serve(root, registry, mode, dir) {
  const entry = process.argv.includes('--core') ? 'core.js' : 'index.js'
  const {createApp} = await import(pathToFileURL(resolve(root, 'src/main/js', entry)))
  const app = createApp(proxyConfig(registry, mode, dir))
  await app.start()
  process.send(app.server.address().port)
  await once(process, 'message')
  const warm = memory && sustained ? await retained() : undefined
  if (!warm) global.gc()
  for (let round = 1; round <= rounds; round++) {
    const samples = memory ? [] : undefined
    const timer = memory && setInterval(() => samples.push(snapshot()), 500)
    const allocated = getHeapStatistics().total_allocated_bytes
    const start = process.cpuUsage()
    process.send('ready')
    await once(process, 'message')
    const {user, system} = process.cpuUsage(start)
    if (timer) clearInterval(timer)
    const allocatedBytes = allocated === undefined ? undefined : getHeapStatistics().total_allocated_bytes - allocated
    const busy = snapshot()
    const last = round === rounds
    // Measure the idle service before shutdown or forced collection can release memory.
    let idle, live
    if (sustained && last) {
      await pause(idleMs)
      idle = checkpoint()
      if (memory) live = await retained()
    }
    if (last) await app.stop()
    const after = sustained && !last ? snapshot(memory) : await retained(sustained ? 0 : idleMs)
    const peakMB = mib(process.resourceUsage().maxRSS * 1024)
    process.send({round, idleMs, sustained, stopped: last, busy, idle, live, warm: last ? warm : undefined,
      proxyPid: memory ? process.pid : undefined, allocatedBytes, cpu: user + system,
      peakMB, ...after, performance: app.config.performance, samples})
    if (!last) await once(process, 'message')
  }
  process.disconnect()
}

// Cycle through packages before advancing to the next denied release.
const versionPath = i => '/r/_check/' + pkgName(i) + '/' + (2 + Math.floor(i / packages) % (length - 1)) + '.0.0'

function requestPath(path, i) {
  if (ci) return ci.target(0, 0)
  if (rotateVersions) return versionPath(i)
  if (policy && cold) return path.replace(/pkg-\*/g, pkgName(i))
  if (path !== '/r/pkg-*') return path
  return mirrors ? (i % 2 ? '/s/' : '/r/') + pkgName(Math.floor(i / 2)) : '/r/' + pkgName(i)
}

const scenarioFor = (path, status, mode, gzip, post) => ({
  transport, path, status: ci ? [200, 302] : status, gzip, filter, audit, info, many, prefetch, latest, mixed, tags,
  bulkRepeat: bulk ? bulkRepeat : undefined,
  dated, license, publisher, integrity, diverse, packages, versions: length, bytes, rules: ruleCount, names, slowEvery,
  slowMs, routeToken, identity, mirrors, ranges, literal, sameName, scopes, regex, requestBytes: post ? Buffer.byteLength(post) : 0,
  dependencies: prefetch || ci ? dependencies : 0, interleave, firstWave, cache: cold ? 'off' : mode, cacheMB: cold ? 0 : cacheMB
})

async function measure({root, registry}, path, count, check, {gzip = false, post} = {}) {
  count = number('requests', count)
  const headers = gzip ? {'accept-encoding': 'gzip'} : undefined
  const mode = process.argv.includes('--hybrid-cache') ? 'hybrid' : process.argv.includes('--file-cache') ? 'file' : 'memory'
  const dir = mode !== 'memory' && mkdtempSync(join(tmpdir(), 'nrf-bench-'))
  const args = [root, registry, mode, dir || '', ...process.argv.slice(2).filter(arg => arg.startsWith('--'))]
  const child = fork(fileURLToPath(import.meta.url), args, {execArgv: ['--expose-gc']})
  const exited = once(child, 'exit').then(([code]) => { throw Error(`Proxy exited early (${code})`) })
  const agent = new http.Agent({keepAlive: true, maxSockets: concurrency})
  const status = path.endsWith('.tgz') ? 302 : denied ? 404 : 200
  const scenario = scenarioFor(path, status, mode, gzip, post)
  const run = async () => {
    const [port] = await once(child, 'message')
    let index = 0, responseBytes = 0
    const get = (collect, target = requestPath(path, index++)) => new Promise((resolve, reject) => {
      const redirect = target.endsWith('.tgz')
      const expected = redirect ? 302 : status
      http.request({host, path: target, port, agent, headers, method: post ? 'POST' : 'GET', timeout: 10000}, res => {
        let size = 0
        const data = []
        res.on('data', chunk => {
          size += chunk.length
          if (collect || rotateVersions) data.push(chunk)
        })
        res.on('error', reject)
        res.on('end', () => {
          if (res.statusCode !== expected || redirect && res.headers.location !== registry + target.slice('/r'.length)) {
            return reject(new Error(`HTTP ${res.statusCode} ${target}`))
          }
          if (ci && !redirect && (!size || size !== Number(res.headers['content-length']))) return reject(new Error(target))
          if (gzip && (res.headers['content-encoding'] !== 'gzip' || size !== Number(res.headers['content-length']))) {
            return reject(new Error('Invalid gzip response'))
          }
          if (rotateVersions) {
            const key = target.slice('/r/_check/'.length).replace('/', '@')
            if (Buffer.concat(data).toString() !== JSON.stringify({[key]: 'deny'})) return reject(new Error(target))
          }
          resolve(collect ? Buffer.concat(data) : size)
        })
      }).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')) }).end(post)
    })
    const body = await get(true)
    check(gzip ? gunzipSync(body) : body)
    let times = new Float64Array(count)
    const load = async n => {
      let i = 0, completed = 0
      const request = async url => {
        const t = performance.now()
        const size = await get(false, url)
        if (!ci && !rotateVersions && (!gzip || !cold)) assert.equal(size, body.length)
        const elapsed = performance.now() - t
        times[completed++] = elapsed
        responseBytes += size
        return elapsed
      }
      if (ci) return ci.load(Math.ceil(n / jobs), request)
      await Promise.all(Array.from({length: concurrency}, async () => {
        while (i++ < n) await request()
      }))
    }
    await load(count / 4)
    // Keep the same warmup, package IDs and connections as a full CI run.
    if (firstWave) {
      count = concurrency
      times = times.subarray(0, count)
    }
    for (let round = 1; round <= rounds; round++) {
      child.send('start')
      await once(child, 'message')
      if (batches) batches.auditRequests = batches.maxBatchSize = 0
      registryReads = registryBytes = responseBytes = 0
      const start = performance.now()
      const profile = await load(count)
      if (batches) assert.ok(batches.auditRequests, 'No audit requests reached the registry')
      const rps = Math.round(count * 1000 / (performance.now() - start))
      child.send('stop')
      const [{cpu, allocatedBytes, ...usage}] = await once(child, 'message')
      const v8BytesPerRequest = Number.isFinite(allocatedBytes) ? Math.round(allocatedBytes / count) : undefined
      times.sort()
      const percentile = p => +times[Math.ceil(count * p) - 1].toFixed(2)
      console.log(JSON.stringify({...scenario, registryReads, registryBytes, responseBytes: responseBytes / count,
        ...profile?.(), count, concurrency, rps, p95ms: percentile(.95), p99ms: percentile(.99),
        cpuUs: +(cpu / count).toFixed(1), v8BytesPerRequest, ...batches, ...usage}))
    }
  }
  try {
    // One exit waiter per proxy. Racing each message retains callbacks until exit.
    await Promise.race([run(), exited])
  } finally {
    agent.destroy()
    if (child.connected) child.kill()
    if (dir) rmSync(dir, {recursive: true, force: true})
  }
}

const advisory = [{severity: 'critical', vulnerable_versions: '>=2'}]
const advisories = !process.send && audit && !batches && gzipSync(JSON.stringify({pkg: advisory}))

async function replyAudit(req, res) {
  let body = advisories
  if (batches) {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const names = Object.keys(JSON.parse(gunzipSync(Buffer.concat(chunks))))
    batches.auditRequests++
    batches.maxBatchSize = Math.max(batches.maxBatchSize, names.length)
    const data = Object.fromEntries(names.map(name => [name, advisory]))
    body = gzipSync(JSON.stringify(data))
  } else req.resume()
  res.writeHead(200, {'content-encoding': 'gzip'}).end(body)
}

function releaseMetadata(entry, index, padding) {
  if (license) entry.license = license === 'osi' && index % 2 ? 'ISC' : 'MIT'
  if (publisher) entry._npmUser = {name: 'CI'}
  if (padding) entry.description = padding
}

function packageBody(registry, name, keys, dates, padding) {
  const versions = {}, time = {}
  const archive = name.slice(name.indexOf('/') + 1)
  for (const [j, version] of keys.entries()) {
    if (dates) time[version] = dates[j]
    versions[version] = {name, version, dist: {tarball: `${registry}/${name}/-/${archive}-${version}.tgz`}}
    if (integrity) {
      const id = name + '@' + version
      versions[version].dist.integrity = 'sha512-' + createHash('sha512').update(id).digest('base64')
      versions[version].dist.shasum = createHash('sha256').update(id).digest('hex').slice(0, 40)
    }
    if (dated || ci) Object.assign(versions[version], {
      license: 'MIT', main: 'index.js', type: 'module', exports: './index.js', engines: {node: '>=14'},
      keywords: ['foo', 'bar'], author: 'example', _npmUser: {name: 'me'}, gitHead: '234',
      dependencies: {foo: '^1.0.0'}, scripts: {test: 'node test.js'}, bin: 'cli.js'
    })
    releaseMetadata(versions[version], j, padding)
  }
  if (prefetch && !cold && name === 'pkg') {
    versions['1.0.0'].dependencies = Object.fromEntries(Array.from({length: dependencies}, (_, i) => [pkgName(i), '*']))
  }
  const target = keys[latest ? length - 1 : 1]
  return JSON.stringify({name, versions, time, 'dist-tags': tags ? {latest: target, beta: target, rc: target} : {latest: target}})
}

function fixtures(registry, metadata, delayed) {
  const padding = 'a'.repeat(bytes)
  const releasesFor = index => {
    // Keep responses equally sized even when every package has distinct versions.
    const minor = diverse ? 10 ** String(packages).length + index : 0
    const keys = Array.from({length}, (_, i) => (i + 1) + '.' + minor + '.0')
    if (tags) for (let i = 2; i < length - 1; i += 4) keys[i] += i % 8 === 2 ? '-beta.1' : '-rc.1'
    return keys
  }
  const releases = releasesFor(0)
  const dates = (latest || dated || ci) && releases.map((_, i) => {
    // Alternate early and late dates, keeping the denied release last.
    const pair = Math.floor(i / 2)
    const day = !mixed || i === length - 1 ? i : i % 2 ? length - 2 - pair : pair
    return new Date(Date.UTC(2020, 0, day + 1)).toISOString()
  })
  const keysFor = i => ci ? releases.slice(0, ci.releases(i)) : diverse && i > 0 ? releasesFor(i) : releases
  for (let i = -1; i < packages; i++) {
    const name = i < 0 ? 'pkg' : pkgName(i)
    const body = packageBody(registry, name, keysFor(i), dates, padding)
    if (slowEvery && i >= 0 && i % slowEvery === 0) delayed.add('/' + name)
    metadata.set('/' + name, identity ? Buffer.from(body) : gzipSync(body))
  }
  return {releases, dates}
}

function checkBulk(target, releases) {
  const entries = releases.map((v, i) => many && !audit ? pkgName(i) + '@' + v : 'pkg@' + v)
  const expected = Object.fromEntries(entries.slice(1).map(key => [key, 'deny']))
  assert(bulkRepeat === 1 || entries.length * bulkRepeat <= defaults.bulkMaxEntries, 'Repeated bulk request exceeds the default entry limit')
  const post = JSON.stringify(Array(bulkRepeat).fill(entries).flat()).padEnd(bulkBytes)
  return measure(target, '/r/_check/bulk', audit ? 512 : 4096,
    b => assert.deepEqual(JSON.parse(b), expected), {post})
}

async function checkPolicy(target) {
  const name = cold ? 'pkg-*' : 'pkg'
  const count = cold ? 2048 : 12800
  if (!rotateVersions) await measure(target, '/r/' + name + '/-/' + name + '-1.0.0.tgz', count, b => assert.equal(b.length, 0))
  return measure(target, '/r/_check/' + name + (rotateVersions ? '/*' : '/2.0.0'), count,
    b => assert.deepEqual(JSON.parse(b), {[(cold ? pkgName(0) : name) + '@2.0.0']: 'deny'}))
}

async function exercise(target, payload, {releases, dates}) {
  const allowed = latest ? releases.slice(0, -1) : releases.slice(0, 1)
  const filtered = b => {
    if (denied) return assert.equal(b.toString(), 'Not Found')
    const data = JSON.parse(b)
    assert.deepEqual(Object.keys(data.versions), allowed)
    if (latest) assert.equal(data['dist-tags'].latest, allowed[dates.indexOf(dates.slice(0, -1).sort().pop())])
    if (tags) for (const tag of ['beta', 'rc']) {
      const candidates = allowed.filter(v => v.includes('-' + tag + '.'))
      assert.equal(data['dist-tags'][tag], candidates[candidates.length - 1])
    }
  }
  if (bulk) return checkBulk(target, releases)
  if (policy) return checkPolicy(target)
  if (cold) return measure(target, '/r/pkg-*', 2048, filtered, {gzip: process.argv.includes('--gzip')})
  if (denied || prefetch || process.argv.includes('--hot')) return measure(target, '/r/pkg', 24576, filtered)
  if (many || filter || audit) {
    await measure(target, '/r/pkg', 3200, filtered)
    if (many) await measure(target, '/r/pkg-*', 1600, filtered)
    return
  }
  if (memory) return measure(target, '/r/-/large', 12 * 1024, b => assert.ok(b.equals(payload)))
  await measure(target, '/healthcheck', 48000, b => assert.equal(JSON.parse(b).status, 'OK'))
  await measure(target, '/r/pkg', 12800, filtered)
  await measure(target, '/r/pkg', 12800, filtered, {gzip: true})
  await measure(target, '/r/pkg-*', 12800, filtered)
  await measure(target, '/r/-/small', 16000, b => assert.equal(String(b), 'ok'))
  await measure(target, '/r/-/large', 1024, b => assert.ok(b.equals(payload)))
}

async function benchmark(root = '.') {
  const payload = Buffer.alloc(number('payload', 512 * 1024), 97)
  const metadata = new Map()
  const delayed = new Set()
  const server = http.createServer(async (req, res) => {
    if (audit && req.url === '/-/npm/v1/security/advisories/bulk') return replyAudit(req, res)
    const pkg = metadata.get(mirrors ? req.url.replace(/^\/mirror\//, '/') : req.url)
    if (pkg) {
      registryReads++
      registryBytes += pkg.length
      if (delayed.has(req.url)) await new Promise(resolve => setTimeout(resolve, slowMs))
      if (!identity) res.setHeader('content-encoding', 'gzip')
      return res.end(pkg)
    }
    res.end(req.url === '/-/large' ? payload : 'ok')
  })
  server.listen(0, host)
  await once(server, 'listening')
  const registry = `http://${host}:${server.address().port}`
  try {
    const data = fixtures(registry, metadata, delayed)
    if (ci) await measure({root, registry}, 'ci', jobs * dependencies,
      b => assert.deepEqual(Object.keys(JSON.parse(b).versions), data.releases.slice(1, ci.releases(0))))
    else await exercise({root, registry}, payload, data)
  } finally {
    server.close()
  }
}

if (process.send) {
  if (info) console.info = () => {}
  await serve(...process.argv.slice(2))
} else await benchmark(process.argv.slice(2).find(arg => !arg.startsWith('--')))
