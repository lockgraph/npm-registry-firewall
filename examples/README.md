# Examples

[Quick start](../README.md#try-it-locally) · [Policy rules](../guides/policies.md) · [Plugins](../guides/plugins.md)

## Check install scripts before audit

Run the following command from the repository root with port 8080 free.

```sh
node src/main/js/cli.js examples/plugins.json
```

[plugins.json](plugins.json) loads [install-scripts.mjs](install-scripts.mjs) from the same directory.
It denies versions that declare a `preinstall` or `postinstall` script in their registry metadata.
Other versions proceed to the audit plugin. The example reads script names without running the scripts.

Use `http://127.0.0.1:8080/npm/` as the registry. See [Operations](../guides/operations.md) for
single-version and bulk checks.

## Shared package ranking

[redis-popularity.mjs](redis-popularity.mjs) works with a connected `redis` v5 client and Redis 7.
Supply the client in your own application. The firewall has no Redis dependency.

```js
import {createApp} from 'npm-registry-firewall'
import {redisPopularity} from './examples/redis-popularity.mjs'

const app = createApp({
  ...config,
  popularity: {limit: 100, provider: redisPopularity(client, 200, 86400)},
  warmup: {popular: 20}
})
await app.start()
```

This example keeps up to 200 names per route in a sorted set. The ranking resets 24 hours after
the first observation in each window. Each instance can read up to 100 names and warm the top 20.
Use a dedicated Redis namespace for instances that should share rankings. Set client timeouts
and close the client after stopping the apps. See the [provider contract](../guides/operations.md#popularity-provider).

## Historical rule examples

[QIWI rules](qiwi-std-firewall-rules.js) combine version restrictions with publisher exceptions.
[License filtering](osi-compliant-licenses.js) shows a custom predicate using a historical license list.
Both files are CommonJS snippets. Review the policies and save them as `.cjs` before reusing them in an
ES module project. Check the current license list and handle missing license metadata in your own filter.
