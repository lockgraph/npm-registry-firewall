# npm-registry-firewall   📦📦🔥

[![CI](https://github.com/lockgraph/npm-registry-firewall/actions/workflows/ci.yaml/badge.svg?branch=master)](https://github.com/lockgraph/npm-registry-firewall/actions/workflows/ci.yaml)
[![Maintainability](https://lockgraph.github.io/npm-registry-firewall/repometry/maintainability.svg)](https://lockgraph.github.io/npm-registry-firewall/repometry/#overview?area=maintainability)
[![Test coverage](https://lockgraph.github.io/npm-registry-firewall/repometry/coverage.svg)](https://lockgraph.github.io/npm-registry-firewall/repometry/#overview?area=coverage)
[![npm (tag)](https://img.shields.io/npm/v/npm-registry-firewall)](https://www.npmjs.com/package/npm-registry-firewall)

**npm-registry-firewall** is a self-hosted registry proxy. It hides blocked versions from npm
and checks tarball requests against the same rules. Run it on a developer machine or share
one endpoint with your team.

## Key Features

- Combine [standard fields][fields] and negate individual checks with `!`
  - `name` — package name
  - `org` — npm scope
  - `version` — semver range
  - `license` — license identifier or the [OSI group][osi]
  - `dateRange` — publication dates
  - `age` — days since publication
  - `username` — npm publisher
- Block vulnerable releases by [advisory severity][audit], with CVE and GHSA exceptions.
- Write a [custom filter][filters] or load a [plugin][plugins] from a file or package.
- Give each [registry path][profiles] its own rules and share [presets][presets] across paths.
- [Warm the cache][warmup] from project dependencies or local traffic. Store metadata and advisories separately.
- Extend the built-in HTTP server with middleware or select the [optional µWS transport][uws].
- Run on Node.js 14+ or Bun with **zero required runtime dependencies**.
- Deploy on Linux, macOS or Windows.

## Try it locally

**1.** Save this as `firewall.json` to block `eventsource@1.1.0`.

```json
{
  "server": {"host": "127.0.0.1", "port": 8080},
  "firewall": {
    "/npm": {
      "registry": "https://registry.npmjs.org",
      "rules": [{"deny": {"name": "eventsource", "version": "1.1.0"}}]
    }
  }
}
```

**2.** Start the proxy.

```sh
npm install npm-registry-firewall
npx npm-registry-firewall ./firewall.json
```

**3.** In another terminal, check the decision and the versions npm sees.

```sh
curl -sS http://127.0.0.1:8080/npm/_check/eventsource/1.1.0
# {"eventsource@1.1.0":"deny"}

npm view eventsource versions --registry=http://127.0.0.1:8080/npm/
```

The list should omit `1.1.0`. The flag applies to this command only. To use the proxy for a
project, add `registry=http://127.0.0.1:8080/npm/` to its `.npmrc` and keep the proxy running.

## What gets filtered

Only requests routed through the proxy reach its [policy checks][flow]. The proxy uses registry
metadata and optional advisories without scanning archive contents. Before rollout, check scoped
registries, lockfile URLs, local caches and direct Git or tarball dependencies.

## Guides

| Task | Guide |
| --- | --- |
| Trace a request from npm to the upstream registry | [Architecture][flow] |
| Configure TLS, registry credentials, limits or a Node.js app | [Configuration and API][configuration] |
| Set rule order, exceptions and audit thresholds | [Policies][policies] |
| Extend policy checks | [Plugins][plugins] · [Examples][examples] |
| Verify decisions, manage caches and monitor the proxy | [Operations][operations] |
| Run tests and benchmarks or contribute | [Development][development] |

[Issues](https://github.com/lockgraph/npm-registry-firewall/issues) · [Security policy and threat model][security]

[configuration]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/configuration.md
[profiles]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/configuration.md#multiple-profiles
[presets]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/configuration.md#presets
[uws]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/configuration.md#optional-µws-transport
[policies]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/policies.md
[fields]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/policies.md#standard-fields
[osi]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/policies.md#osi-licenses
[filters]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/policies.md#custom-filters
[flow]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/architecture.md#request-flow
[audit]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/policies.md#npm-audit-rules
[plugins]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/plugins.md
[operations]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/operations.md
[warmup]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/operations.md#startup-and-refresh
[development]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/development.md
[examples]: https://github.com/lockgraph/npm-registry-firewall/tree/master/examples
[security]: https://github.com/lockgraph/npm-registry-firewall/blob/master/SECURITY.md

## License

[MIT](https://github.com/lockgraph/npm-registry-firewall/blob/master/LICENSE)
