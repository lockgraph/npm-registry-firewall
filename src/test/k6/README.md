# Mixed HTTP workload with k6

Run from the repository root with Docker. Rebuild after source changes.

```sh
docker build -f src/test/k6/Dockerfile -t nrf-k6 .
docker run --rm --network=none --cpus=1 --memory=768m nrf-k6 200 10
```

With Node.js and k6 on PATH, run the same test directly.

```sh
node src/test/k6/run.js 200 10
```

Arguments are requests per second, duration in seconds and an optional strict p99
limit in milliseconds. For example, `200 30 25` requires p99 below 25 ms.
Use a budget measured on comparable hardware. The default run has no latency gate.

The runner starts a local registry fixture and the proxy on ephemeral loopback
ports. Each k6 iteration sends one request. The mix rotates through filtered
metadata, a single decision, bulk decisions, a blocked archive and a redirect.
The test checks the redirect target without downloading an archive. Expected
403 responses count as successes only for the blocked archive.

The run fails on incorrect responses, unexpected HTTP failures, dropped iterations
or fewer requests than scheduled. The fixed pool of 32 virtual users can itself
limit the offered rate. Check generator capacity before attributing drops to the proxy.

The k6 summary includes startup traffic and reports aggregate request latency.
The final JSON lines give CPU time in microseconds for the Node process (proxy
and fixture together), RSS and used heap in bytes, and resources after shutdown.
For isolated proxy CPU and repeated measurements, use
[bench:local](../../../guides/development.md#local-http-benchmark).
