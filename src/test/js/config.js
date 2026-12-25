import {assert, testFactory, objectContaining} from '../test-utils.js'
import {createApp, loadConfig} from '../../main/js/index.js'
import {getPipeline} from '../../main/js/firewall/engine/plugins.js'
import {require} from '../../main/js/util.js'
import {once} from 'node:events'
import {chmodSync, mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs'
import {localTLS} from '../../main/js/http/local-tls.js'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import https from 'node:https'
import os from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))

const test = testFactory('config', import.meta)

test('limits policy regexps before serving requests', () => {
  const config = (rules, regexp, server = {}) => loadConfig({server, regexp, firewall: {'/r': {registry: 'local', rules}}})
  const name = [/^@team\/[a-z0-9._-]+$/i, /pkg$/, /lib-?js/, /\d+/, /^pkg\.\w+$/, /[\]{}+*?()|]+/,
    /^\(x\)\*$/, /^pkg[\]\\]+$/, /^\[[a-z]+\]$/, new RegExp('x'.repeat(256))]
  assert.equal(config({deny: {name}}).regexp, 'strict')
  for (const mode of [null, false, 'off', 'WARN']) assert.throws(() => config([], mode), /cfg: regexp/)
  const unsupported = [/(pkg)/, /pkg|lib/, /^ab{2}$/, /a+b$/, /^a+b+$/, /^a+?$/, /^a+$/m,
    /^(?=pkg)/, /\x61/, /[\x61]/, /^a[+]b+c?$/, /^a[\]]+b+$/, new RegExp('x'.repeat(257))]
  if ('unicodeSets' in RegExp.prototype) unsupported.push(new RegExp('[a-z]', 'v'))
  for (const pattern of unsupported) {
    assert.throws(() => config({deny: {'!name': ['ok', pattern]}}), /firewall.rules.name unsupported RegExp/)
    assert.throws(() => config({policy: 'deny', org: pattern}, 'strict'), /firewall.rules.org unsupported RegExp/)
  }
  assert.throws(() => config([], 'strict', {ready: [/a|b/, []]}), /server.ready unsupported RegExp/)
})

test('rejects regexps in string-only standard fields without restricting custom plugins', async () => {
  const config = rules => loadConfig({server: {}, firewall: {'/r': {registry: 'local', rules}}})
  for (const key of ['license', 'username']) {
    const rule = {policy: 'deny', [key]: ['literal', /pattern/]}
    const error = {name: 'TypeError', message: `cfg: firewall.rules.${key} requires string values`}
    assert.throws(() => config(rule), error)
    await assert.rejects(getPipeline(rule), error)
    await assert.rejects(getPipeline({plugin: ['npm-registry-firewall/std', rule]}, {regexp: 'warn'}), error)
    config({...rule, filter: () => false})
    const options = {[key]: /custom/}
    const [[, actual]] = await getPipeline({plugin: [() => false, options]})
    assert.equal(actual, options)
  }
})

test('rejects ambiguous envelopes and invalid negated fields at startup', () => {
  const config = rules => loadConfig({server: {}, firewall: {'/r': {registry: 'http://localhost', rules}}})
  for (const rule of [
    {allow: {}, deny: {}}, {warn: {}, policy: 'deny'}, {allow: {}, name: 'pkg'}, {deny: {}, plugin: 'other'},
    {allow: null}, {deny: []}, {warn: 'pkg'}, {deny: {plugin: 'other'}}, {allow: {policy: 'deny'}},
    {deny: {unknown: true}}, {allow: {'!!name': 'pkg'}}, {warn: {'!cond': 'or'}}, {deny: {cond: 'all', age: 2}},
    {policy: 'allow', '!name': 'pkg'}, {allow: {cond: 'and'}}, {deny: {filter: () => true, name: 'pkg'}},
    {deny: {name: 'pkg', '!name': 'other'}}, {allow: {'!age': 1, age: 2}}, {deny: {'!license': []}},
    {allow: {'!org': '  '}}, {deny: {'!username': [1]}}, {deny: {'!dateRange': ['bad', 1]}},
    {deny: {'!age': [7, 0]}}, {allow: {'!version': '^1 ||'}}, {deny: {'!name': 'pkg@^1 ||'}},
    {warn: {'!filter': true}}, {deny: {name: 'pkg', filter: () => true}}
  ]) assert.throws(() => config(rule), /firewall.rules/, JSON.stringify(rule))
})

