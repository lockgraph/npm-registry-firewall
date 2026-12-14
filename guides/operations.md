# Operations

[Home](../README.md) · [Configuration](configuration.md) · [Policies](policies.md) · [Development](development.md)

## Verify a decision

With the [quick start](../README.md#try-it-locally) running, check a single version or send an array of
`name@version` strings. A scoped name keeps its leading `@`.

```sh
base=http://127.0.0.1:8080/npm
curl -sS "$base/_check/eventsource/1.1.0"
curl -sS "$base/_check/bulk" -H 'Content-Type: application/json' \
  -d '["eventsource@1.1.0","eventsource@1.1.1"]'
```

Both responses should be `{"eventsource@1.1.0":"deny"}`. The response includes only explicit decisions.
An absent key can mean that the version is missing or that no rule matched it. Check the registry metadata
if you need to distinguish the two. A route token also applies to `_check`. This endpoint does not forward
the client's authorization header.

Bulk checks validate the array before contacting a registry. Malformed entries return HTTP 400.
Set `performance.bulkMaxBytes` to cap the incoming JSON body on either transport. For example,
`1048576` allows 1 MiB including whitespace. Larger requests return HTTP 400 before package
checks start. The limit also applies to chunked uploads.

Within one request, built-in rules including audit evaluate each package once for all requested
versions. Age rules, custom filters and external plugins retain separate evaluations per entry.
Each request can have up to 32 package checks in flight by default (`performance.bulkConcurrency`).
An immediate hit in the decision cache leaves that capacity available for other packages.

| Symptom | Check |
| --- | --- |
| A denied version still installs | Check the registry URL used by the client, scoped overrides, lockfile URLs and the client's local cache. |
| A rule seems to have no effect | Check earlier decisions, including `allow` and `warn`, and inspect plugin errors in the log. |
| Metadata returns `404` | Check `_check` for a known version. The package may have no visible versions left. |
| Tarball links point to the wrong host | Check `server.entrypoint` and the route's `entrypoint`. The latter must include the public route path. |
| Audit checks return `502` | Check the registry's bulk advisory response and [range limits](policies.md#npm-audit-rules). |
| Audit checks return `503` | Check registry latency, the [audit queue](configuration.md#performance) and [connection pool limits](configuration.md#connection-pools). |
| Compressed metadata returns `503` | If `performance.inflateConcurrency` is enabled, check the [waiting job and byte limits](configuration.md#performance). |

## Cache and warmup

Concurrent requests can share work even with `cache: false`. Routes with overlapping
registry lists share pending metadata reads for the same registry, package and upstream
credentials. They also share pending tarball HEAD probes by URL. Each route keeps its own
registry priority and filtering rules. Both success and failure release the pending entry.
Startup and refresh runs use separate pending requests so cancellation cannot interrupt clients.

Each shared registry read gets its own `server.requestTimeout` from dispatch, including time
waiting for a socket. Joining a read leaves its deadline unchanged. A client disconnect
ends its private download but lets shared reads finish for other clients. Setting the
deadline to zero disables this timer. Stopping the app still cancels its pending reads.

Storage is off by default. Choose a shared cache or [separate providers](#per-entity-providers).
Use these top-level options to warm a project's packages, prefetch direct dependencies on demand
and refresh the selected packages every four minutes.

```json
{
  "cache": {"ttl": 5, "evictionTimeout": 1, "limit": 67108864},
  "warmup": {
    "packages": {"/npm": ["eventsource", "@team/utils"]},
    "popular": 100,
    "blocking": false,
    "timeout": 30000
  },
  "popularity": {"limit": 100, "file": "./private/top.json"},
  "prefetch": {"depth": 1, "limit": 128},
  "refresh": {"interval": 240000}
}
```

### Startup and refresh

- `warmup.packages` lists package names per firewall path. With one path, a flat array also works.
  The proxy uses the route's configured token and runs plugin warmup hooks. It never follows
  dependencies during startup or refresh.
- `warmup.popular` adds up to N names from the popularity provider per route during startup and
  refresh. It defaults to zero and is capped by `popularity.limit`.
- `refresh.interval` in milliseconds enables periodic reloads, even for live cache entries.
  Set `refresh.packages` to replace the fixed startup list for these passes. The selected top N
  still applies. Refresh also works on its own with an explicit list.

By default the server accepts requests during startup. With a warmup object, `GET /ready` returns
503 until the first pass ends, then 200. `/healthcheck` stays available. Set `blocking: true`
to delay listening instead. Both modes are best effort. A failed package is logged and skipped.
The timeout defaults to 30,000 ms per pass. On timeout or shutdown, the proxy cancels
the pass's registry requests and removes its queued audit checks. Client audit requests
use separate batches. Custom hooks and cache providers may still finish after the deadline.
Refresh passes never overlap. If the HTTP agent still has cancelled requests waiting for
a socket, the next pass waits for them to leave the queue. Readiness and shutdown do not
wait for that queue. `performance.warmupConcurrency` defaults to four packages per pass.

To derive a list locally in a CommonJS config, read the root dependencies of an npm v2/v3
lockfile. Only send names to a registry authorized to receive them.

```js
const root = require('./package-lock.json').packages['']
const packages = Object.keys({...root.dependencies, ...root.devDependencies})
const warmup = {packages}
```

### Popularity provider

Enable local counting with `popularity: {limit: 100}` or a positive `warmup.popular`.
Counting works even with caching and warmup disabled. The proxy counts successful client
metadata lookups per route and skips requests that forward the client's own authorization.
Background loads never count. The ranking is available through the JavaScript API only.

```js
const app = createApp({...config, popularity: {limit: 100, file: './private/top.json'}})
await app.start()
const top = await app.popularity.top('/npm', 10) // [{name: 'eventsource', count: 42}, ...]
```

- `app.popularity` is undefined when disabled. The maximum number of results defaults to
  `warmup.popular` if positive, otherwise 100. Set `popularity.limit` to keep a larger ranking
  than the subset you warm.
- The built-in provider keeps at most twice the limit in memory per route. When full, it
  halves counts and drops one-off entries. Counts are approximate.
- With `file`, a graceful stop saves the top entries and counts. Use a private file per instance
  and create its parent directory first. Package names are stored in plain text. The CLI handles
  SIGINT and SIGTERM. `warmup.history` remains a file alias. Legacy names start with count 1.

To share rankings across instances, inject a provider with `createApp(config, {popularity: adapter})`
or set `popularity.provider` in the config. Omit `file`. See the [Redis example](../examples/README.md#shared-package-ranking).

| Method | Contract |
| --- | --- |
| `record(key, name)` | Increment one package's count atomically. |
| `top(key, limit)` | Return up to `limit` entries as `{name, count}` in descending order, using positive integer counts. |

Both methods can be asynchronous. The opaque key is scoped to the route, ordered registries and
route token. Keep each store bounded and set client timeouts. Recording never waits for a remote
write. At 64 outstanding writes per app the proxy skips new observations. Shutdown waits up to
one second for outstanding writes. You own the provider and its connection.

### Dependency prefetch

`prefetch.depth` counts dependency levels. Set it to 1 for direct dependencies or 2 for one
more level. `prefetch: false` disables the walk. With a startup object it is off by default.
`prefetch.limit` caps distinct names across the whole tree per request, including hits and
excluding the root. It defaults to 128. Zero disables dependency loading.

With a bounded memory cache, a cached response can skip the dependency walk when all direct
dependencies within budget are already present. The proxy checks again at the earliest expiry
or after a cache entry is removed or replaced.

Existing configurations keep their behavior. A numeric `warmup` sets prefetch depth, `false`
disables it, and `true` (the legacy default) allows any depth. `warmupLimit` remains the fallback
for `prefetch.limit`. Explicit prefetch settings take precedence.

The proxy stores upstream metadata, usually compressed, and audit responses.
Routes can share metadata when the package, ordered registries and authorization match.
Concurrent built-in checks share parsing and version validation. Each route rewrites its own URLs.
Audit responses are shared by package and audit endpoint. Simultaneous reads share in-flight work.

The shared cache uses `ttl` in minutes for metadata and one hour for audit responses.
`evictionTimeout` sets the sweep interval in minutes and defaults to `ttl`. Reads also check expiry.
`limit` caps estimated value bytes and defaults to unlimited for memory storage.
Empty values such as an empty advisory list count towards the limit by key size
(at least one byte). Allow extra memory for object overhead, sockets and in-flight work.

For static rules, simultaneous requests on the same route can share the rendered response.
An in-memory cache with a finite `limit` can also retain one rendered response (including gzip)
and one table of version decisions per source entry. Tarball and `_check` requests can share that
table when their source, authorization and static rules match. The table and rendered bytes count
against the same limit and expire with the source. A different route, entrypoint or policy requires
a fresh render. Age rules, custom filters, plugins and audit checks run on each request.

The byte limit excludes keys, object overhead, parsed ranges and in-flight work. Leave room for these
when sizing the process. A value that does not fit is served without caching it or prefetching its
dependencies. Entries that expire without a read count towards the limit until the next sweep.

Each walk remembers visited packages even if the cache evicts them. With `warmup: true` and
`warmupLimit: 10`, a chain can reach ten dependencies, or two branches can share those ten slots.
This only bounds the proxy's background work. It leaves package metadata and npm's dependency
resolution unchanged.

Each app defaults to four active dependency prefetches and 128 waiting. Tune
[`performance.prefetchConcurrency` and `performance.prefetchQueueSize`](configuration.md#performance)
independently. Duplicate keys share a slot.
A full queue skips additional work. Client requests bypass the queue.

If registry requests queue up during warmup, try `"performance": {"backgroundConcurrency": 2}`
with a four-socket pool. This limits startup, refresh and dependency prefetch to two packages
in total across all routes. A package can trigger several upstream requests, so the limit cannot
guarantee a free socket. Compare client p99 and warmup duration before changing the limit.
Lower limits can cause a pass to reach its timeout.

### File storage

Set `cache.dir` to keep registry metadata and audit responses across restarts. Leave it out for
in-memory storage. Use a dedicated private directory outside version control for each running
instance. Filenames are hashed, but file contents can include private package data in plain text.

```json
{
  "cache": {"dir": "./.cache/npm-firewall", "ttl": 5, "limit": 67108864},
  "warmup": 1
}
```

The app scans the directory at startup and keeps an index in memory. Reads and writes during
requests are asynchronous. Each entry keeps its original expiry. Files contain upstream data only.
Tarballs and policy decisions are never stored.

The required `limit` counts stored file bytes. Allow extra space for a temporary file during writes
and filesystem overhead. At most 16 writes can be pending. Additional responses skip storage.
Invalid configuration or a failed directory scan stops startup. Missing or corrupt files count
as misses. A failed write logs a warning and the proxy still serves the response.

### Keeping popular packages in memory

Set `cache.memoryLimit` alongside `cache.dir` to serve repeated reads from memory. This example
allows 64 MiB on disk and 8 MiB of frequently read values in memory.

```json
{"cache": {"dir": "./.cache/npm-firewall", "ttl": 5, "limit": 67108864, "memoryLimit": 8388608}}
```

The proxy keeps a value in memory after two successful disk reads. Writes and `has()` checks
do not count. To make room it drops the least recently read values from memory, keeping their
files intact. Values larger than the budget stay on disk. A restart clears the in-memory copies.

The budget uses encoded file sizes. Allow extra memory for decoded objects and the index.
Reads from memory skip disk checks and preserve the original expiry. Use `await app.cache.del(key)`
to invalidate both copies. Setting `memoryLimit` to `0` (the default) disables this layer.

## Cache ownership

Each app owns its built-in cache. Inspect it with `app.cache`. Stopping the app releases in-memory
values, the sweep timer and queued prefetches. Active fetches can finish. With file storage,
`await app.stop()` drains pending writes and leaves completed files on disk.

For external storage pass `createApp(config, {cache})`. You own its lifetime. Reuse an instance to
share stored values across apps. Preserve the original value shapes, including binary buffers.

| Method | Contract |
| --- | --- |
| `has(key)` | Return whether the key is live. |
| `get(key)` | Return the value or `null` or `undefined` for a miss, including expiry since `has`. |
| `add(key, value, ttl)` | Store a value. The optional TTL is in milliseconds. Use your own default when omitted. |
| `del(key)` | Remove the key. |

These methods can be asynchronous. Optional synchronous `size()` and `byteLength()` supply metrics.
Inside a request, `getCache()` returns the app's cache. Outside an app, `getCache({ttl, evictionTimeout})`
uses a standalone cache with **millisecond** settings. Call `await stopCache()` to release it.

### Per-entity providers

Configure packument and audit storage independently. Built-in `ttl` values use minutes. Audit entries
live for one hour unless an audit TTL is explicitly configured. Injected adapters use `add`, `get`,
`has` and `del`, which may be synchronous or asynchronous. Their `add` receives TTL in milliseconds,
including the one-hour audit TTL. Omit a provider or set it to `null` to disable that storage. The
legacy flat cache options remain supported. Use separate directories for two file stores.
The second argument's `cache` replaces the configured cache in full.

```js
const app = createApp({...config, cache: {packument: {ttl: 5}, audit: auditAdapter}})
const externalApp = createApp(config, {
  cache: {packument: s3Adapter, audit: redisAdapter}
})
```

Packuments are `{buffer: Buffer, headers}`. Audit values are raw npm advisory arrays, keyed by
package and audit endpoint. Inspect concrete stores at
`app.caches.packument` and `app.caches.audit`. The shared `app.cache` dispatches operations by key. No adapter
SDKs are bundled. These stores can contain private package metadata and audit data, so protect
external storage and its credentials accordingly.

## Health, metrics and logs

```sh
curl -sS http://127.0.0.1:8080/healthcheck
curl -sS http://127.0.0.1:8080/metrics/snapshot
curl -sS http://127.0.0.1:8080/metrics
```

The health endpoint returns `{"status":"OK"}` while the server is responding. Use a package check to
verify upstream connectivity. All paths are relative to `server.base`. Restrict access to operational
endpoints, including the entire metrics subtree, when sharing the proxy.

Poll `GET /metrics/snapshot` for dashboards. The app builds one JSON buffer at startup and every
`server.metricsInterval` milliseconds (default 1000). Reads skip collection, request logging and
response counters. Check `timestamp` (Unix milliseconds) against `intervalMs` for freshness.
A failed collection leaves the last good snapshot available. Until the first successful collection
the endpoint returns HTTP 503.

| Snapshot field | Meaning |
| --- | --- |
| `ready` | Startup readiness at collection time. Use the live readiness endpoint for routing. |
| `tuning` | [Live limits](configuration.md#live-concurrency-limits) revision and `transitioning` flag. Compare active counts and targets in `queues`. Short transitions can finish between samples. |
| `responses`, `errors` | Responses and HTTP 5xx responses since this app started. Divide changes by elapsed seconds to get rates. |
| `cache` | Cumulative source lookups (`hits`, `misses`) and reused responses or decision tables (`viewHits`). `inFlight` counts current shared work keys outside startup and refresh. |
| `pools.http`, `pools.https` | Active and idle sockets and queued requests across origins. `maxSockets` is per origin. `maxTotalSockets` and `maxPending` apply per pool. Unbounded or unknown limits are `null`. A supplied agent appears under `pools.external`. |
| `queues` | Background packages running and waiting, prefetch workers and backlog, audit batches running and names queued, and decompression jobs and queued bytes (`inflate` is `null` when disabled). |
| `metrics` | The fields below, with timing samples local to this app. CPU and memory are process-wide. |

| Metric | Meaning |
| --- | --- |
| `cache-size`, `cache-byte-length` | Stored entries and estimated bytes for this app |
| `cache-memory-size`, `cache-memory-byte-length` | File cache entries retained in memory and their encoded bytes |
| `http-time-p95` | Milliseconds to receive upstream response headers |
| `response-time-p95` | Milliseconds to finish handling timed requests such as package metadata |
| `memory-usage-rss`, `memory-usage-heap-used` | Process memory in bytes |
| `cpu-usage-user`, `cpu-usage-system` | Cumulative process CPU time in microseconds |

Timing series appear after the first sample and report p50, p75, p95 and p99 over the last
1,024 observations. The live `GET /metrics` endpoint keeps its flat format and process-wide timings.
In JavaScript use `getPercentiles('response-time', [0.5, 0.95, 0.99])` or `getMetricsDigest()`.

### Log context

Set `log.level` to `trace`, `debug`, `info` (default), `warn` or `error`. Built-in logs include an
`appId` for the lifetime of the app. Use `scope` to distinguish related work.

| Scope | Correlation |
| --- | --- |
| `app` | Server lifecycle and cache maintenance have no client or request ID. |
| `request` | A new `traceId` and `clientIp` identify each incoming request. |
| `prefetch` | Background dependency loads keep the initiating request's `traceId`. |
| `warmup`, `refresh` | Each pass has its own `traceId`. Set `debug` to log pass boundaries. |
| `audit` | A batch covering multiple traces has its own ID and a `traceIds` list of contributing traces. |

For custom formatting pass a logger when creating the app.

```js
import {createApp, createLogger} from 'npm-registry-firewall'

const logger = createLogger({extra: {service: 'npm-proxy'}})
const app = createApp('./firewall.json', {logger})
await app.start()
```
