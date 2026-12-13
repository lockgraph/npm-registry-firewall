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
* `npm run bench:local -- --file-cache` repeats the workload with a temporary file cache for each scenario.
* `npm run bench:local -- --hybrid-cache` repeats the workload with a temporary file cache and a 1 MiB memory cache for each scenario.
* `npm run bench` compares the proxy with the public npm registry. It requires network access.

CI runs the full suite with coverage on Linux with Node.js 26. Pull requests and manual runs also check the proxy, filtering, tarball access and cache lifecycle on Linux (Node.js 14, 20, 22, 24 and Bun) and Windows (Node.js 26).

## Repometry

On pushes to `master`, CI saves missing inspections to the `repometry` branch and imports `lcov.info` for the tested commit. It updates the README at the root of `gh-pages`, exports the [report and badges](https://lockgraph.github.io/npm-registry-firewall/repometry/) to `repometry/` on that branch, and requests a GitHub Pages build.

To browse the published history locally, run

```sh
git fetch origin repometry
npx --yes repometry@0.17.5 view --store git:origin/repometry
```

## Local HTTP benchmark

The router prepares its route table at startup. The single-registry proxy streams GET and HEAD responses with backpressure when their size is unknown or exceeds 16 KiB. Smaller responses use one write. Package filtering and multi-registry selection still use buffered responses.

Concurrent requests for the same compressed package metadata share decompression until it finishes. Each request parses its own copy, evaluates its own rules and rewrites its own tarball URLs. The proxy computes a weak ETag from the final JSON. Concurrent requests for identical JSON share gzip compression until it finishes.

The benchmark runs a fresh proxy process per scenario with 32 concurrent keep-alive requests. It exercises the health check, cached metadata with a deny rule (one hot package with and without gzip, or 128 rotating packages), and unfiltered 2-byte and 512 KiB responses. A warm-up run precedes measurement. The driver validates a sample body and checks status and length on every request.

Each JSON result reports requests per second, client p95/p99 in milliseconds, proxy CPU microseconds per request, peak RSS, and RSS and heap after shutdown and garbage collection (MiB). Compare several alternating runs on the same machine and Node.js version. The local workload excludes TLS and external registry latency.

## Contributing

Open an [issue](https://github.com/lockgraph/npm-registry-firewall/issues) with a minimal configuration, the expected result and the observed result. Remove credentials and private registry data first. For a change to policy behavior, include a regression test against the local registry fixture. For performance changes, include the runtime version and comparable before and after runs.

See the [security policy](../SECURITY.md) for reporting security issues.

## Background

The [HolyJS 2022 talk](https://holyjs.ru/talks/703ae2781cbc46d49a007f16834d7c0b/) and [slides](https://squidex.jugru.team/api/assets/srm/5f08d7c7-00d4-4387-bd22-370b7660d9d7/holyjs-2020-spring-slides-reforged.pptx) cover the original motivation for filtering dependencies at the registry.