test('merges per-app performance defaults and rejects unusable limits', () => {
  const options = performance => loadConfig({server: {}, firewall: {}, performance}).performance
  const overrides = {bulkConcurrency: 2, bulkMaxBytes: 1024, versionCacheSize: 0, proxyBufferBytes: 0, inflateMaxChunkBytes: 0, auditBatchDelay: 0}
  assert.deepEqual(options(overrides), {...options(), ...overrides})
  assert.equal(options().bulkConcurrency, 32)
  assert.equal(options().bulkMaxBytes, 1024 * 1024)
  assert.equal(options().bulkMaxEntries, 4096)
  assert.equal(options().packumentMaxBytes, 64 * 1024 * 1024)
  assert.equal(options().packumentMaxDecodedBytes, 128 * 1024 * 1024)
  assert.equal(options().proxyMaxBytes, 512 * 1024 * 1024)
  assert.equal(options().auditMaxBytes, 8 * 1024 * 1024)
  assert.equal(options().gzipLevel, -1)
  for (const gzipLevel of [-1, 0, 1, 9]) assert.equal(options({gzipLevel}).gzipLevel, gzipLevel)
  assert.equal(options().inflateConcurrency, 0)
  assert.equal(options().inflateSmallBytes, 0)
  assert.equal(options().inflateSmallSlots, 0)
  assert.equal(options().packumentBudgetBytes, 0)
  assert.equal(options().inflateRatio, 64)
  assert.equal(options({inflateRatio: 16}).inflateRatio, 16)
  assert.equal(options().backgroundConcurrency, 0)
  for (const invalid of [null, [], 1, new Date(), {unknown: 1}, {bulkConcurrency: 0}, {bulkMaxEntries: 0}, {prefetchConcurrency: -1},
    {auditConcurrency: 0}, {auditQueueSize: 0}, {auditBatchSize: 0}, {auditBatchDelay: -1}, {backgroundConcurrency: -1},
    {inflateConcurrency: -1}, {inflateQueueSize: 1.5}, {inflateQueueBytes: -1},
    {inflateSmallBytes: -1}, {inflateSmallSlots: 1.5}, {packumentBudgetBytes: Infinity},
    {packumentMaxBytes: -1}, {packumentMaxDecodedBytes: 1.5}, {proxyMaxBytes: 0}, {auditMaxBytes: Infinity},
    {gzipLevel: -2}, {gzipLevel: 10},
    {prefetchQueueSize: 0}, {warmupConcurrency: 1.5}, {inflateRatio: '2'}, {rangeCacheSize: -1},
    {inflateMaxChunkBytes: 2 ** 31}, {proxyBufferBytes: Infinity}, {bulkMaxBytes: -1}, {bulkMaxBytes: 1.5}]) {
    assert.throws(() => options(invalid), /performance/)
  }
})

test('validates total and idle timeouts independently', () => {
  const config = server => loadConfig({server, firewall: {}}).server
  assert.equal(config({requestTimeout: 0}).upstreamIdleTimeout, 30_000)
  for (const server of [{requestTimeout: -1}, {requestTimeout: 2 ** 31}, {upstreamIdleTimeout: 0}, {upstreamIdleTimeout: NaN}]) {
    assert.throws(() => config(server), /Timeout/)
  }
})

test('requires a valid snapshot timer interval', () => {
  for (const metricsInterval of [0, -1, 0.1, 2 ** 31, '1000']) {
    assert.throws(() => loadConfig({server: {metricsInterval}, firewall: {}}), /metricsInterval/)
  }
})

test('limits packument encoding to the supported registry formats', () => {
  const config = packumentEncoding => loadConfig({server: {}, firewall: {}, packumentEncoding})
  assert.equal(config().packumentEncoding, 'gzip')
  assert.equal(config('identity').packumentEncoding, 'identity')
  assert.throws(() => config('br'), /packumentEncoding/)
})

