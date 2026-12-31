# Development

[Home](../README.md) · [Request flow](architecture.md#request-flow) · [Examples](../examples/README.md)

Keep the runtime dependency-free, resource use bounded and policy decisions easy to trace.

## Tests

Run commands from the repository root. The [registry fixture](../src/test/fixtures/registry.js)
runs on loopback. `npm ci` installs `fflate` and `semver` for alternate gzip and version matcher checks.

| Task | Command |
| --- | --- |
| Full suite | `npm ci && npm test` |
| Filter by group, test name or path | `npm test -- '^cache$'` |
| Write `lcov.info` with Node's built-in coverage | `npm run test:cov` |
| Bun suite after install | `npm run test:bun` |
| Node smoke tests without installation | `npm run test:smoke` |
| Bun smoke tests without installation | `bun src/test/js/all.js --smoke` |

CI runs coverage on Linux with Node.js 26. Pull requests and manual runs add smoke tests on
Linux with Node.js 14, 20, 22, 24 and Bun, plus Windows with Node.js 26.

Deno support is experimental. To run the smoke suite with Deno 2.9.9, use

```sh
deno run --no-config --no-lock --no-npm --allow-net=127.0.0.1 --allow-read=. src/test/js/all.js --smoke
```

## Local HTTP benchmark

`npm run bench:local` measures the health check, filtered metadata and pass-through responses
against a loopback registry. Each scenario starts a fresh proxy, validates a sample response
and warms up once. To compare revisions, alternate runs on the same machine and runtime.
Pass a checkout path to use the current driver against another revision.

```sh
npm run bench:local -- --core --cold --versions=128 --requests=2048
npm run bench:local -- /path/to/checkout --core --cold --versions=128 --requests=2048
```

For a separate comparison against the public npm registry, use `npm run bench`.

### Concurrent CI installs

```sh
npm run bench:local -- --core --ci --rounds=3 --memory
npm run bench:local -- --core --ci --jobs=64 --cold --slow-every=10 --slow-ms=25
```

`--ci` starts 32 jobs together, each with 8 concurrent requests and 1,000 distinct packages.
Jobs share 60% of their dependencies (`--shared-percent=0..100`) and rotate the rest through
a 4,096-package catalog. Shared packages have 256 releases (`--versions`), others up to
32 (`--tail-versions`, capped at `--versions`). Fixtures include timestamps, dependencies
and integrity hashes. The last of 32 rules denies version `1.0.0`.

Each job requests filtered metadata for every fifth package and a tarball redirect for the rest.
`sharedP95ms` and `tailP95ms` split request latency by the two package groups, as do
`sharedP99ms` and `tailP99ms`. `initialP99ms` covers the first request in each lane and
`remainingP99ms` covers later requests. Empty groups report `null`.
`overlapRequests` counts follow-up requests that start while any opening request is still in flight.
Repeat with `--first-wave` to send just one request per lane after the same warmup.
This keeps the opening package list unchanged and removes competition from later requests.
`jobP95ms` and `jobMaxMs` measure completion of these proxy requests. Archive downloads,
unpacking and build scripts are outside the measurement.

Use `--jobs=N` and `--dependencies=N` to set the wave size instead of `--requests`.
`--concurrency=N` is the total across all jobs and must divide evenly among them.
Use `--interleave` to alternate launches from the first and second halves of the job list
while keeping each job's requests unchanged.
Compare `--cache-mb=N` (64 MiB by default) with `--cold` on the same workload.

### Scenarios

Append flags after `--`. See the [driver](../src/test/js/bench-local.js) for valid combinations.

| Flags | Workload |
| --- | --- |
| `--hot`, `--many` | One cached package, or 256 versions per package with both hot and rotating reads. |
| `--cold` | Disable metadata and audit storage. Rotate through 128 packages with 64 versions each by default. |
| `--denied` | Deny every release and verify the metadata `404`. Add `--cold` to repeat the check without storage. |
| `--filter`, `--audit` | Custom filter or local critical advisory. Add `--cold` to rotate packages. |
| `--rules=N` | Put the matching rule last. Add `--ranges` or `--scopes` with N ≥ 2 to measure uncached version or scope checks. |
| `--cold --literal --packages=N` | Match each package by exact name against N separate rules. |
| `--regex` | Use regular expressions with `--names=N` or `--scopes --rules=N`. |
| `--names=N` | Uncached rule with a matching wildcard last in a list of N names. Add `--ranges` to test `name@range` lists. |
| `--names=N --ranges --same-name` | Match one package against N−1 exact versions followed by a range. |
| `--latest`, `--mixed`, `--diverse` | Replace a denied latest tag, interleave dates or vary minor versions by package. All disable storage. |
| `--tags` | Restore `latest`, `beta` and `rc` after filtering a package with interleaved publication dates. Implies `--mixed`. |
| `--dated` | Apply a publication date range to uncached releases with dependencies, scripts and other metadata. |
| `--license=mit`, `--license=osi`, `--publisher` | Match MIT on every release or alternate MIT and ISC for the OSI check. Add `--publisher` to match the publishing account. |
| `--policy` | Tarball redirect and denied version lookup. |
| `--rotate-versions` | Check different releases of each package without caching. Use fewer `--packages` than concurrent clients to overlap reads. |
| `--bulk` | 64 checks per POST by default. Add `--many` to distribute standard checks across packages, `--bulk-repeat=N` to repeat the list within each POST, `--bulk-bytes=N` to pad JSON or `--route-token` for a synthetic token. |
| `--mirrors` | Paired uncached reads with opposite registry priorities. |
| `--gzip`, `--identity` | Request compressed cold metadata from the proxy or uncompressed data from the fixture, respectively. |
| `--prefetch` | Repeatedly request a package with 96 direct dependencies by default. |
| `--file-cache`, `--hybrid-cache` | Temporary disk storage, optionally with a 1 MiB memory layer. |
| `--memory` | Sample memory every 500 ms. Used alone, stream 6 GiB of pass-through data after warmup. |

### Workload settings

| Flags | Meaning |
| --- | --- |
| `--core` | Use the CLI's [entry point](configuration.md#javascript-api). |
| `--config=FILE` | Read only [`performance`](configuration.md#performance) from JSON. The driver supplies the registry and ports. |
| `--requests=N`, `--rounds=N` | Requests per round and rounds per process. Warmup adds a quarter of one round. |
| `--concurrency=N` | Concurrent keep-alive clients, default 32. |
| `--info` | Format info logs in the proxy and discard them before terminal I/O. Defaults to error logging. |
| `--idle=MS` | Pause between forced GCs after each round. Defaults to 1000 ms with `--memory` or multiple rounds, otherwise zero. |
| `--sustained` | Skip pauses and forced GC between rounds. Wait `--idle` once after traffic stops and capture `idle` before shutdown. |
| `--packages=N`, `--versions=N` | Pool size and releases per package, with at least two releases. |
| `--dependencies=N` | Direct dependencies selected from the pool. |
| `--bytes=N`, `--payload=N` | Description bytes per release before compression and large pass-through response bytes. |
| `--integrity` | Add distinct synthetic `dist.integrity` and `dist.shasum` values per release to reduce compressibility. |
| `--slow-every=N --slow-ms=MS` | Delay every Nth package starting with the first. Try `--bulk --many --cold --concurrency=1`. |

### Read the results

Each JSON line covers one round. For sustained load and shutdown measurements, try

```sh
npm run bench:local -- --core --memory --ci --cold --jobs=16 --dependencies=256 --packages=512 --versions=96 --info --sustained --rounds=40 --idle=10000
```

- `rps` counts HTTP requests, including one per bulk POST. Client p95/p99 use milliseconds
  and proxy CPU uses microseconds per request.
- Compare `registryReads` with `count` for shared reads without storage. `registryBytes` counts
  upstream metadata bytes before decoding. `responseBytes` is the mean response body size.
  Cold audit runs report `auditRequests` and `maxBatchSize`.
- Memory uses MiB. `busy` captures load completion. Top-level readings follow each round
  and any forced GC. Only the last reading follows shutdown (`stopped: true`).
  `peakMB` is peak RSS since process start.
- With `--memory --sustained`, compare `warm` and `live` in the last row. Both capture the
  running proxy after two forced GCs, first after warmup and then after the `idle` sample.
  Compare `live` with the top-level readings to see what shutdown releases. Disable the
  cache with `--cold` to separate cache growth from other retained data.
- `heapMB` measures used V8 heap, `heapTotalMB` its capacity. Where available,
  `v8BytesPerRequest` includes temporary allocations. Array buffers count toward external memory.
- With `--memory`, idle and post-GC readings include V8 physical heap size (`heapPhysicalMB`)
  and its limit (`heapLimitMB`). On Linux, readable `/proc/self/smaps_rollup` adds `pssMB`
  (shared pages counted proportionally), `anonymousMB` and `swapMB`. These process
  measurements overlap. Check the container's memory limit separately.
- With `--memory`, runtimes that expose `process.getActiveResourcesInfo()` also report
  `resources` at each round boundary. Check for sockets and timers that survive shutdown.
  The benchmark's IPC pipe stays open until the last result reaches the parent.

On macOS, if RSS stays high as heap and buffers shrink, use `proxyPid` from an earlier
`--memory` row to check physical footprint and resident malloc regions with
`vmmap -summary <proxyPid>` while the proxy runs. For a diagnostic comparison,
prefix the command with `MallocMediumZone=0 MallocMaxMagazines=1`. These process-wide
[allocator](https://github.com/apple-oss-distributions/libmalloc/blob/main/src/malloc.c)
settings depend on the OS version. Compare footprint, throughput and p99 alongside RSS.

## Optional µWS transport

After [installing µWS](configuration.md#optional-µws-transport), compare transports on Node.js 26.

```sh
npm test -- --uws
npm run bench:local -- --core
npm run bench:local -- --core --uws
```

## Repometry

Pushes to `master` save inspections and coverage to the `repometry` branch. CI copies the README
to `gh-pages` and publishes the [report and badges](https://lockgraph.github.io/npm-registry-firewall/repometry/)
under `/repometry/`. To browse the history locally, run

```sh
git fetch origin repometry
npx --yes repometry@0.18.8 view --store git:origin/repometry
```

## Compatibility

Preserve the [configuration](configuration.md) and [extension contracts](plugins.md) across
implementations. Compare rule order, plugin inputs, metadata, tarball access and advisory
responses against the local fixture, including failures. Ports need an explicit plan for
JavaScript functions and regular expressions.

When adding a predicate, update `snapshot` and `matches` in
[packument.js](../src/main/js/firewall/engine/packument.js). Predicates that depend on the
request, time or external state must bypass [response reuse](architecture.md#what-requests-can-share).

## Context propagation

Pass `ctx` first to operations using app state. Each request gets a shallow copy. Keep shared
resources on the app and add log fields per [scope](operations.md#log-context). Carry the
originating context into queued work without retaining request or response objects.
Run `npm test -- '^context$'` to check entry points and trace isolation.

## Contributing

Open an [issue](https://github.com/lockgraph/npm-registry-firewall/issues) with a minimal
configuration and the expected and observed results. Remove credentials and private registry
data. Include a regression test for policy changes. For performance changes, include the runtime
version and comparable before and after runs. See the [security policy](../SECURITY.md) for
security reports.

## Background

The [HolyJS 2022 talk](https://holyjs.ru/talks/703ae2781cbc46d49a007f16834d7c0b/) and
[slides](https://squidex.jugru.team/api/assets/srm/5f08d7c7-00d4-4387-bd22-370b7660d9d7/holyjs-2020-spring-slides-reforged.pptx)
cover the project's original motivation.
