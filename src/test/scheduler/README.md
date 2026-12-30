# Cache and background scheduling tests

Run from the repository root with Node.js 22.12 or newer. This optional suite
has its own lockfile and runs separately from the root `npm test`.

```sh
npm --prefix src/test/scheduler ci --ignore-scripts --no-audit --no-fund
npm --prefix src/test/scheduler test
node src/test/scheduler/cache.js all 1000 42
```

The npm test script runs the fixed cases in `edges.js` followed by the generated
cases in `cache.js`. Run the latter directly to replay a schedule.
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

After the install above, run StrykerJS from the repository root. npm fetches
the pinned CLI on demand and keeps it outside the project dependencies.

```sh
npm exec --yes --ignore-scripts --package=@stryker-mutator/core@10.3.0 -- \
  stryker run src/test/scheduler/stryker.config.js
```

The configuration selects `shareInFlight` through `cached` in the cache module
and `createWarmupQueue` in the warmup module. Each mutation runs the scheduler
properties with seed 42, the fixed cases and the existing cache unit tests,
stopping at the first failure. Two workers operate on temporary copies.

Read the counts for killed, timed-out and surviving mutants separately.
Stryker counts timeouts as detected. For example, removing the body of the
queue drain loop stalls the worker. A survivor can also be equivalent, as
when a version counter used only for equality changes direction.
Append `--reporters clear-text,json` for a local `reports/mutation/mutation.json`.
