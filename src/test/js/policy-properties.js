// node src/test/js/policy-properties.js [first seed] [number of cases]
import {strict as assert} from 'node:assert'
import {Buffer} from 'node:buffer'
import semver from 'semver'
import {createCacheScope, cachePrefix} from '../../main/js/cache.js'
import {getPipeline} from '../../main/js/firewall/engine/plugins.js'
import {advisory} from '../../main/js/firewall/middleware.js'

// Each seed owns its random stream so one failure can be replayed in isolation.
const picker = seed => values => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return values[Math.floor(seed / 2 ** 32 * values.length)]
}

const registry = 'fixture://local'
const names = ['lib', 'lib-extra', '@team/lib', '@other/lib']
const sizes = [1, 2, 8, 31, 32, 33, 64]
const versions = ['0.0.1', '0.1.0', '1.0.0-rc.2', '1.0.0-rc.10', '1.0.0', '1.0.0+build.1', '1.2.3', '2.0.0']
const ranges = ['^0.0.1', '~0.1', '1.x', '1.0.0', '>=1.0.0-rc.2 <1.0.0', '<1.0.0-rc.10', '<=1.2.3', '0.1 - 1.0', '<1 || >=2', '*']
const fields = {name: names, org: ['@team', '@other'], version: ranges, license: ['MIT', 'ISC'], username: ['alice', 'bob']}

function makeRule(pick) {
  const body = {}
  for (const [field, values] of Object.entries(fields)) {
    if (pick([true, false, false])) body[pick(['', '!']) + field] = pick(values)
  }
  if (!Object.keys(body).length) body.version = pick(ranges)
  if (Object.keys(body).length > 1) body.cond = pick(['and', 'or'])
  return {[pick(['allow', 'warn', 'deny'])]: body}
}

// Independent first-match model for the generated subset. No firewall matchers or caches.
function expected(rules, entry) {
  if (!entry) return
  const {name, version, license, _npmUser} = entry
  const values = {name, org: name.startsWith('@') ? name.split('/')[0] : null, license, username: _npmUser?.name}
  for (const rule of rules) {
    const [[action, {cond, ...tests}]] = Object.entries(rule)
    const results = Object.entries(tests).map(([field, value]) => {
      const key = field.replace(/^!/, '')
      const match = key === 'version' ? semver.satisfies(version, value) : values[key] === value
      return field.startsWith('!') ? !match : match
    })
    if (cond === 'or' ? results.some(Boolean) : results.every(Boolean)) return action
  }
}

function fixtures(pick) {
  const rows = []
  const raw = new Map()
  for (const name of names) {
    const pkg = {name, versions: {}, time: {}, 'dist-tags': {latest: '2.0.0'}}
    for (const version of versions) {
      const license = pick(['MIT', 'ISC', undefined])
      const _npmUser = pick([{name: 'alice'}, {name: 'bob'}, undefined])
      pkg.versions[version] = {name, version, license, _npmUser, dist: {tarball: 'fixture.tgz'}}
    }
    raw.set(cachePrefix('packument', registry) + name, {headers: {}, buffer: Buffer.from(JSON.stringify(pkg))})
    for (const version of [...versions, '9.9.9']) {
      const key = name.replace('/', pick(['/', '%2F', '%2f'])) + '@' + version
      rows.push({name, version, key, entry: pkg.versions[version]})
    }
  }
  return {rows, raw}
}

function scenario(seed, rows, pick) {
  // Pin the full version × range matrix before sampling combinations of rules.
  if (seed < ranges.length) return {rules: [{warn: {version: ranges[seed]}}], batch: rows}
  if (seed === ranges.length) return {rules: [], batch: []}
  const rules = Array.from({length: pick([1, 2, 4, 8])}, () => makeRule(pick))
  const batch = Array.from({length: sizes[seed % sizes.length]}, () => pick(rows))
  if (batch.length > 1) batch[batch.length - 1] = batch[0]
  if (batch.length >= 8) {
    const scoped = rows.find(row => row.name === '@team/lib')
    for (const [i, sep] of ['/', '%2f', '%2F'].entries()) {
      batch[i + 1] = {...scoped, key: scoped.name.replace('/', sep) + '@' + scoped.version}
    }
  }
  return {rules, batch}
}

async function check(seed) {
  const pick = picker(seed)
  const {rows, raw} = fixtures(pick)
  const {rules, batch} = scenario(seed, rows, pick)
  const config = {log: {level: 'error'}, performance: {bulkConcurrency: pick([1, 2, 32])}}
  const handler = advisory({registry, rules})
  const ctx = {config}
  const run = async (label, req, pairs) => {
    let response
    await handler(ctx, req, {json: value => { response = JSON.stringify(value) }})
    // Compare serialized results so duplicate keys, omitted decisions and order all matter.
    assert.equal(response, JSON.stringify(Object.fromEntries(pairs)), 'policy mismatch in ' + label)
  }
  const bulk = (label, items) => run(label, {routeParams: {}, json: () => items.map(r => r.key)},
    items.map(r => [r.key, expected(rules, r.entry)]))
  try {
    // A provider returns only the original bytes. The local store can retain derived decisions.
    ctx.cacheScope = createCacheScope({has: key => raw.has(key), get: key => raw.get(key)})
    await bulk('provider', batch)
    await ctx.cacheScope.stop()
    ctx.cacheScope = createCacheScope({ttl: 60000, limit: 1 << 20})
    const {cache, semver} = ctx.cacheScope
    for (const [key, value] of raw) cache.add(key, value)
    ctx.pipelines = new Map([[rules, await getPipeline(rules, {ranges: semver.configured})]])
    await bulk('cold decisions', batch)
    await bulk('warm decisions', batch.slice().reverse())
    for (const {name, version, entry} of new Set(batch)) {
      await run('single', {routeParams: {name, version}}, [[name + '@' + version, expected(rules, entry)]])
    }
  } catch (error) {
    console.error('Replay: node src/test/js/policy-properties.js', seed, 1)
    console.error(JSON.stringify({rules, entries: batch.map(r => r.key), ...config.performance}))
    throw error
  } finally {
    await ctx.cacheScope?.stop()
  }
}

const first = Number(process.argv[2] ?? 0)
const count = Number(process.argv[3] ?? 128)
assert(Number.isInteger(count) && count > 0 && count <= 10000, 'Use 1..10000 cases')
assert(Number.isInteger(first) && first >= 0 && first + count <= 2 ** 32, 'Use 32-bit unsigned seeds')
for (let seed = first; seed < first + count; seed++) await check(seed)
console.log(`Passed ${count} policy cases starting at seed ${first}`)