test('defaults to Node and rejects unknown transports', () => {
  const config = transport => loadConfig({server: {transport}, firewall: {}})
  assert.equal(config().server.transport, 'node')
  assert.equal(config('uws').server.transport, 'uws')
  assert.throws(() => config('uwss'), /server.transport/)
  assert.throws(() => loadConfig({server: {transport: 'uws', port: 'oops'}, firewall: {}}), /server.port/)
})

if (process.getActiveResourcesInfo) test('invalid TLS configuration leaves no cache timer', () => {
  const timers = () => process.getActiveResourcesInfo().filter(type => type === 'Timeout').length
  const file = resolve(__dirname, '../../../package.json')
  const server = {port: 0, secure: {key: file, cert: file}}
  const before = timers()
  assert.throws(() => createApp({server, cache: {ttl: 1}, firewall: {}}))
  assert.equal(timers(), before)
})

const withTLS = async run => {
  const root = mkdtempSync(resolve(os.tmpdir(), 'nrf-tls-'))
  try {
    await run(localTLS('localhost', root), root)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
}

test('keeps local TLS private and never replaces an incomplete pair', () => withTLS(({key, cert}, root) => {
  const config = host => loadConfig({server: {host, secure: true}, firewall: {}})
  assert.throws(() => config('0.0.0.0'), /loopback/)
  const original = readFileSync(key)
  const pair = localTLS('::1', root)
  assert.deepEqual(readFileSync(pair.key), original)
  assert.deepEqual(pair, {key, cert})
  if (process.platform !== 'win32') {
    assert.equal(statSync(key).mode & 0o077, 0)
    chmodSync(key, 0o644)
    assert.throws(() => localTLS('localhost', root), /Unsafe/)
    chmodSync(key, 0o600)
  }
  rmSync(cert)
  assert.throws(() => localTLS('127.0.0.1', root), {code: 'ENOENT'})
  assert.deepEqual(readFileSync(key), original)
}))

for (const transport of ['node', 'uws']) test(`supports local TLS restarts with ${transport}`, () => withTLS(async (secure, root) => {
  const app = createApp({server: {transport, port: 0, secure}, firewall: {}})
  if (transport === 'uws') {
    try {
      require.resolve('uWebSockets.js')
    } catch {
      await assert.rejects(app.start(), /server.transport.*requires uWebSockets\.js/)
      assert.equal(app.server.listening, false)
      return
    }
  }
  const ca = readFileSync(secure.cert)
  for (let i = 0; i < 2; i++) {
    localTLS('127.0.0.1', root)
    await app.start()
    try {
      const {port} = app.server.address()
      const req = https.get({host: '127.0.0.1', port, servername: 'localhost', ca, agent: false, path: '/healthcheck'})
      const closed = new Promise(resolve => req.once('close', resolve))
      const [res] = await once(req, 'response')
      res.resume()
      await once(res, 'end')
      await closed
      assert.equal(res.statusCode, 200)
    } finally {
      await app.stop()
    }
    assert.equal(app.server.listening, false)
  }
}))

test('rejects ambiguous version rules before starting the proxy', () => {
  const config = rule => loadConfig({
    server: {},
    firewall: {'/r': {registry: 'https://registry.npmjs.org', rules: [{policy: 'allow', ...rule}]}}
  })
  for (const version of [false, 0, '', '  ', '1 ||', '|| 2', '1 ||  || 3', '>=1\n<2']) {
    assert.throws(() => config({version}), /firewall.rules.version/)
  }
  assert.throws(() => config({name: '@scope/pkg@1 ||'}), /firewall.rules.version/)
  config({version: '*'})
  config({version: '>= 1 < 2 || ^3'})
  config({name: ['@scope/pkg', '@scope/pkg@^1.0', 'foo@1.x', /bar/]})
})

for (const [option, base] of [['extends', '/registry'], ['preset', '/foo']]) {
  test(`resolves ${option}`, () => {
    const rule = {policy: 'deny', [option]: resolve(__dirname, '../fixtures/custom-plugin.cjs')}
    const config = loadConfig({
      server: {port: 3000},
      firewall: {[base]: {registry: 'https://registry.npmjs.org', rules: [rule]}}
    })
    objectContaining(config, {firewall: [{base, rules: [{age: [5], policy: 'deny'}]}]})
  })
}

test('resolves `preset` as string[]', () => {
  const config = loadConfig({
    server: {port: 3000},
    firewall: {
      '/foo': {
        registry: 'https://registry.npmjs.org',
        preset: [
          resolve(__dirname, '../fixtures/deny-orgs.json'),
          resolve(__dirname, '../fixtures/deny-users.json')
        ]
      }
    }
  })
  objectContaining(config, {
    firewall: [{
      base: '/foo',
      rules: [{
        policy: 'deny',
        org: ["foo", "bar"],
      }, {
        policy: 'deny',
        username: ["baz", "qux"],
      }]
    }]
  })
})

test('validates ingress limits and header lists at startup', () => {
  const config = (server, forwardHeaders) => loadConfig({server, firewall: {'/r': {registry: 'http://localhost', forwardHeaders}}})
  for (const key of ['maxUrlBytes', 'maxHeaderSize']) {
    for (const n of [0, -1, 1.5, '4096', Infinity]) assert.throws(() => config({[key]: n}), /cfg: server/)
  }
  for (const list of ['authorization', [42], ['x y'], ['*'], ['a\nb']]) {
    assert.throws(() => config({}, list), /forwardHeaders/)
  }
  assert.throws(() => loadConfig({server: {}, firewall: {'/r': {registry: 'http://localhost', proxyTarballs: 'false'}}}), /proxyTarballs/)
  assert.deepEqual(config({}, ['X-Team']).firewall[0].forwardHeaders, ['x-team'])
})

test('handles `agent` opts', () => {
  const config = (agent, server = {}) => loadConfig({server, agent, firewall: {}})
  assert.throws(() => config({http: {maxSockets: 0}}), /maxSockets/)
  assert.throws(() => config({maxPending: 0}), /maxPending/)
  assert.throws(() => config({https: {maxTotalSockets: -1}}), /maxTotalSockets/)
  assert.throws(() => config({}, {maxConnections: 0}), /maxConnections/)
  const config1 = loadConfig({
    server: { port: 3000 },
    firewall: {
      '/foo': { registry: 'https://registry.npmjs.org' }
    },
    agent: {keepAliveMsecs: 1000 }
  })

  objectContaining(config1, {
    agent: {keepAliveMsecs: 1000 }
  })

  const agent = new https.Agent()
  const config2 = loadConfig({
    server: { port: 3000} ,
    firewall: {
      '/foo': { registry: 'https://registry.npmjs.org' }
    },
    agent
  })

  objectContaining(config2, {
    agent
  })
})

test('rejects invalid or duplicate registry pools at startup', () => {
  const config = registries => loadConfig({server: {}, firewall: {}, agent: {registries}})
  const url = 'https://example.org/npm'
  for (const entry of [
    null, {}, {url: 'file:///local'}, {url: url + '?a'}, {url: 'https://user@example.org'},
    {url, maxSockets: 0}, {url, maxPending: 1.5}, {url, maxSocket: 1}
  ]) assert.throws(() => config({npm: entry}), /agent\./)
  assert.throws(() => config([]), /registries/)
  assert.throws(() => config({a: {url}, b: {url: 'https://EXAMPLE.org:443/npm/'}}), /duplicates/)
})

test('processes `logger` opts', () => {
  const config = loadConfig({
    server: {port: 3000},
    firewall: {
      '/foo': { registry: 'https://registry.npmjs.org' }
    },
    log: {level: 'trace' }
  })

  objectContaining(config, {
    log: {level: 'trace' }
  })
})

test('processes `warmup` opt', () => {
  objectContaining(loadConfig({
    warmup: false,
    server: {port: 3000},
    firewall: {},
  }), {
    warmup: 0,
  })

  objectContaining(loadConfig({
    server: {port: 3000},
    firewall: {},
  }), {
    warmup: Number.POSITIVE_INFINITY,
    warmupLimit: 128,
  })
  for (const warmupLimit of [-1, 0.1, '5', Infinity, null]) {
    assert.throws(() => loadConfig({server: {}, firewall: {}, warmupLimit}), /warmupLimit/)
  }
})
