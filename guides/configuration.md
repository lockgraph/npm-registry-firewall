# Configuration and API

[Home](../README.md) · [Operations](operations.md) · [Policies](policies.md) · [Plugins](plugins.md)

## Load a configuration

Use the [quick start](../README.md#try-it-locally) JSON file or a CommonJS module that exports a config object.
Use a `.cjs` extension for CommonJS in an ES module project.

```sh
npx npm-registry-firewall ./firewall.json
```

The JavaScript API accepts a file path or object. Use an object for functions, regular expressions,
custom agents, or in-memory plugins.

```js
import {createApp} from 'npm-registry-firewall'

const app = createApp('./firewall.json')
await app.start()
```

`createApp` returns an app with `server`, normalized `config`, a `cache` getter, and `start()` and
`stop()` methods. Call `await app.stop()` during shutdown to close the server and release app-owned resources.

## Configuration shape

The top-level `server` configures the local HTTP(S) listener. `firewall` is a map from mount path to
upstream registry and policy rules. Each path creates an independent registry profile.

Each profile needs a `registry` URL or array of URLs. Its optional `entrypoint` is the complete public
route URL used in rewritten tarball links, including the path, e.g. `https://packages.example.org/npm`.

### Server options

| Option | Default | Description |
| --- | --- | --- |
| `transport` | `'node'` | Built-in HTTP(S) or [optional µWS](#optional-µws-transport) with `'uws'` |
| `maxConnections` | Unlimited | Maximum open client connections per listener, including idle keep-alive connections |
| `host` | `127.0.0.1` | Address to bind |
| `port` | `8080` | Listener port, including `0` for an assigned port |
| `base` | `/` | Common URL mount prefix |
| `entrypoint` | Derived from scheme, host, and port | Public server URL used for generated links |
| `secure` | — | TLS key and certificate file paths |
| `healthcheck` | `/healthcheck` | Health endpoint path |
| `ready` | `/ready` with a warmup object, otherwise disabled | Startup readiness endpoint |
| `metrics` | `/metrics` | Live metrics path. Append `/snapshot` for the [cached digest](operations.md#health-metrics-and-logs). |
| `metricsInterval` | `1000` ms | Snapshot refresh period in whole milliseconds, from 1 to 2147483647. Setting `metrics` to `null` disables both endpoints and the timer. |
| `keepAliveTimeout` | `61000` ms | Node HTTP keep-alive timeout |
| `headersTimeout` | `62000` ms | Node HTTP headers timeout |
| `requestTimeout` | `30000` ms | Request deadline. Set to `0` to disable the timer. |

Set `healthcheck`, `ready` or `metrics` to `null` to disable that endpoint. The Node transport reads
TLS files when loading the config. µWS opens them when starting the listener.

Use your own TLS files. Relative paths start at the process working directory.

```js
const server = {
  host: '127.0.0.1',
  port: 8443,
  secure: {key: './private/key.pem', cert: './private/cert.pem'},
  entrypoint: 'https://packages.example.org'
}
```

Set `server.entrypoint` to the public origin when a reverse proxy changes the scheme, host or port.
The server appends the mount path unless a profile supplies its own `entrypoint`.

### Optional µWS transport

On a supported Node.js platform, install [uWebSockets.js](https://github.com/uNetworking/uWebSockets.js) alongside the firewall.

```sh
npm install uNetworking/uWebSockets.js#v20.72.0
```

```js
const server = {transport: 'uws', port: 8080}
```

The CLI and `app.start()` fail before warmup if the native module is missing or incompatible.
Omit `transport` or set it to `'node'` to use the built-in server even when µWS is installed.
Both transports use the same routes, policies and request deadline. µWS manages its own connection
timeouts and accepts up to 1 MiB per bulk advisory request by default.

### Other top-level options

| Option | Default | Description |
| --- | --- | --- |
| `agent` | Internal keep-alive HTTP(S) agents | Agent options object or caller-supplied agent instance |
| `performance` | [Per-app defaults](#performance) | Parsing, buffering and concurrency limits |
| `log.level` | `info` | Minimum log level |
| `packumentEncoding` | `gzip` | Request `gzip` or `identity` for registry metadata. Client compression is negotiated separately. |
| `zlib` | `node:zlib` | Module reference for compression support |
| `warmup` | `true` | [Startup package lists and local popularity](operations.md#startup-and-refresh). Boolean and numeric values retain legacy prefetch behavior. |
| `popularity` | Disabled | [Independent popularity provider](operations.md#popularity-provider). Set a bounded top-list limit to opt in. |
| `prefetch` | Legacy depth, off with a warmup object | [Dependency depth and total name limit](operations.md#dependency-prefetch) |
| `warmupLimit` | `128` | Fallback for `prefetch.limit` across all branches and levels |
| `refresh` | Off | Reload selected packages periodically, with `interval` in milliseconds |
| `cache` | `null` | Shared cache or [separate packument and audit providers](operations.md#per-entity-providers) |

For [file storage](operations.md#file-storage), specify `dir`, a positive `ttl` in minutes and a
positive integer `limit` in bytes. Relative paths start at the process working directory.
Set `memoryLimit` to keep frequently read files in memory. It defaults to zero bytes.

For a nearby mirror, benchmark `"packumentEncoding": "identity"` with `"cache": null`.
Uncompressed responses can save CPU at the cost of more network traffic and larger cache
entries. Check both metadata size limits. The proxy decodes according to the response header.

See [Operations](operations.md) for cache, warmup, logs, and monitoring. See
[Plugins](plugins.md) for plugin registration.

### Performance

Set only the fields you need in the top-level `performance` object. Each app has its own limits
and clears its semver caches on stop. Unless specified, values are integers from 1 to 2,147,483,647.
Options with a documented zero behavior also accept zero. Unknown keys and invalid values fail at startup.

| Option | Default | Effect |
| --- | ---: | --- |
| `versionCacheSize` | 256 | Parsed versions. Clears at capacity on the next miss. Zero disables reuse. |
| `rangeCacheSize` | 64 | Additional ranges for runtime rule edits and ad hoc checks. Evicts the oldest first. Zero also disables precompilation of configured ranges. |
| `packumentMaxBytes` | 0 | Maximum registry response body in bytes before decoding package metadata. Zero disables the limit. |
| `packumentMaxDecodedBytes` | 0 | Maximum package metadata JSON in bytes after decompression. Zero disables the limit. |
| `gzipLevel` | -1 | Native gzip level for client responses and outgoing compressed requests. Use -1 for the codec default, 0 for stored blocks or 1–9 for increasing compression effort. |
| `inflateMaxChunkBytes` | 262144 | Maximum requested output chunk for native gunzip. Zero uses the native default. |
| `proxyBufferBytes` | 16384 | Buffer known-length pass-through bodies up to this many bytes. Zero streams all nonempty bodies. |
| `inflateRatio` | 16 | Multiply compressed bytes by this value to estimate the output chunk size. |
| `inflateConcurrency` | 0 | Maximum simultaneous packument decompressions per app. Zero leaves scheduling to the codec. |
| `inflateQueueSize` | 128 | Maximum jobs waiting for a decompression slot. Zero disables waiting. |
| `inflateQueueBytes` | 16777216 | Total compressed bytes allowed to wait. Zero disables waiting. |
| `bulkMaxBytes` | 0 | Maximum body size in bytes for `POST /_check/bulk`. Zero keeps the transport default (no application limit on Node, 1 MiB on µWS). |
| `bulkConcurrency` | 32 | Concurrent package checks per bulk request. |
| `auditConcurrency` | 10 | Concurrent outbound advisory batches across all registries in one app. |
| `auditBatchSize` | 128 | Package names per advisory request. A full batch is ready immediately. |
| `auditBatchDelay` | 5 | Milliseconds to collect names for one registry. Zero sends each lookup separately. |
| `auditQueueSize` | 1024 | Names waiting for a batch or a slot. New lookups at capacity fail with HTTP 503. |
| `backgroundConcurrency` | 0 | Maximum packages being processed across warmup, refresh and dependency prefetch combined. Zero keeps their independent limits. |
| `warmupConcurrency` | 4 | Concurrent packages per startup or refresh pass. |
| `prefetchConcurrency` | 4 | Active dependency prefetches across all routes. |
| `prefetchQueueSize` | 128 | Additional dependency prefetches waiting for a slot. |

Native gunzip caps its chunk estimate at the configured chunk and decoded body limits.
The size in the gzip trailer can only reduce the estimate. The codec uses its default
chunk for smaller estimates. The decoded body limit applies across all gzip members.
Custom codecs keep their own settings.

For large packuments, try `"performance": {"inflateConcurrency": 2}` and compare RSS and p99
across [repeated runs](development.md#local-http-benchmark). A smaller limit can save memory
at the cost of throughput. Both queue limits apply only when concurrency is positive.
Concurrent reads sharing one compressed buffer use one slot. Requests, warmup and refresh
share the app's slots. If neither a slot nor queue space is available, the proxy returns
HTTP 503. On stop, waiting jobs are cancelled and active calls can finish.

Set both packument limits to bound individual metadata responses. For example, use
`{"performance":{"packumentMaxBytes":8388608,"packumentMaxDecodedBytes":67108864}}`
for 8 MiB on the wire and 64 MiB after decompression. Plain JSON must fit both limits.
An oversized response returns HTTP 502 and is not added to the cache. Existing cache entries
are checked when read. Tarball downloads and pass-through routes are unaffected.

Native gunzip enforces the decoded limit during decompression. A custom codec allocates its
own output before the proxy can check its size. These limits do not cap total process memory.

Client and background audit batches share the queue limits but use separate registry requests. Each batch holds
at most the smaller of `auditBatchSize` and `auditQueueSize`. Once dispatched, it occupies
one concurrency slot and leaves the queue. Stopping an app cancels waiting batches and active
startup or refresh requests. Dispatched client batches can finish. A restart gets a fresh queue.

Shorter delays reduce the wait on cache misses and can increase requests to the registry.
Compare both with the [cold audit benchmark](development.md#local-http-benchmark).

For large packages, measure both tail latency and peak RSS before increasing buffers or
concurrency. Use the [local benchmark](development.md#local-http-benchmark) with your package
sizes. The [prefetch depth and total name limit](operations.md#dependency-prefetch) still apply
to the entire dependency tree.

### Live concurrency limits

The host application can change a running instance through the JavaScript API. The proxy
exposes no HTTP write endpoint and runs no automatic tuning policy.

```js
const app = createApp({...config, performance: {...config.performance, inflateConcurrency: 4}})
await app.start()
const {revision, transitioning} = app.tune({backgroundConcurrency: 2, auditConcurrency: 6, inflateConcurrency: 2})
```

Only these three fields are accepted. Omitted values stay unchanged. Set `backgroundConcurrency`
to zero to remove the shared cap. `auditConcurrency` must stay positive. To tune decompression,
start with a positive `inflateConcurrency` and keep it positive. Zero delegates scheduling to
the codec, whose active jobs the proxy cannot count. Invalid changes throw before any limit changes.

Increasing a limit wakes queued work immediately. Decreasing it lets active jobs finish and
holds new jobs in the existing bounded queue until a slot opens. `transitioning` stays true while
any active count exceeds its target. A later update supersedes earlier targets. Call `app.tune({})`
to read the status or poll the [cached snapshot](operations.md#health-metrics-and-logs).
The app logs changes and the end of a transition at `info`. Restarting the same instance retains
the limits and resets the revision to zero. No values are written to disk.

### Connection pools

`server.maxConnections` limits incoming connections on Node and µWS. Each app owns separate HTTP
and HTTPS pools for outgoing requests to registries. With no `agent`, each pool uses keep-alive,
up to 1,000 sockets per origin, `keepAliveMsecs: 20000` and `timeout: 20000`.

Use `agent.http` or `agent.https` to override these defaults per protocol. Both inherit shared
options from `agent`. For example, the [sample config](../config.json) reserves more capacity for HTTPS.

```json
{
  "server": {"maxConnections": 2048},
  "agent": {
    "maxFreeSockets": 32,
    "maxPending": 256,
    "http": {"maxSockets": 64, "maxTotalSockets": 128},
    "https": {"maxSockets": 256, "maxTotalSockets": 512}
  }
}
```

`maxSockets` limits sockets per origin. `maxTotalSockets` limits the entire protocol pool
(Node.js 14.5+). `maxFreeSockets` limits idle keep-alive sockets per origin. Use positive integers.
The [Node agent](https://nodejs.org/api/http.html#agentrequests) queues excess requests.
`maxPending` caps the number waiting for sockets across all origins in one protocol pool.
At capacity, new upstream requests for that pool fail with HTTP 503 until a slot opens.
Requests already using sockets are excluded. Omit `maxPending` to leave the queue unlimited.
A flat `agent` object still replaces the defaults.
You manage the lifetime of an agent instance supplied directly.

## Multiple profiles

Save this as `firewall.cjs` to serve two profiles. Supply the private token through the environment
and restrict access to the private route.

```js
module.exports = {
  server: {port: 8080},
  firewall: {
    '/public': {
      registry: 'https://registry.npmjs.org',
      rules: [{policy: 'deny', age: [0, 7]}]
    },
    '/internal': {
      registry: 'https://packages.example.org/npm',
      token: process.env.NPM_TOKEN
    }
  }
}
```

Profiles are checked in declaration order. Put specific paths first. A final `*` profile matches
any first path segment and uses it as the mount path.

**Credential scope matters.** A profile token authorizes upstream metadata requests for every client
of that route. It takes precedence over client authorization. Without a token, ordinary metadata requests
forward the incoming authorization header.

With a registry array the proxy requests metadata from **all** listed registries in parallel using the
same authorization. It returns the first success in configuration order as soon as higher-priority
requests have failed. Lower-priority requests can still complete in the background.
Keep registries with different access boundaries on separate profiles. The built-in audit plugin also
sends package names to its configured registries.

## Presets

On `server`, firewall profile, and rule objects, `extends` or `preset` loads one or more JSON or
CommonJS references. These names are aliases. Arrays from preset data and local configuration are concatenated.

A preset should export an object for the section that loads it. File paths resolve from the
working directory. Presets load synchronously via `require`, in order, followed by local settings.
For example, save this as `rules.json`.

```json
{"rules": [{"policy": "deny", "name": "eventsource@1.1.0"}]}
```

Use `{registry: 'https://registry.npmjs.org', extends: './rules.json'}` for a profile.
Its inherited rules run before local rules. Top-level configuration does not load presets.

## JavaScript API

`createApp(config, options)` accepts an object or file path. The optional second argument accepts a
logger, cache implementation, and plugin map.

`app.start()` prepares plugin pipelines and starts the listener. `app.stop()` stops the listener and
releases app-managed resources. `app.server` is the Node HTTP(S) server by default. The µWS adapter
exposes `address()` and `listening` for inspecting the listener. `app.config` exposes
normalized configuration.

When popularity is enabled, `app.popularity?.top('/npm', 10)` returns a promise for ranked
`{name, count}` entries. See [Popularity provider](operations.md#popularity-provider).

### Check a package policy

`assertPolicy` loads package metadata and resolves to `allow`, `warn`, `deny` or `undefined` when
there is no decision. Pass an expected policy as the second argument to reject on a mismatch.

```js
import {assertPolicy} from 'npm-registry-firewall'

const options = {
  name: 'eventsource',
  version: '1.1.0',
  registry: 'https://registry.npmjs.org',
  rules: [{policy: 'deny', name: 'eventsource@1.1.0'}]
}

await assertPolicy(options, 'deny')
```

Options include `name`, `version`, `registry`, `rules`, and optional `token` and `plugins`.
`rules` may be a single rule or an array. `plugins` maps local names to functions. See
[Policies](policies.md) for rule fields and [Plugins](plugins.md) for plugin options.

## TypeScript

The package includes [type declarations](../src/main/js/index.d.ts) and exports `TPolicy`,
`TPlugin<Options>` and `TValidationContext<Options>`. See the [typed plugin example](plugins.md#trust-and-typescript).

## Migrating from 1.x

Replace the array of firewall entries with a map keyed by each entry's former `base` path.
Move cache configuration to the top level and supply options or a cache instance in place of a factory.
One app shares its server, agent settings, cache and logging across routes. Create separate apps for
different listeners.
