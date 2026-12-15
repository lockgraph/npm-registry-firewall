# Development

[Home](../README.md) · [Examples](../examples/README.md) · [Operations](operations.md)

Keep the runtime dependency-free and the JavaScript small enough to audit. Bound memory and background work. Measure throughput, p95/p99 latency, CPU and memory under sustained load and after traffic stops.

Run `npm ci` for the full suite. It uses `fflate` to test alternative gzip support and `semver` to check the built-in version matcher against npm.

* `npm test` runs the suite against a local registry fixture. No external registry is needed.
* `npm run test:smoke` runs the tests marked `test.smoke` with built-in compression and no install. For Bun, run `bun src/test/js/all.js --smoke`.
* For an experimental smoke check with Deno 2.9.9, run `deno run --no-config --no-lock --no-npm --allow-net=127.0.0.1 --allow-read=. src/test/js/all.js --smoke`.
* `npm test -- '^cache$'` filters by group, test name or file path.
* `npm run test:bun` runs the same suite with Bun.
* `npm run test:cov` writes `lcov.info` with Node.js built-in coverage (tested on Node.js 22 and 26).
* `npm run bench:local` measures the server against a fixture on loopback. Pass another checkout with `npm run bench:local -- /path/to/checkout` to run the same workload against that code.
* `npm run bench:local -- --many` filters 256 versions per package with a standard version rule. It checks one hot package and 128 rotating packages.
* `npm run bench:local -- --filter` exercises a custom filter on 64 versions of one cached package. Add `--core` to benchmark the same entry point as the CLI.
* `npm run bench:local -- --audit` checks 64 versions against a local critical advisory and verifies that only version `1.0.0` remains.
* `npm run bench:local -- --audit --cold` rotates packages without storage. The result includes upstream advisory POSTs (`auditRequests`) and the largest number of names in one POST (`maxBatchSize`) during measurement.
* `npm run bench:local -- --bulk` checks 64 versions of one package per POST. Add `--audit` to use the local advisory or `--many` to check 64 different packages with a standard rule. Throughput counts requests, each containing 64 checks.
* `npm run bench:local -- --bulk --bulk-bytes=1048576` pads the JSON with spaces to at least 1 MiB without adding package checks. The output reports the actual body size in `requestBytes`.
* `npm run bench:local -- --hot --rules=128` requests one cached package with 127 nonmatching rules before the final deny rule. Compare with `--rules=1` (the default). Use `--bulk --many --route-token --rules=128` to include a synthetic registry token in bulk checks.
* `npm run bench:local -- --prefetch` repeatedly requests a package with 96 direct dependencies after warmup.
* `npm run bench:local -- --cold` rotates through 128 packages with 64 versions each and disables cache storage.
* `npm run bench:local -- --names=128 --versions=256` disables storage and tests one rule with a matching wildcard at the end of a list of 128 package names.
* `npm run bench:local -- --latest` disables storage and denies only the newest of 512 versions to exercise tag replacement. Use `--mixed` for the same case with interleaved publication dates.
* `npm run bench:local -- --diverse` runs the cold workload with different minor versions for every package. Combine it with `--latest` or `--mixed` to measure how much the parser benefits from repeated versions.
* `npm run bench:local -- --policy` measures a tarball redirect and a denied version lookup on one cached package with 64 versions. Add `--cold` to rotate packages without storage or `--uws` for the optional transport.
* `npm run bench:local -- --memory` streams 6 GiB after warmup and samples RSS, heap, external memory and array buffers every 500 ms. It samples again after shutdown, one second idle and garbage collection. Array buffers are included in external memory.
* `npm run bench:local -- --file-cache` repeats the workload with a temporary file cache for each scenario.
* `npm run bench:local -- --hybrid-cache` repeats the workload with a temporary file cache and a 1 MiB memory cache for each scenario.
* `npm run bench` compares the proxy with the public npm registry. It requires network access.

CI runs the full suite with coverage on Linux with Node.js 26. Pull requests and manual runs also check the proxy, filtering, tarball access and cache lifecycle on Linux (Node.js 14, 20, 22, 24 and Bun) and Windows (Node.js 26).

## Repometry

