# Boundary and scheduling tests

Run from the repository root with Node.js 22.12 or newer. This optional suite
has its own lockfile and runs separately from the root `npm test`.

```sh
npm --prefix src/test/scheduler ci --ignore-scripts --no-audit --no-fund
npm --prefix src/test/scheduler test
node src/test/scheduler/cache.js all 1000 42
```

The npm test script runs the following fixed cases before the generated schedules.

| File | Checks |
| --- | --- |
| `semver.js` | Cache quotas, scans, range overlap, indexed matchers and prerelease ordering |
| `file-cache.js` | Concurrent writes, exact byte limits, expiry, replacement, failed writes and restart |
| `performance.js` | Configuration limits, slot allocation, live changes and shutdown |
| `edges.js` | Shared reads, TTL overrides, prefetch admission and cancellation |

Run an individual file with `node src/test/scheduler/file-cache.js`, for example.
The disk tests use temporary directories and restore the clock and filesystem
mocks after each case. Each file runs in its own Node process.

## Generated schedules

Run `cache.js` directly to replay a schedule.
Its arguments are the suite, runs per suite (1–10000) and a signed 32-bit seed.
Defaults are `all 100 42`. Change the seed to explore other schedules. On failure,
run the printed `Replay` command from the repository root. Its fourth argument
selects the failing example after shrinking. Keep the same code and lockfile.

- `sharing` checks that concurrent misses share one load per key. A failed
  load or write must reach every caller and allow a fresh attempt.
- `refresh` checks [overlapping loads](../../../guides/operations.md#startup-and-refresh)
  with memory storage and an asynchronous provider. Each caller gets its own
  result and the last load to start wins storage. The first two cases force
  the earlier load to finish last, once for each caller.
- `background` checks FIFO admission, the concurrency limit and cleanup when
  tasks succeed, fail, lose their place on round cancellation or encounter shutdown.

The fast-check scheduler controls promise completion at explicit steps in the
test doubles. These tests run in process without HTTP traffic or timing thresholds.

## Mutation checks

StrykerJS has a separate [test package](../stryker/package.json) and lockfile.
Use Node.js 22.18+ on the 22.x line or 24.11+ for this toolchain. Run the
commands below from the repository root. The scheduler target uses the
scheduler install above. The semver target also needs the root dev dependencies
(`npm ci --ignore-scripts`) for the npm semver reference.

```sh
npm --prefix src/test/stryker ci --ignore-scripts
NRF_MUTATE=semver npm --prefix src/test/stryker run mutate
```

Select one target per run. Two workers operate on temporary copies and stop
testing each mutation at the first failure.

| `NRF_MUTATE` | Mutation scope | Tests |
| --- | --- | --- |
| `scheduler` (default) | `shareInFlight` through `cached` and `createWarmupQueue` | Schedules with seed 42, fixed cases in `edges.js`, cache unit tests |
| `semver` | All of `semver.js` | Boundary cases and npm reference comparisons |
| `file-cache` | All of `file-cache.js` | Disk boundary cases and existing file cache tests with a loopback registry |
| `performance` | All of `performance.js` | Resource limit and live tuning cases |

Read the counts for killed, timed-out and surviving mutants separately.
Stryker counts timeouts as detected. For example, removing the body of the
queue drain loop stalls the worker. A survivor can also be equivalent, as
when a version counter used only for equality changes direction.
Append `-- --reporters clear-text,json` for a local `reports/mutation/mutation.json`.

The test package overrides `minimatch` under Stryker and `qs` under its HTTP
client to pick up advisory fixes outside their declared ranges. When updating
Stryker, check whether each override is still needed. Run
`npm --prefix src/test/stryker audit --include=dev` and repeat all four targets.
