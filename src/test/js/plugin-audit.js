import {createServer} from 'node:http'
import {once} from 'node:events'
import {testFactory, assert} from '../test-utils.js'
import {createRegistry} from '../fixtures/registry.js'
import {auditPlugin, checkAudit, createAuditQueue, warmAudit} from '../../main/js/firewall/plugins/audit.js'
import {closeAgents} from '../../main/js/http/agent.js'
import {makeDeferred} from '../../main/js/util.js'
import {defaults} from '../../main/js/performance.js'
import {getDirective, getDirectives, getPipeline} from '../../main/js/firewall/engine/common.js'
import {createCacheScope} from '../../main/js/cache.js'

const test = testFactory('audit', import.meta, createRegistry)

test('releases failed gzip lookups and the only audit slot before retry', async () => {
  let reads = 0
  const server = createServer((req, res) => {
    req.resume()
    if (++reads === 1) return res.writeHead(200, {'content-encoding': 'gzip'}).end('bad gzip')
    res.end('{}')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const auditQueue = createAuditQueue({...defaults, auditConcurrency: 1, auditBatchDelay: 0})
  const cacheScope = createCacheScope({ttl: 60000})
  const ctx = {config: {}, auditQueue, cacheScope}
  const args = {registry: 'http://127.0.0.1:' + server.address().port, name: 'd'}
  try {
    await assert.rejects(warmAudit(ctx, args))
    assert.equal(cacheScope.hits.size, 0)
    assert.deepEqual(await warmAudit(ctx, args), [])
    assert.equal(reads, 2)
    assert.equal(auditQueue.stats().active, 0)
  } finally {
    auditQueue.stop()
    closeAgents(ctx.config)
    await cacheScope.stop()
    server.close()
  }
})

test('splits full batches immediately and resumes in order after an invalid response', async () => {
  const batches = []
  const {registry, close} = await createRegistry({advisories: names => {
    batches.push(names)
    return batches.length === 1 ? null : {}
  }})
  const queue = createAuditQueue({...defaults, auditConcurrency: 1, auditBatchSize: 2, auditBatchDelay: 60000})
  try {
    const results = await Promise.allSettled(['a', 'b', 'c', 'd'].map(name => queue.add({}, registry, name)))
    assert.deepEqual(batches, [['a', 'b'], ['c', 'd']])
    assert.deepEqual(results.map(r => r.status), ['rejected', 'rejected', 'fulfilled', 'fulfilled'])
  } finally {
    queue.stop()
    await close()
  }
})

test('bounds pending names and cancels both collecting and ready batches on stop', async () => {
  const gate = makeDeferred(), entered = makeDeferred()
  const batches = []
  const {registry, close} = await createRegistry({advisories: async names => {
    batches.push(names)
    entered.resolve()
    await gate.promise
    return {}
  }})
  const queue = createAuditQueue({...defaults, auditConcurrency: 1, auditBatchSize: 2, auditQueueSize: 3, auditBatchDelay: 60000})
  const add = name => queue.add({}, registry, name)
  try {
    const active = Promise.all([add('a'), add('b')])
    await entered.promise
    const waiting = [add('c'), add('d'), add('e')].map(p => assert.rejects(p, {statusCode: 503}))
    assert.throws(() => add('overflow'), {statusCode: 503})
    queue.stop()
    await Promise.all(waiting)
    assert.throws(() => add('late'), {statusCode: 503})
    gate.resolve()
    await active
    assert.deepEqual(batches, [['a', 'b']])
  } finally {
    gate.resolve()
    queue.stop()
    await close()
  }
})

test('cancels waiting warmup batches without dropping client advisories', async ({registry}) => {
  const queue = createAuditQueue({...defaults, auditBatchSize: 2, auditBatchDelay: 60000, auditQueueSize: 2})
  const round = {}
  try {
    const warm = assert.rejects(queue.add({round}, registry, 'eventsource'), {statusCode: 503})
    const client = queue.add({}, registry, 'eventsource')
    queue.cancel(round)
    await warm
    const [entries] = await Promise.all([client, queue.add({}, registry, 'another')])
    assert.equal(entries[0].severity, 'critical')
  } finally {
    queue.stop()
  }
})

test('shares later audits only for undecided releases and skips unreachable lookups', async () => {
  const reads = []
  const cacheScope = createCacheScope({has: () => true, get: key => {
    reads.push(key)
    return [{severity: 'critical', vulnerable_versions: reads.length === 1 ? '2' : '3'}]
  }})
  const versions = {}
  for (const version of ['1.0.0', '2.0.0', '3.0.0']) versions[version] = {name: 'pkg', version}
  const audit = (registry, critical) => ({plugin: [auditPlugin, {registry, critical}]})
  const pipeline = await getPipeline([
    {version: '1', policy: 'allow'}, audit('first', 'warn'), {version: '2', policy: 'deny'},
    audit('second', 'deny'), audit('unreachable', 'allow')
  ])
  const boundContext = {name: 'pkg', pipeline}
  const run = () => getDirectives({cacheScope}, {packument: {versions, time: {}}, boundContext})
  assert.deepEqual(Object.values(await run()).map(r => r.policy), ['allow', 'warn', 'deny'])
  assert.equal(new Set(reads).size, 2)
  pipeline[0][1].version = '*'
  assert.ok(Object.values(await run()).every(r => r.policy === 'allow'))
  assert.equal(reads.length, 2)
})

test('shares the first audit lookup and respects earlier and later decisions', async () => {
  let reads = 0
  const cacheScope = createCacheScope({has: () => true, get: () => {
    reads++
    return [{severity: 'critical', vulnerable_versions: '>=2'}]
  }})
  const versions = {}
  for (const version of ['1.0.0', '2.0.0']) versions[version] = {name: 'pkg', version}
  const check = async rules => {
    const boundContext = {name: 'pkg', registry: 'local', pipeline: await getPipeline(rules)}
    return getDirectives({cacheScope}, {packument: {versions, time: {}}, boundContext})
  }
  const audit = {plugin: [auditPlugin, {critical: 'deny'}]}
  const calls = []
  const allow = {plugin: async ({entry}) => {
    calls.push(entry.version)
    return 'allow'
  }}
  const result = await check([audit, allow])
  assert.equal(result['1.0.0'].policy, 'allow')
  assert.equal(result['2.0.0'].policy, 'deny')
  assert.deepEqual(calls, ['1.0.0'])
  assert.equal(reads, 1)
  await check([allow, audit])
  assert.equal(reads, 1)
  const partial = {plugin: async ({entry}) => entry.version === '1.0.0' && 'allow'}
  const remaining = await check([partial, audit])
  assert.deepEqual(Object.values(remaining).map(rule => rule.policy), ['allow', 'deny'])
  assert.equal(reads, 2)
  versions['2.0.0'].name = 'other'
  await check([audit])
  assert.equal(reads, 4)
})

for (const [title, name, version, options, expected] of [
  ['maps critical to deny', 'minimist', '0.2.1', {critical: 'deny'}, 'deny'],
  ['maps policy to severity', 'minimist', '0.2.1', Object.freeze({deny: 'critical', warn: 'moderate'}), 'deny'],
  ['uses the reversed severity threshold', 'minimist', '0.2.1', {warn: 'moderate'}, 'warn'],
  ['preserves explicit severity mappings', 'minimist', '0.2.1', {critical: 'warn', deny: 'critical'}, 'warn'],
  ['maps low to warn', 'clean-css', '4.1.10', {low: 'warn'}, 'warn'],
  ['uses * as default mapping', 'clean-css', '4.1.10', {'*': 'deny'}, 'deny'],
  ['accepts frozen options', 'minimist', '0.2.1', Object.freeze({'*': 'deny'}), 'deny'],
  ['returns false without advisories', '@antongolub/iso8601', '1.2.2', {'*': 'deny'}, false],
  ['ignores unaffected versions', 'eventsource', '1.1.1', {critical: 'deny'}, false]
]) {
  test(title, async ({registry}) => {
    const policy = await auditPlugin({entry: {name, version}, options, boundContext: {registry}})
    assert.equal(policy, expected)
  })
}

test('an unknown severity cannot cancel a matching critical advisory', async ({registry}) => {
  const entries = ['critical', 'unknown'].map(severity => ({severity, vulnerable_versions: '*'}))
  const cacheScope = createCacheScope({has: () => true, get: () => entries})
  const policy = await checkAudit({cacheScope}, {
    entry: {name: 'eventsource', version: '1.1.0'}, options: {critical: 'deny'}, boundContext: {registry}
  })
  assert.equal(policy, 'deny')
})

const checkExclusions = (entries, exclude) => {
  const cacheScope = createCacheScope({has: () => true, get: () => entries})
  const options = Object.freeze({deny: 'critical', warn: 'low', exclude})
  return checkAudit({cacheScope}, {
    entry: {name: 'pkg', version: '1.2.3'}, options, boundContext: {registry: 'local'}
  })
}

test('excludes only matching advisories before choosing the highest severity', async () => {
  const critical = {severity: 'critical', vulnerable_versions: '*', cves: ['CVE-2025-12345']}
  const low = {severity: 'low', vulnerable_versions: '<2', cve: 'CVE-2025-6789'}
  const entries = Object.freeze([Object.freeze(critical), Object.freeze(low)])
  assert.equal(await checkExclusions(entries, ['CVE-2025-1234']), 'deny')
  assert.equal(await checkExclusions(entries, Object.freeze(['cve-2025-12345'])), 'warn')
  assert.equal(await checkExclusions(entries, ['CVE-2025-12345', 'CVE-2025-6789']), false)
  assert.equal(await checkExclusions(entries, []), 'deny')
})

test('keeps a multi-CVE advisory until all its CVEs are excluded', async () => {
  const cves = ['CVE-2025-1111', 'CVE-2025-2222']
  const entries = [{severity: 'critical', vulnerable_versions: '*', id: cves[0], cves}]
  assert.equal(await checkExclusions(entries, [cves[0]]), 'deny')
  assert.equal(await checkExclusions(entries, cves), false)
})

test('matches npm advisory URLs exactly and never infers an ID from free text', async () => {
  const ghsa = 'GHSA-2345-6789-cfgh'
  const url = 'https://github.com/advisories/' + ghsa
  const advisory = {severity: 'critical', vulnerable_versions: '*', id: 123, title: ghsa}
  assert.equal(await checkExclusions([{...advisory, url}], [ghsa]), false)
  assert.equal(await checkExclusions([{...advisory, github_advisory_id: ghsa}], ghsa), false)
  assert.equal(await checkExclusions([{...advisory, id: 'CVE-2025-6789'}], 'CVE-2025-6789'), false)
  for (const fields of [{}, {cves: []}, {cves: [null]}, {url: url + '/extra'}, {url: 'https://example.org/' + ghsa}]) {
    assert.equal(await checkExclusions([{...advisory, ...fields}], [ghsa]), 'deny')
  }
})

test('a direct plugin call can revoke an exception without flushing the response cache', async () => {
  const cve = 'CVE-2025-1234'
  const entries = [{severity: 'critical', vulnerable_versions: '*', cve}]
  const cacheScope = createCacheScope({has: () => true, get: () => entries})
  const options = {critical: 'deny', exclude: [cve]}
  const check = () => checkAudit({cacheScope}, {
    entry: {name: 'pkg', version: '1.2.3'}, options, boundContext: {registry: 'local'}
  })
  assert.equal(await check(), false)
  options.exclude = []
  assert.equal(await check(), 'deny')
})

test('validates audit exclusions before evaluating rules and still validates excluded ranges', async () => {
  for (const exclude of [['*'], [/CVE/], [123], [null], ['CVE-2025-1'], ['CVE-2025-1234\n']]) {
    const plugin = ['npm-registry-firewall/audit', {exclude}]
    await assert.rejects(getPipeline([{plugin}]), /audit.exclude/)
  }
  const entries = [{severity: 'critical', vulnerable_versions: 'invalid', cve: 'CVE-2025-1234'}]
  await assert.rejects(checkExclusions(entries, ['CVE-2025-1234']), /advisory ranges/)
})

test('parses a cached advisory once across package versions', async ({registry}) => {
  let reads = 0
  const entries = [{
    severity: 'critical',
    get vulnerable_versions() {
      reads++
      return Array(32).fill('<1.1.1').join(' || ')
    }
  }]
  const cacheScope = createCacheScope({has: () => true, get: () => entries})
  const check = version => checkAudit({cacheScope}, {
    entry: {name: 'eventsource', version}, options: {critical: 'deny'}, boundContext: {registry}
  })
  assert.equal(await check('1.1.0'), 'deny')
  assert.equal(await check('1.1.1'), false)
  assert.equal(reads, 1)
})

test('returns a gateway error on malformed audit JSON', async () => {
  const {registry, close} = await createRegistry({advisories: null})
  try {
    const rules = [{plugin: [['npm-registry-firewall/audit', {critical: 'deny'}]]}]
    const entry = {name: 'eventsource', version: '1.1.0'}
    await assert.rejects(getDirective({rules, entry, boundContext: {registry}}), {statusCode: 502})
  } finally {
    await close()
  }
})

test('overrides boundContext.registry', async ({registry}) => {
  const policy = await auditPlugin({
    entry: {name: 'eventsource', version: '1.1.0'},
    options: {critical: 'deny', registry},
    boundContext: {registry: 'http://127.0.0.1:0'}
  })
  assert.equal(policy, 'deny')
})

test('completes multi-registry lookups beyond the audit concurrency limit', async () => {
  const sources = await Promise.all(Array.from({length: 11}, () => createRegistry()))
  try {
    const policy = await auditPlugin({
      entry: {name: 'eventsource', version: '1.1.0'},
      options: {critical: 'deny'},
      boundContext: {registry: sources.map(r => r.registry)}
    })
    assert.equal(policy, 'deny')
  } finally {
    await Promise.all(sources.map(r => r.close()))
  }
})
