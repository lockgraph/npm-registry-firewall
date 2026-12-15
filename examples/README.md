# Examples

[Quick start](../README.md#try-it-locally) · [Policy rules](../guides/policies.md) · [Plugins](../guides/plugins.md)

## Check install scripts before audit

From the repository root, start the example on port 8080.

```sh
node src/main/js/cli.js examples/plugins.json
```

[plugins.json](plugins.json) runs [install-scripts.mjs](install-scripts.mjs) before
[audit](../guides/policies.md#npm-audit-rules). Versions declaring `preinstall` or `postinstall`
are denied immediately. [Check a decision](../guides/operations.md#verify-a-decision)
using `http://127.0.0.1:8080/npm/`.

## Shared package ranking

[redis-popularity.mjs](redis-popularity.mjs) implements the
[ranking provider](../guides/operations.md#popularity-provider). Supply a connected
`redis` v5 client for Redis 7 in your own application.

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

Each sorted set holds up to 200 names per profile and expires 24 hours after its first
observation. Each instance can read up to 100 names and warm the top 20. Use a dedicated
Redis namespace for instances sharing rankings.

## Historical rule examples

[QIWI rules](qiwi-std-firewall-rules.js) combine version restrictions with publisher exceptions.
[License filtering](osi-compliant-licenses.js) shows a custom predicate using a historical license list.
Both files are CommonJS snippets. Review the policies and save them as `.cjs` before reusing them in an
ES module project. Check the current license list and handle missing license metadata in your own filter.
