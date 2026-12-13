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

| Symptom | Check |
| --- | --- |
| A denied version still installs | Check the registry URL used by the client, scoped overrides, lockfile URLs and the client's local cache. |
| A rule seems to have no effect | Check earlier decisions, including `allow` and `warn`, and inspect plugin errors in the log. |
| Metadata returns `404` | Check `_check` for a known version. The package may have no visible versions left. |
| Tarball links point to the wrong host | Check `server.entrypoint` and the route's `entrypoint`. The latter must include the public route path. |
| Audit checks return `502` | Check the registry's bulk advisory response and [range limits](policies.md#npm-audit-rules). |

## Cache and warmup

Storage is off by default. To bound stored data and prefetch only direct dependencies, add these
top-level fields to the configuration.

```json
{
  "cache": {"ttl": 5, "evictionTimeout": 1, "limit": 67108864},
  "warmup": 1,
  "warmupLimit": 128
}
```

| Option | Unit | Behavior |
| --- | --- | --- |
| `cache.ttl` | minutes | Lifetime of package metadata. Audit responses have a separate one-hour lifetime. |
| `cache.evictionTimeout` | minutes | How often to sweep unused expired entries. Defaults to `ttl`. Reads also discard expired entries. |
| `cache.limit` | bytes | Estimated total size of stored values, unlimited by default. The example uses 64 MiB. |
| `warmup` | dependency levels | `false` or `0` disables prefetching. `1` fetches direct dependencies, `2` goes one level deeper. The default `true` has no depth limit. |
| `warmupLimit` | dependency names | Maximum distinct names considered per original request across all branches and levels, including cache hits. Defaults to `128` and must be a nonnegative safe integer. The root package is excluded. Zero disables dependency prefetch. |

The proxy stores upstream metadata, usually compressed, and audit responses. It evaluates rules on each
request. Routes can share metadata when the package, ordered registries and authorization match.
Audit responses are shared by package and audit endpoint. Simultaneous reads share in-flight work.

The byte limit excludes keys, object overhead, parsed ranges and in-flight work. Leave room for these
when sizing the process. A value that does not fit is served without caching it or prefetching its
dependencies. Entries that expire without a read count towards the limit until the next sweep.

Each walk remembers visited packages even if the cache evicts them. With `warmup: true` and
`warmupLimit: 10`, a chain can reach ten dependencies, or two branches can share those ten slots.
This only bounds the proxy's background work. It leaves package metadata and npm's dependency
resolution unchanged.

Each app can run four dependency prefetches with up to 128 waiting. Duplicate keys share a slot.
A full queue skips additional work. Client requests bypass the queue.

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
requests are asynchronous. Each entry keeps its original expiry. Rules run again on every request.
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

## Health, metrics and logs

```sh
curl -sS http://127.0.0.1:8080/healthcheck
curl -sS http://127.0.0.1:8080/metrics
```

The health endpoint returns `{"status":"OK"}` while the server is responding. Use a package check to
verify upstream connectivity. Both paths are relative to `server.base`. Restrict access to operational
endpoints when sharing the proxy.

| Metric | Meaning |
| --- | --- |
| `cache-size`, `cache-byte-length` | Stored entries and estimated bytes for this app |
| `cache-memory-size`, `cache-memory-byte-length` | File cache entries retained in memory and their encoded bytes |
| `http-time-p95` | Milliseconds to receive upstream response headers |
| `response-time-p95` | Milliseconds to finish handling timed requests such as package metadata |
| `memory-usage-rss`, `memory-usage-heap-used` | Process memory in bytes |
| `cpu-usage-user`, `cpu-usage-system` | Cumulative process CPU time in microseconds |

Timing series keep up to 1,024 recent observations per process and report p50, p75, p95 and p99.
In JavaScript use `getPercentiles('response-time', [0.5, 0.95, 0.99])` or `getMetricsDigest()`.

Set `log.level` to `trace`, `debug`, `info` (default), `warn` or `error`. Use `traceId` to correlate
request logs. For custom formatting pass a logger when creating the app.

```js
import {createApp, createLogger} from 'npm-registry-firewall'

const logger = createLogger({extra: {service: 'npm-proxy'}})
const app = createApp('./firewall.json', {logger})
await app.start()
```
