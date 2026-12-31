# Operations

[Home](../README.md) · [Check a decision](#verify-a-decision) · [Storage](#cache-and-warmup) · [Warmup](#startup-and-refresh) · [Monitoring](#health-metrics-and-logs) · [Troubleshooting](#troubleshooting)

## Verify a decision

With the [quick start](../README.md#try-it-locally) running, use `GET /_check/<name>/<version>`
for one release or send an array of `name@version` strings to the profile's bulk endpoint.
Keep the leading `@` for scoped packages.

```sh
base=http://127.0.0.1:8080/npm
curl -sS "$base/_check/bulk" -H 'Content-Type: application/json' \
  -d '["eventsource@1.1.0","eventsource@1.1.1"]'
# {"eventsource@1.1.0":"deny"}
```

**Only explicit decisions appear.** A missing key can mean either an unknown version or
no matching rule. Check upstream metadata to distinguish them. For private packages,
check the [profile credentials](configuration.md#multiple-profiles) used by `_check`.

Bulk requests validate the input before registry access. Malformed entries, oversized
bodies and too many entries return HTTP 400. [Body and concurrency limits](configuration.md#bulk-checks-and-advisories)
apply per request, including chunked uploads. Built-in checks can group versions by package.
Age rules, custom filters and external plugins evaluate entries separately.

## Cache and warmup

Storage is off by default. [Concurrent requests](architecture.md#what-requests-can-share)
can still share work. To retain data between requests, choose one of these `cache` settings.

| Goal | Top-level configuration |
| --- | --- |
| Share 64 MiB in memory | `{"cache": {"ttl": 5, "limit": 67108864}}` |
| Keep data across restarts | Add [`dir`](#file-storage) to the same options. |
| Keep frequently read files in RAM | Also set [`memoryLimit`](#keeping-popular-packages-in-memory). |
| Set independent budgets or use external storage | Configure [per-entity providers](#per-entity-providers). |

**Expiry and capacity.** Built-in `ttl` and `evictionTimeout` use **minutes**.
The sweep interval defaults to `ttl`. Reads check expiry immediately. Unread expired entries
can occupy space until the next sweep. A shared store uses `ttl` for metadata and one hour
for advisories. A dedicated built-in store uses its own `ttl`.

`limit` counts estimated value bytes in memory or encoded file bytes on disk. Set a finite
limit in memory to avoid unbounded storage. Empty values count at least one byte and use
the key size in memory. If a new value does not fit, the proxy serves it without evicting
live entries to make room. Budget separately for indexes, objects, sockets and active work.

| Data | Reuse across requests |
| --- | --- |
| Upstream metadata | Same package, ordered registry list, authorization and [forwarded headers](configuration.md#request-headers). A missing or non-string `dist.tarball` on any version prevents storage. |
| Advisory list | Same package and audit endpoint. |
| Release index | With a single audit rule, tarball and `_check` requests can reuse validated version names. The index shares the metadata's in-memory budget and expiry. Each request still evaluates the current advisories. |
| Filtered response and decisions | A bounded in-memory store can retain one response including gzip and one decision table per source. They count against its budget and expire with it. |

For [static rules](architecture.md#what-requests-can-share), a different profile, public URL
or policy requires a fresh render. When no versions remain, the proxy can reuse the local
`404` until a visible response fits in the same slot. A registry `404` is never cached.
After storing a visible response, the memory cache also saves its version decisions if space
permits. Tarball and `_check` requests reuse them when the source, credentials and policy match.

### File storage

```json
{"cache": {"dir": "./.cache/npm-firewall", "ttl": 5, "limit": 67108864, "memoryLimit": 8388608}}
```

Use a private directory per store and running instance. Relative paths start in the working
directory. Filenames are hashed. Contents can include private metadata in plain text.
Only upstream data persists, with its original expiry.

A positive `ttl` and a positive integer `limit` are required. Invalid settings or a failed
directory scan prevent startup. The index lives in memory. Reads and writes are asynchronous.
Missing or corrupt files count as misses. Failed writes log a warning. At 16 pending writes
the proxy skips additional writes. Allow space for temporary files and filesystem overhead.

### Keeping popular packages in memory

The example above allows 64 MiB on disk and 8 MiB in memory. `memoryLimit` defaults to zero
and requires `dir`. After two successful disk reads the proxy keeps the value in memory if it
fits. Writes and `has()` checks do not count. The budget uses encoded file sizes.

The proxy drops the least recently read copies first, keeping the files intact. Memory hits
skip disk checks and preserve expiry. Restart clears these copies. Use `await app.cache.del(key)`
to invalidate both layers.

### Per-entity providers

Set `cache.packument` and `cache.audit` independently. Each takes built-in settings or an adapter.
Omitting one or setting it to `null` disables that store. The second argument to `createApp` can
replace the entire configured cache.

```js
const app = createApp({...config, cache: {
  packument: {ttl: 5, limit: 67108864},
  audit: auditAdapter
}})

const shared = createApp(config, {
  cache: {packument: s3Adapter, audit: redisAdapter}
})
```

Preserve metadata as `{buffer: Buffer, headers}` and advisories as raw arrays. Inspect the
stores at `app.caches.packument` and `app.caches.audit`. `app.cache` selects a store by key.

### Cache ownership

`await app.stop()` clears built-in memory stores and timers, cancels queued prefetches
and drains file writes. Completed files remain on disk. You manage external adapters
and their connections. To share data across apps, pass the same adapter to each.

| Adapter method | Contract |
| --- | --- |
| `has(key)` | Return whether the entry is live. |
| `get(key)` | Return a value, or `null` or `undefined` for a miss, including expiry since `has`. |
| `add(key, value, ttl)` | TTL is in **milliseconds**. Use the adapter default when omitted. Audit writes receive `3600000`. |
| `del(key)` | Remove the entry. |

All four methods can be asynchronous. Optional synchronous `size()` and `byteLength()` supply
metrics. In a [compatibility context](configuration.md#javascript-api), `getCache()` returns the
app cache. Outside an app, `getCache({ttl, evictionTimeout})` creates a standalone cache with
**millisecond** settings. Release it with `await stopCache()`.

## Startup and refresh

Create a private directory named `private` and add these top-level settings to the
[quick start](../README.md#try-it-locally). The proxy loads the named packages and up
to 100 locally popular packages, then refreshes them every four minutes.

```json
{
  "cache": {"ttl": 5, "limit": 67108864},
  "warmup": {
    "packages": {"/npm": ["eventsource", "@babel/core"]},
    "popular": 100,
    "blocking": false,
    "timeout": 30000
  },
  "popularity": {"file": "./private/top.json"},
  "prefetch": {"depth": 1, "limit": 128},
  "refresh": {"interval": 240000}
}
```

- `warmup.packages` maps profile paths to names. A flat array works with one profile.
  Each pass runs [plugin hooks](plugins.md#errors-and-hooks) and loads metadata if its store
  is enabled. Startup and refresh never follow dependencies.
- `warmup.popular` adds names from the [local ranking](#popularity-provider) per profile.
  It defaults to zero. A new local ranking starts empty unless you restore it from a file.
- `refresh.interval` sets the delay in milliseconds between passes. Refresh reloads even
  live entries. `refresh.packages` replaces the fixed list for refresh only. It also works
  without startup warmup. Popular names still apply.
- If a background load overlaps a client miss for the same key, the later load takes
  precedence for storage. Each caller still receives its own result.

For a CommonJS configuration, derive the list from an npm v2/v3 lockfile in the same directory.
Only send package names to a registry authorized to receive them.

```js
const root = require('./package-lock.json').packages['']
const warmup = {packages: Object.keys({...root.dependencies, ...root.devDependencies})}
```

**Readiness means the first pass ended.** With a warmup object, the listener normally accepts
requests during startup. `GET /ready` returns 503 during the pass and 200 afterwards.
`blocking: true` delays listening until the pass ends. Individual failures log a warning
and do not prevent readiness.

`warmup.timeout` defaults to 30000 ms per pass. Timeout or shutdown cancels the pass's registry
requests, queued audit checks and queued decompressions. Refresh waits for the previous
pass to settle, including hooks and cancelled requests still queued in a custom agent.
Readiness and shutdown can proceed while these finish.

### Popularity provider

Enable counting with `popularity: {limit: 100}` or a positive `warmup.popular`. It works
independently of caching. The proxy counts successful client metadata lookups per profile,
excluding background loads, client-authorized reads and profiles with `forwardHeaders` set.

Read the ranking in JavaScript with `await app.popularity.top('/npm', 10)`.
`app.popularity` is undefined when disabled. `popularity.limit` defaults to a positive
`warmup.popular` value or 100. At twice the limit per profile the built-in provider halves
counts and drops one-off entries to admit new names. Rankings are approximate.

`popularity.file` saves the top names and counts on graceful shutdown. Create the parent
directory first and use a private file per instance. Names are plain text. The CLI handles
SIGINT and SIGTERM when ranking is enabled. `warmup.history` is a file alias. Legacy names
start with count 1.

For a [shared ranking](../examples/README.md#shared-package-ranking), set `popularity.provider`
or inject `createApp(config, {popularity: adapter})`. Omit `file`.

| Method | Contract |
| --- | --- |
| `record(key, name)` | Increment the package count atomically. |
| `top(key, limit)` | Return up to `limit` entries as `{name, count}` in descending order with positive integer counts. |

Both methods can be asynchronous. The opaque key includes profile, ordered registries and
token scope. At 64 outstanding writes per app the proxy skips new observations. Shutdown waits
up to one second for writes. Bound the store, set timeouts and close your own connections.

### Dependency prefetch

Prefetch runs after a metadata lookup when the parent fits in cache. It reads `dependencies`
from up to two visible stable releases, preferring the highest version and the highest in a
different major. This speculative work leaves npm's dependency resolution unchanged.

| Setting | Meaning |
| --- | --- |
| `prefetch.depth` | Levels to follow. `1` loads direct dependencies. `prefetch: true` also selects one level. |
| `prefetch.limit` | Distinct names across **all branches and levels** per request. Hits count, the root and revisits do not. Defaults to `warmupLimit` (128). |
| `prefetch: false` | Disable traversal. A zero depth or limit also disables it. |

Explicit `prefetch` takes precedence. Otherwise a warmup object disables traversal, numeric
`warmup` sets depth, `false` disables it and the legacy default `true` allows any depth within
the name budget.

Duplicate keys share a slot. A full [prefetch queue](configuration.md#background-work) skips
extra work. Client requests bypass the queue. A bounded memory store can skip repeat walks
until a relevant expiry or cache change.

## Health, metrics and logs

Paths below use the [server defaults](configuration.md#server-options) relative to `server.base`.

| GET path | Use |
| --- | --- |
| `/healthcheck` | Listener liveness. Returns `{"status":"OK"}`. Use a package check to exercise registry access on a cache miss. |
| `/ready` | [Startup readiness](#startup-and-refresh) for traffic routing. |
| `/metrics/snapshot` | Dashboard polling. Reads a prebuilt JSON buffer without collecting metrics, logging the request or counting the response. |
| `/metrics` | Live flat metrics with process-wide timing samples. |

The app builds a snapshot at startup and every `server.metricsInterval`. Compare `timestamp`
(Unix milliseconds) with `intervalMs` to detect stale data. Collection failures retain the
last good snapshot. Until one succeeds, the endpoint returns HTTP 503.

| Snapshot field | Meaning |
| --- | --- |
| `ready`, `tuning` | Sampled readiness, [limits revision and transition state](configuration.md#live-concurrency-limits). Short transitions can fall between samples. |
| `timerDelayMs` | How late the latest snapshot timer fired relative to its interval. |
| `responses`, `errors` | Responses and HTTP 5xx responses since startup. Divide deltas by elapsed seconds for rates. |
| `timeouts` | Client requests that reached the total deadline, including interrupted streams. |
| `upstream` | Registry failures by cause. `oversized` counts size violations, `idle` counts socket stalls and `invalid` includes malformed or interrupted responses. |
| `cache` | Source `hits` and `misses`, response or decision reuse (`viewHits`) and shared work keys outside startup and refresh (`inFlight`). `joins` counts reuse of pending work at each stage. One request can join several stages. |
| `packumentBudget` | Decoded bytes in use (`used`), `limit`, `peak` and cumulative `rejected` reservations. `null` when disabled. |
| `pools.http`, `pools.https`, `pools.registries.<name>` | Active, idle and queued counts with [limits](configuration.md#connection-pools). Named pools appear under their configured names without URLs. Unknown or unbounded limits are `null`. A supplied agent appears under `pools.external`. |
| `queues` | Background, prefetch, audit and decompression activity, backlog and targets. |
| `queues.inflate` | `null` when disabled. `smallActive` and `smallQueued` are subsets of the totals. `peakQueued` and `peakQueuedBytes` track the highest waiting job count and compressed byte count since startup. `rejected` counts jobs refused by either queue limit. |
| `metrics` | Flat metrics with app-local timings and process-wide CPU and memory. |

Timing series appear after the first sample. Suffixes `p50`, `p75`, `p95` and `p99` cover the
last 1024 observations. Use `getPercentiles('response-time', [0.5, 0.95, 0.99])` or
`getMetricsDigest()` for process timings in JavaScript.

| Metric | Unit |
| --- | --- |
| `http-time-p95`, `response-time-p95` | Milliseconds to upstream headers and to finish timed client requests, respectively. |
| `inflate-wait-p95` | Milliseconds waiting for a decompression slot, sampled only for queued jobs that start. |
| `cache-size`, `cache-byte-length` | Stored entries and estimated bytes. |
| `cache-memory-size`, `cache-memory-byte-length` | File entries retained in memory and their encoded bytes. |
| `memory-usage-rss` | Resident process memory in bytes. |
| `memory-usage-heap-used`, `memory-usage-heap-total` | Used and allocated JS heap in bytes. |
| `memory-usage-external`, `memory-usage-array-buffers` | External bytes and the subset used by array buffers, including Node.js buffers. |
| `cpu-usage-user`, `cpu-usage-system` | Cumulative process microseconds. |

### Log context

Set `log.level` to `trace`, `debug`, `info`, `warn` or `error`. Built-in logs carry `appId`.
Use `scope` to correlate work.

| Scope | Correlation |
| --- | --- |
| `app` | Lifecycle and maintenance without a request ID. |
| `request` | A new `traceId` and the client's `clientIp`. |
| `prefetch` | The initiating request's `traceId`. |
| `warmup`, `refresh` | One `traceId` per pass. Enable `debug` for pass boundaries. |
| `audit` | A multi-trace batch has its own ID and a `traceIds` list. |

To attach service fields, pass `{logger: createLogger({extra: {service: 'npm-proxy'}})}`
as the second argument to `createApp`.

## Troubleshooting

| Symptom | First check |
| --- | --- |
| A denied version still installs | Check [which requests reach the proxy](../README.md#what-gets-filtered). |
| A rule seems to have no effect | Review [earlier decisions](policies.md#decisions-and-ordering) and plugin errors in the log. |
| Metadata returns 404 | Verify a known release. All versions may have been filtered out. |
| Tarball links point to the wrong host | Check the [public URL](configuration.md#tls-and-public-urls) and profile override. |
| Audit returns 502 | Inspect the [advisory response and range limits](policies.md#npm-audit-rules). |
| Audit returns 503 | Check [batch capacity](configuration.md#bulk-checks-and-advisories) and [outbound queues](configuration.md#connection-pools). |
| Metadata returns 503 | Check which counter rose, `packumentBudget.rejected` or `queues.inflate.rejected`, then review the [limits](configuration.md#metadata-and-compression). |
