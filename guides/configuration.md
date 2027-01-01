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
| `secure` | Off | [TLS](#tls-and-public-urls) with your own files or `true` for local development. |
| `maxConnections` | Unlimited | Open client connections per listener, including idle keep-alive connections. Bun's legacy HTTP server counts from the first request. |
| `maxUrlBytes` | 4096 | Request target including mount path and query, before normalization or routing. Oversize returns HTTP 414. |
| `maxHeaderSize` | [Node default](https://nodejs.org/api/http.html#httpmaxheadersize) | Request header bytes. Node enforces this in its parser. µWS checks the combined names and values. Oversize returns HTTP 431. |
| `keepAliveTimeout`, `headersTimeout` | 61000, 62000 ms | Node HTTP keep-alive and header timeouts. |
| `requestTimeout` | 30000 ms | Total deadline after request headers, including uploads and streamed downloads. Zero disables the deadline. |
| `upstreamIdleTimeout` | 30000 ms | Maximum socket inactivity while waiting for registry headers or body data. Independent of the total deadline. |
| `healthcheck` | `/healthcheck` | Liveness path. |
| `ready` | `/ready` with a warmup object, otherwise off | [Readiness during startup](operations.md#startup-and-refresh). |
| `metrics` | `/metrics` | [Live metrics and cached snapshot](operations.md#health-metrics-and-logs). |
| `metricsInterval` | 1000 ms | Snapshot period in whole milliseconds, 1–2147483647. |

Set `healthcheck`, `ready` or `metrics` to `null` to disable it. Disabling metrics also stops
the snapshot timer. Restrict access to these endpoints when sharing a listener.

Native parsers can reject a request earlier. Node counts the URL towards its header budget.
Raising these limits cannot raise the native µWS parser limit. See also [body limits](#bulk-checks-and-advisories).

### TLS and public URLs

For local HTTPS, set `server.secure` to `true` and use `127.0.0.1`, `::1` or `localhost`.
The first configuration load creates a self-signed certificate and a private key in
`~/.npm-registry-firewall/tls/`. Restarts reuse the same pair for this OS user.
Keep `key.pem` private. With TLS enabled in the [quick start](../README.md#try-it-locally),
trust the certificate for one npm command with

```sh
NODE_EXTRA_CA_CERTS="$HOME/.npm-registry-firewall/tls/cert.pem" npm ping --registry=https://127.0.0.1:8080/npm/
```

The certificate lasts one year. To renew it, stop local instances, move the `tls`
directory aside, restart and update clients that copied `cert.pem`. An incomplete
pair stops startup. Remove any trust previously granted to the old bundled certificate.
On Deno, allow `--allow-sys=homedir` and grant read and write access to
`$HOME/.npm-registry-firewall` in addition to the normal app permissions.

For production, supply your own TLS files. Relative paths start in the working directory.
Node reads the files when loading the configuration and µWS opens them when starting the listener.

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
      rules: [{deny: {age: [0, 7]}}]
    },
    '/internal': {
      registry: 'https://nexus.example.org/repository/npm-group',
      proxyTarballs: true,
      forwardHeaders: ['Authorization', 'User-Agent', 'X-Client-ID']
    }
  }
}
```

**An array is a priority list with parallel requests.** Every listed registry receives the
metadata request with the same credentials. The first successful result in configuration
order wins once higher-priority requests fail. Shared metadata and audit reads can finish
for other clients. For private GET and HEAD requests, each complete success cancels
lower-priority reads. A client disconnect cancels all remaining private reads.
Use separate profiles for registries with different access boundaries.

### Request headers

Set `forwardHeaders` per profile. Names are case-insensitive. The proxy forwards values
the client actually sends. It cannot verify a client ID on behalf of the registry.

| Value | Client headers sent to the registry |
| --- | --- |
| Omitted | Only `Authorization` on metadata reads for package and tarball requests and on proxied downloads. |
| `[]` | None. |
| `['Authorization', 'X-Team']` | Only the listed headers, including on `_check` lookups, mirror probes and pass-through requests. |
| `'*'` | All eligible headers, **including cookies**. Use only with trusted registries. |

**Restrict access to token-backed profiles.** A configured `token` overrides client authorization
for metadata and proxied downloads and suppresses client authorization on other requests. Background startup
and refresh have no client headers. Dependency prefetch inherits the parent request's selection.
Audit plugin requests never inherit these headers.

The proxy controls the host, framing, compression, range and conditional headers. It excludes
[connection-specific fields](../src/main/js/http/headers.js) and drops forwarded headers on
cross-origin redirects. Explicit forwarding partitions metadata by the selected values and
sets `Vary: *` on filtered responses. Avoid high-cardinality fields such as request IDs.

### Response compression

The firewall serves filtered metadata as gzip or plain JSON according to
[`Accept-Encoding`](https://www.rfc-editor.org/rfc/rfc9110.html#section-12.5.3).
For proxied downloads it requests `identity` to avoid compressing an already compressed
`.tgz` again. If the client rules out `identity`, the registry chooses from the client's
accepted encodings. The firewall streams those bytes unchanged. No acceptable option
returns HTTP 406. An unexpected upstream `Content-Encoding` returns 502 before streaming.

### Private tarballs

By default the firewall redirects the client to the registry after checking the version.
If the registry also requires credentials for archives, set `proxyTarballs: true` as in
the [internal profile](#multiple-profiles). The firewall uses the metadata credentials
for archive probes and downloads. It streams the allowed archive with backpressure,
without caching it or waiting for the entire file. Account for the extra network traffic.

Scope the [npm token](https://docs.npmjs.com/cli/v11/configuring-npm/npmrc/#auth-related-configuration)
to the firewall's HTTPS endpoint. Use a read-only token for installs.

```ini
registry=https://firewall.example.org/internal/
//firewall.example.org/internal/:_authToken=${NPM_TOKEN}
```

## Presets

Set `extends` (alias `preset`) on `server` or a profile. To share rules, put them in a
profile preset. Pass one or more JSON or CommonJS paths relative to the working directory.
Presets load synchronously via `require` in order, followed by local settings. Arrays
concatenate, so inherited rules take precedence. Top-level configuration does not load presets.

For example, save this profile fragment as `rules.json`.

```json
{"rules": [{"deny": {"name": "eventsource@1.1.0"}}]}
```

Use `{registry: 'https://registry.npmjs.org', extends: './rules.json'}` as the profile.

## Other top-level options

| Field | Default | Purpose |
| --- | --- | --- |
| [`agent`](#connection-pools) | Per-protocol pools | Outgoing connections or a custom agent. |
| [`performance`](#performance) | Per-app limits | Memory, concurrency and queues. |
| [`log.level`](operations.md#log-context) | `info` | Minimum log level. |
| [`regexp`](policies.md#regular-expressions) | `strict` | Reject unsupported patterns before startup. Use `warn` to keep them during migration. |
| `packumentEncoding` | `gzip` | Request compressed metadata or `identity` from the registry. Client compression is independent. |
| `zlib` | `node:zlib` | Compression module reference. |
| [`cache`](operations.md#cache-and-warmup) | Off | Shared or separate metadata and audit stores. |
| [`warmup`](operations.md#startup-and-refresh) | `true` | An object selects startup packages. Boolean and numeric forms control legacy prefetch only. |
| [`popularity`](operations.md#popularity-provider) | Off | Track frequently requested packages. |
| [`prefetch`, `warmupLimit`](operations.md#dependency-prefetch) | Depends on `warmup` | Bound dependency traversal. |
| [`refresh`](operations.md#startup-and-refresh) | Off | Periodically reload selected packages. |

## Connection pools

[`server.maxConnections`](#server-options) limits incoming clients. For outbound requests,
each app has separate HTTP and HTTPS pools. Both default to `keepAlive: true`,
`maxSockets: 1000`, `keepAliveMsecs: 20000` and `timeout: 20000`.

Use `agent.registries` to give a registry its own sockets and queue. Use letters (A–Z, a–z),
digits, dots, hyphens or underscores for pool names. Limits apply in order
from shared `agent` settings to protocol overrides to named registry overrides.

```json
{
  "agent": {
    "maxFreeSockets": 32,
    "maxPending": 256,
    "http": {"maxSockets": 64, "maxTotalSockets": 128},
    "https": {"maxSockets": 256, "maxTotalSockets": 512},
    "registries": {
      "nexus": {"url": "https://nexus.example.org/repository/npm/", "maxSockets": 128},
      "npm": {"url": "https://registry.npmjs.org", "maxSockets": 16, "maxPending": 32}
    }
  }
}
```

Each request, including redirects, uses the longest matching base URL on the same origin.
Paths match whole segments. Unmatched URLs use the protocol pool. Profiles targeting
the same URL share a pool. Use HTTP(S) URLs without credentials, queries or fragments.

Each pool has independent limits. Use positive integers.

| Limit | Scope |
| --- | --- |
| `maxSockets`, `maxFreeSockets` | Open and idle sockets per origin within the pool. |
| `maxTotalSockets` | All sockets in this pool across origins (Node.js 14.5+). Defaults to unlimited. |
| `maxPending` | Requests waiting for sockets in this pool. Defaults to unlimited. When full, only requests that would need to wait receive HTTP 503. |

Built-in pools drop cancelled downloads and expired requests from the queue immediately.
At `maxTotalSockets`, socket pools can release an idle connection to another origin to free a slot.

For streaming on Bun, prefer 1.5 or later. Older fetch-backed clients (including 1.3.14)
can retain memory after interrupted downloads. On those clients, `maxSockets` and
`maxTotalSockets` limit concurrent requests, `active` counts requests and `idle` reports zero.

A flat `agent` object without `http`, `https` or `registries` replaces the firewall defaults
with [Node.js agent options](https://nodejs.org/api/http.html#new-agentoptions).
If you supply an agent instance, you own its lifetime.

## Performance

Set only the `performance` fields you need. Unknown keys and invalid values fail at startup.
Use integers from 1 to 2,147,483,647 unless a row specifies another range or a zero setting.
Measure [p99, CPU and peak RSS](development.md#local-http-benchmark) together.

### Metadata and compression

| Field | Default | Effect |
| --- | ---: | --- |
| `versionCacheSize` | 256 | Parsed versions. A miss at capacity clears the cache. Scans larger than the limit use free slots without evicting entries. Zero disables reuse. |
| `rangeCacheSize` | 64 | Additional ranges for ad hoc checks and rule edits. Evicts oldest first. Zero also disables precompilation of configured ranges. |
| `packumentMaxBytes` | 67108864 | Maximum metadata bytes on the wire (64 MiB). Zero disables this limit. |
| `packumentMaxDecodedBytes` | 134217728 | Maximum decoded metadata bytes (128 MiB). Zero disables this limit. |
| `packumentBudgetBytes` | 0 | App-wide limit on decoded metadata bytes in use. Zero disables the budget. |
| `proxyMaxBytes` | 536870912 | Maximum body bytes per proxied archive or pass-through response (512 MiB). Redirected downloads bypass the firewall. |
| `proxyBufferBytes` | 16384 | Buffer known-length pass-through bodies up to this size. Zero streams all nonempty bodies. |
| `gzipLevel` | -1 | Native gzip level for responses and outgoing requests. −1 uses the codec default, 0 stores blocks, 1–9 increase effort. |
| `inflateMaxChunkBytes` | 262144 | Maximum estimated native gunzip output chunk in bytes. Zero uses the codec default. |
| `inflateRatio` | 64 | Multiplier on compressed bytes when estimating the gunzip buffer size. |
| `inflateConcurrency` | 0 | Simultaneous metadata decompressions. Zero delegates scheduling to the codec. |
| `inflateSmallBytes` | 0 | Compressed size threshold for small jobs. Zero keeps FIFO order. |
| `inflateSmallSlots` | 0 | Target number of active small jobs when `inflateSmallBytes` is set. Zero alternates small and FIFO starts. |
| `inflateQueueSize` | 128 | Waiting jobs. Zero disables waiting. |
| `inflateQueueBytes` | 16777216 | Compressed bytes waiting. Zero disables waiting. |

Plain JSON must fit both the wire and decoded limits per response. The firewall
checks decoded metadata before caching and rechecks cached entries.

The firewall checks declared lengths before reading and counts bytes as they arrive,
including chunked responses. It rejects invalid, incomplete or oversized replies with
HTTP 502, upstream inactivity with 504 and a total deadline with 408. Once streaming
has started, it closes the connection instead. The firewall does not retry failed transfers.
On Bun's fetch-backed client, the parser can expose only the declared `Content-Length` bytes. The firewall
cannot detect extra bytes the parser discards.

Native gunzip enforces the decoded limit across gzip members during decompression.
The firewall multiplies the compressed size by `inflateRatio` and caps the estimate
at `inflateMaxChunkBytes` and the decoded limit. The final gzip member's reported
size can lower the estimate. Native buffers can shrink to 4 KiB for small responses.
A custom codec allocates its output before the size check.

The budget counts native gzip output as chunks arrive and plain or custom-decoded JSON
before parsing. Readers sharing a parse count once until the last evaluation finishes.
Exceeding the budget returns HTTP 503, even with caching disabled. Allow extra memory
for codec buffers, parsed objects, caches and responses when sizing the process.

With positive `inflateConcurrency`, client and background work share slots. One buffer
uses one slot. Both queue limits apply. A full queue returns HTTP 503. Shutdown cancels
waiting jobs and lets active client calls finish. Cancelling a warmup or refresh also
stops its active native gunzip streams.

A positive `inflateSmallSlots` gives the oldest small job priority while the active
count is below target. After `inflateConcurrency` consecutive small starts from the
queue, the oldest job overall gets a turn. An empty queue resets the count.
Either size can use all free slots.

### Bulk checks and advisories

| Field | Default | Effect |
| --- | ---: | --- |
| `bulkMaxBytes` | 1048576 | Incoming request body bytes, including chunked uploads. Only [bulk checks](operations.md#verify-a-decision) parse JSON. Zero selects the same 1 MiB default. |
| `bulkMaxEntries` | 4096 | Maximum array length per bulk request, before grouping duplicates. |
| `bulkConcurrency` | 32 | Concurrent package checks per bulk request. |
| `auditConcurrency` | 10 | Active advisory batches across all registries. |
| `auditMaxBytes` | 8388608 | Maximum advisory response size (8 MiB), checked both before and after decoding. |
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
  rules: [{deny: {name: 'eventsource@1.1.0'}}]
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
