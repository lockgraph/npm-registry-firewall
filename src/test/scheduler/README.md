# Cache and background scheduling tests

Run from the repository root with Node.js 22.12 or newer. This optional suite
has its own lockfile and runs separately from the root `npm test`.

```sh
npm --prefix src/test/scheduler ci --ignore-scripts --no-audit --no-fund
npm --prefix src/test/scheduler test
node src/test/scheduler/cache.js all 1000 42
```

The arguments are the suite, runs per suite (1–10000) and a signed 32-bit seed.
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
