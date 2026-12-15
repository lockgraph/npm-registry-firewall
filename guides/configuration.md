# Configuration and API

[Home](../README.md) · [Listener](#server-options) · [Profiles](#multiple-profiles) · [Options](#other-top-level-options) · [Pools](#connection-pools) · [Performance](#performance) · [API](#javascript-api)

## Load a configuration

Pass a [JSON file](../README.md#try-it-locally) or a CommonJS module exporting an object
as the first CLI argument. Use `.cjs` for regular expressions, functions or environment
variables. Only load trusted configuration and [plugins](plugins.md).

From a source checkout, run `node src/main/js/cli.js ./firewall.json` or substitute `bun` for `node`.

## Configuration shape

The two required objects are `server` for the listener and `firewall` for the mapping from
mount paths to [registry profiles](#multiple-profiles). Use `server: {}` for the defaults.
All profiles share this app's listener, pools, stores and logger.

### Server options

| `server` field | Default | Purpose |
| --- | --- | --- |
| `host`, `port` | `127.0.0.1`, `8080` | Bind address and port. Use `0` for an assigned port. |
| `transport` | `node` | Built-in HTTP(S) or [`uws`](#optional-µws-transport). |
| `base` | `/` | Prefix for registry and operational routes. |
| `entrypoint` | Configured scheme, host and port | Public origin for generated tarball links. |
| `secure` | Off | TLS key and certificate paths. |
| `maxConnections` | Unlimited | Open client connections per listener, including idle connections. |
| `keepAliveTimeout`, `headersTimeout` | 61000, 62000 ms | Node HTTP keep-alive and header timeouts. |
| `requestTimeout` | 30000 ms | Request deadline. Zero disables it. |
| `healthcheck` | `/healthcheck` | Liveness path. |
| `ready` | `/ready` with a warmup object, otherwise off | [Readiness during startup](operations.md#startup-and-refresh). |
| `metrics` | `/metrics` | [Live metrics and cached snapshot](operations.md#health-metrics-and-logs). |
| `metricsInterval` | 1000 ms | Snapshot period in whole milliseconds, 1–2147483647. |

Set `healthcheck`, `ready` or `metrics` to `null` to disable it. Disabling metrics also stops
the snapshot timer. Restrict access to these endpoints when sharing a listener.

### TLS and public URLs

Behind a reverse proxy, set `server.entrypoint` to the origin clients use. The firewall appends
the mounted path. A profile's own `entrypoint` overrides the entire URL, including the path.
With `port: 0`, set a public URL explicitly or generated links will contain `:0`.

```js
const server = {
  port: 8443,
  secure: {key: './private/key.pem', cert: './private/cert.pem'},
  entrypoint: 'https://packages.example.org'
}
```

Supply your own TLS files. Relative paths start in the working directory. Node reads the files
when loading the configuration and µWS opens them when starting the listener.

### Optional µWS transport

On a supported Node.js platform, install [uWebSockets.js](https://github.com/uNetworking/uWebSockets.js)
alongside the firewall and set `server.transport` to `"uws"`.

```sh
npm install uNetworking/uWebSockets.js#v20.72.0
```

Installation alone leaves the Node listener active. Selecting µWS with a missing or incompatible
native module fails before warmup. µWS manages its own connection timeouts.

## Multiple profiles

Each profile requires a `registry` URL or ordered array of URLs. `rules` accepts a single
[rule](policies.md) or an array. Put specific paths first. The first matching profile handles
the request. A final `*` uses the first path segment as its mount.

```js
// firewall.cjs
module.exports = {
  server: {},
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

**Restrict access to token-backed routes.** Every client on that route can trigger metadata
reads with the configured `token`. It overrides client authorization. Without it, metadata
reads for package and tarball requests forward the client's `Authorization` header.
[`_check`](operations.md#verify-a-decision) and startup reads use only the profile token.

**An array is a priority list with parallel requests.** Every listed registry receives the
metadata request with the same credentials. The first successful result in configuration
order wins once higher-priority requests fail. Other requests can still finish.
Use separate profiles for registries with different access boundaries.

## Presets

On `server`, a profile or a rule, `extends` and `preset` are aliases. Give either one or more
JSON or CommonJS references. Presets load synchronously via `require` in order, followed by
local settings. Paths start in the working directory. Arrays concatenate, so inherited
rules take precedence. Top-level configuration does not load presets.

For example, save this profile fragment as `rules.json`.

```json
{"rules": [{"policy": "deny", "name": "eventsource@1.1.0"}]}
```

Use `{registry: 'https://registry.npmjs.org', extends: './rules.json'}` as the profile.

## Other top-level options

| Field | Default | Purpose |
| --- | --- | --- |
| [`agent`](#connection-pools) | Per-protocol pools | Outgoing connections or a custom agent. |
| [`performance`](#performance) | Per-app limits | Memory, concurrency and queues. |
| [`log.level`](operations.md#log-context) | `info` | Minimum log level. |
| `packumentEncoding` | `gzip` | Request compressed metadata or `identity` from the registry. Client compression is independent. |
| `zlib` | `node:zlib` | Compression module reference. |
| [`cache`](operations.md#cache-and-warmup) | Off | Shared or separate metadata and audit stores. |
| [`warmup`](operations.md#startup-and-refresh) | `true` | An object selects startup packages. Boolean and numeric forms control legacy prefetch only. |
| [`popularity`](operations.md#popularity-provider) | Off | Track frequently requested packages. |
| [`prefetch`, `warmupLimit`](operations.md#dependency-prefetch) | Depends on `warmup` | Bound dependency traversal. |
| [`refresh`](operations.md#startup-and-refresh) | Off | Periodically reload selected packages. |

## Connection pools

Each app creates separate HTTP and HTTPS agents with `keepAlive: true`, `maxSockets: 1000`,
`keepAliveMsecs: 20000` and `timeout: 20000`. Protocol overrides inherit those defaults,
then shared `agent` settings. A flat options object replaces the defaults. If you supply
an agent instance, you own its lifetime.

```json
{
  "agent": {
    "maxFreeSockets": 32,
    "maxPending": 256,
    "http": {"maxSockets": 64, "maxTotalSockets": 128},
    "https": {"maxSockets": 256, "maxTotalSockets": 512}
  }
}
```

Use positive integers. `maxSockets` and `maxFreeSockets` cap open and idle sockets per origin.
`maxTotalSockets` caps the protocol pool across origins (Node.js 14.5+).
`maxPending` bounds [requests waiting for sockets](https://nodejs.org/api/http.html#agentrequests)
across that pool. At capacity new requests fail with HTTP 503. Omit it for an unlimited queue.

## Performance

Set only the `performance` fields you need. Unknown keys and invalid values fail at startup.
Use integers from 1 to 2,147,483,647 unless a row specifies another range or a zero setting.
Measure [p99, CPU and peak RSS](development.md#local-http-benchmark) together.

### Metadata and compression

| Field | Default | Effect |
| --- | ---: | --- |
| `versionCacheSize` | 256 | Parsed versions. Clears on the next miss at capacity. Zero disables reuse. |
| `rangeCacheSize` | 64 | Additional ranges for ad hoc checks and rule edits. Evicts oldest first. Zero also disables precompilation of configured ranges. |
| `packumentMaxBytes` | 0 | Maximum registry body bytes before decoding. Zero disables the limit. |
| `packumentMaxDecodedBytes` | 0 | Maximum metadata JSON bytes after decoding. Zero disables the limit. |
| `proxyBufferBytes` | 16384 | Buffer known-length pass-through bodies up to this size. Zero streams all nonempty bodies. |
| `gzipLevel` | -1 | Native gzip level for responses and outgoing requests. −1 uses the codec default, 0 stores blocks, 1–9 increase effort. |
| `inflateMaxChunkBytes` | 262144 | Maximum estimated native gunzip output chunk in bytes. Zero uses the codec default. |
| `inflateRatio` | 16 | Multiplier on compressed bytes for chunk estimation. |
| `inflateConcurrency` | 0 | Simultaneous metadata decompressions. Zero delegates scheduling to the codec. |
| `inflateQueueSize` | 128 | Waiting jobs. Zero disables waiting. |
| `inflateQueueBytes` | 16777216 | Compressed bytes waiting. Zero disables waiting. |

**Set both body limits** to bound a single metadata response. For example, `8388608` and
`67108864` allow 8 MiB on the wire and 64 MiB decoded. Plain JSON must fit both limits.
Oversized metadata returns HTTP 502 and skips storage. Reads recheck cached entries.
These limits exclude archives and pass-through routes.

Native gunzip enforces the decoded limit across gzip members during decompression.
The configured chunk cap, decoded limit and gzip trailer can reduce the chunk estimate.
Small estimates use the codec default. A custom codec allocates its output before the size check.

With positive `inflateConcurrency`, client and background work share slots. One buffer
uses one slot. Both queue limits apply. A full queue returns HTTP 503. Shutdown cancels
waiting jobs and lets active calls finish.

### Bulk checks and advisories

| Field | Default | Effect |
| --- | ---: | --- |
| `bulkMaxBytes` | 0 | Maximum JSON body bytes for [bulk checks](operations.md#verify-a-decision). Zero keeps transport defaults, unlimited on Node and 1 MiB on µWS. |
| `bulkConcurrency` | 32 | Concurrent package checks per bulk request. |
| `auditConcurrency` | 10 | Active advisory batches across all registries. |
| `auditBatchSize` | 128 | Names per batch. A full batch is ready immediately. |
| `auditBatchDelay` | 5 | Milliseconds to collect names for one registry. Zero sends separate lookups. |
| `auditQueueSize` | 1024 | Names waiting for a batch or slot. At capacity new lookups fail with HTTP 503. |

A batch holds at most the smaller of `auditBatchSize` and `auditQueueSize`. Dispatch frees
queue space and occupies one slot. Client and background batches share limits.
Shutdown cancels queued batches and active startup or refresh requests. Dispatched client
batches can finish.

### Background work

| Field | Default | Effect |
| --- | ---: | --- |
| `backgroundConcurrency` | 0 | Packages across startup, refresh and prefetch combined. Zero keeps independent limits. |
| `warmupConcurrency` | 4 | Packages per startup or refresh pass. |
| `prefetchConcurrency` | 4 | Active dependency prefetches across profiles. |
| `prefetchQueueSize` | 128 | Additional dependency prefetches waiting for a slot. |

One package may trigger multiple upstream requests. A shared limit cannot reserve sockets
for clients. [Dependency traversal limits](operations.md#dependency-prefetch) apply separately.

## JavaScript API

`createApp(config, options)` accepts a file path or object. Use the optional second argument
to inject a [logger](operations.md#log-context), [cache](operations.md#cache-ownership),
[popularity provider](operations.md#popularity-provider) or [plugin map](plugins.md#register-plugins).

```js
import {createApp} from 'npm-registry-firewall'

const app = createApp('./firewall.json')
await app.start()
```

`app.config` holds normalized settings. `app.server` exposes the Node HTTP(S) server or a
µWS adapter with `address()` and `listening`. `await app.stop()` closes the listener and
releases app-owned resources.

The CLI and `npm-registry-firewall/core` pass context explicitly. Use the root entry point
for middleware with `(req, res, next)` or extensions that call `getCtx()`, `getConfig()` or
`getCache()` across awaits. It supplies the compatibility context through `AsyncLocalStorage`.

### Check a package policy

Use `assertPolicy` without starting a server. It loads metadata and resolves to the
[decision](policies.md#decisions-and-ordering) or `undefined`. Pass an expected policy
as the second argument to reject on mismatch. Options also accept `token` and `plugins`.

```js
import {assertPolicy} from 'npm-registry-firewall'

await assertPolicy({
  registry: 'https://registry.npmjs.org',
  name: 'eventsource',
  version: '1.1.0',
  rules: [{policy: 'deny', name: 'eventsource@1.1.0'}]
}, 'deny')
```

### Live concurrency limits

Only the host application can change a running app's limits. There is no HTTP write endpoint.

```js
const app = createApp({...config, performance: {...config.performance, inflateConcurrency: 4}})
await app.start()
const {revision, transitioning} = app.tune({
  backgroundConcurrency: 2, auditConcurrency: 6, inflateConcurrency: 2
})
```

Only these three fields can change. Omitted values stay unchanged. Decompression must start
and remain at a positive limit to support tuning. Invalid patches throw before applying changes.

Raising a limit wakes queued work. Lowering it lets active jobs finish. `transitioning` stays
true while any active count exceeds the latest target. Read status with `app.tune({})` or the
[metrics snapshot](operations.md#health-metrics-and-logs). Changes and completed transitions
are logged at `info`. Restarting the same instance retains limits and resets the revision.
Changes stay in memory.

### TypeScript

See the [public declarations](../src/main/js/index.d.ts) and [typed plugin](plugins.md#trust-and-typescript).

## Migrating from 1.x

Key `firewall` by each former entry's `base` path. Move `cache` to the top level and replace
the factory with options or a cache instance. Use a separate app for each listener.