On pushes to `master`, CI saves missing inspections to the `repometry` branch and imports `lcov.info` for the tested commit. It updates the README at the root of `gh-pages`, exports the [report and badges](https://lockgraph.github.io/npm-registry-firewall/repometry/) to `repometry/` on that branch, and requests a GitHub Pages build.

To browse the published history locally, run

```sh
git fetch origin repometry
npx --yes repometry@0.18.8 view --store git:origin/repometry
```

## Compatibility

Preserve the [configuration](configuration.md) and [extension contracts](plugins.md) across implementations.
A port can choose its own algorithms and transport. Check the same configuration, rule order,
plugin inputs and decisions against the [registry fixture](../src/test/fixtures/registry.js).
Compare metadata, tarball access and advisory responses, including failure cases. JavaScript
functions and regular expressions need an explicit compatibility plan in another runtime.

## Context propagation

Pass `ctx` first through internal handlers and operations that use application state. Each request
gets a shallow copy of the app context. Keep shared resources on the app and create new log fields
for each [scope](operations.md#log-context). A queued task carries its originating
context. Avoid capturing request or response objects in background work.

The CLI and `npm-registry-firewall/core` run without `AsyncLocalStorage`. Keep application state explicit at every boundary. Use the logger and
trace fields supplied to [plugins](plugins.md#write-a-plugin).

The original `npm-registry-firewall` entry point adapts middleware signatures and supplies
an optional runner for extensions that call `getCtx()`, `getConfig()` or `getCache()` across
awaits. The standalone `npm-registry-firewall/audit` export also supports `runInCtx()`.
Run `npm test -- '^context$'` to check both entry points and trace isolation.

## Local HTTP benchmark

The router prepares its route table at startup. The single-registry proxy streams GET and HEAD responses with backpressure when their size is unknown or exceeds `performance.proxyBufferBytes` (16 KiB by default). Smaller responses use one write. Package filtering and multi-registry selection still use buffered responses.

Concurrent reads share decompression. Built-in rules can share parsing and version validation while
the read is in progress. Rewriting tarball URLs copies the affected fields. Each custom filter or
plugin request gets a separate parsed object. Static routes can also share the filtered JSON and
its weak ETag. Each static pipeline keeps one snapshot of its predicates. A change to a predicate
rebuilds the [response cache](operations.md#cache-and-warmup) key. When adding a predicate,
update both `snapshot` and `matches` in [packument.js](../src/main/js/firewall/engine/packument.js).
Any rule that depends on the request, time or external
state must bypass response reuse.

For version checks without a stored decision table, static rules can evaluate just the requested
releases when info logging is off. The proxy still validates every version and checks any release
with a missing or malformed tarball URL. Info logging needs the full list of denied releases.
Overlapping checks for different releases share the source read and keep separate decisions.

Built-in rules share one advisory lookup per audit step for releases of the same package.
The engine skips the lookup if earlier rules decided every release. Custom plugins keep
their per-release execution order.
At startup the app prepares each distinct standard rule range once, including ranges in
`name@range`. This table scales with configuration size and never grows with traffic.
By default the semver parser also reuses up to 256 versions and 64 additional ranges per app.
Use `--ranges --rules=80` to exercise more active ranges than fit in that second table.

The benchmark runs a fresh proxy process per scenario with 32 concurrent keep-alive requests. It exercises the health check, cached metadata with a deny rule (one hot package with and without gzip, or 128 rotating packages), and unfiltered 2-byte and 512 KiB responses. A warm-up run precedes measurement. The driver validates a sample body and checks status and length on every request.

Use `--cold` to disable the package and audit stores. Compare `registryReads` with `count`
to detect concurrent requests that shared an upstream read. `registryBytes` counts metadata
body bytes before decoding. Add `--identity` to test an uncompressed local registry.
Use `--mirrors` to send paired requests through two routes with opposite registry priorities
and disabled stores. Each pair can share both upstream reads if their lifetimes overlap.
Use `--gzip` with cold metadata to request compressed responses. Compressed sizes vary
by package, so `responseBytes` reports the mean wire size of the response body.
Add `--memory` to sample memory during a scenario. Used alone, it exercises the large
pass-through response. For uncached advisory traffic use `--audit --cold --memory` and
check both `registryReads` and `auditRequests`.

Each JSON result reports requests per second, client p95/p99 in milliseconds, proxy CPU microseconds per request, peak RSS, and RSS and heap after garbage collection (MiB). Compare several alternating runs on the same machine and Node.js version. The local workload excludes TLS and external registry latency.

Compare `busy` (end of load, before shutdown and forced GC) with the top-level memory readings after GC.
`heapMB` measures used V8 heap and `heapTotalMB` measures its capacity. Where supported,
`v8BytesPerRequest` counts average V8 heap allocations in bytes, including short-lived objects.

Use `--rounds=6` to repeat the measured load in one proxy process after a single warmup.
Each round runs `--requests` requests and emits one JSON line. The proxy stops only before
the last memory reading (`stopped: true`). `peakMB` is the high-water mark since process start.
The benchmark runs GC before and after each idle interval. Set `--idle` in milliseconds.
It defaults to 1000 with multiple rounds or `--memory`, otherwise zero.

Use `--config=path.json` to read only the [performance settings](configuration.md#performance)
from a JSON config. The driver always uses its own loopback registry and ports.

```sh
npm run bench:local -- --core --cold --rules=32 --versions=128 --requests=2048 --idle=350
npm run bench:local -- --core --ranges --rules=80 --versions=64 --requests=384 --idle=350
npm run bench:local -- --core --policy --cold --ranges --rules=32 --versions=256 --requests=1024
npm run bench:local -- --core --bulk --cold --many --packages=32 --versions=128 --concurrency=1 --requests=80
npm run bench:local -- --core --mirrors --versions=64 --requests=3072 --idle=350
npm run bench:local -- --core --latest --gzip --versions=128 --bytes=1024 --requests=1536 --idle=350
npm run bench:local -- --core --cold --identity --versions=64 --requests=4096 --idle=350
npm run bench:local -- --core --mixed --packages=64 --versions=512 --bytes=256 --requests=2048 --concurrency=16 --config=config.json
npm run bench:local -- --core --memory --mixed --packages=64 --bytes=256 --requests=1024 --rounds=6 --idle=350 --config=config.json
npm run bench:local -- --core --prefetch --packages=50 --dependencies=20
npm run bench:local -- --core --audit --cold --memory --requests=4096 --config=config.json
npm run bench:local -- --core --memory --payload=8192 --requests=8192
```

`--packages` sets the rotating pool size. `--versions` sets releases per package (minimum two).
`--bytes` adds a repeated ASCII description of that size to each release before compression.
`--dependencies` selects names from the pool for the prefetch root. `--payload` sizes the
unfiltered large response in bytes. `--requests` sets the measured count per case, with an
extra quarter for warmup. `--concurrency` controls the client pool.

With `--bulk --many`, the driver distributes `--versions` checks across `--packages` names.
To test slow upstream reads, use `--bulk --many --cold --concurrency=1 --slow-every=8 --slow-ms=8`
and a config with `{"performance":{"bulkConcurrency":8}}`. The registry delays every eighth
package starting with the first. Each free slot can start another package while others wait.

On macOS, if RSS remains high after heap and array buffers shrink, compare the default allocator
with a process-local setting from [Apple's libmalloc](https://github.com/apple-oss-distributions/libmalloc/blob/main/src/malloc.c).

```sh
npm run bench:local -- --core --memory
MallocMediumZone=0 npm run bench:local -- --core --memory
```

Measure throughput and tail latency as well as RSS. The setting is specific to the allocator and OS
version. The firewall leaves the environment unchanged.

## Optional µWS transport

The [µWS transport](configuration.md#optional-µws-transport) uses an optional peer. To run the app, HTTP, context and configuration tests and compare both transports on Node.js 26, run

```sh
npm install --no-save uNetworking/uWebSockets.js#v20.72.0
npm test -- --uws
npm run bench:local -- --core
npm run bench:local -- --core --uws
```

## Contributing

Open an [issue](https://github.com/lockgraph/npm-registry-firewall/issues) with a minimal configuration, the expected result and the observed result. Remove credentials and private registry data first. For a change to policy behavior, include a regression test against the local registry fixture. For performance changes, include the runtime version and comparable before and after runs.

See the [security policy](../SECURITY.md) for reporting security issues.

## Background

The [HolyJS 2022 talk](https://holyjs.ru/talks/703ae2781cbc46d49a007f16834d7c0b/) and [slides](https://squidex.jugru.team/api/assets/srm/5f08d7c7-00d4-4387-bd22-370b7660d9d7/holyjs-2020-spring-slides-reforged.pptx) cover the original motivation for filtering dependencies at the registry.
