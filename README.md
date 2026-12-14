# npm-registry-firewall   📦📦🔥

[![CI](https://github.com/lockgraph/npm-registry-firewall/actions/workflows/ci.yaml/badge.svg?branch=master)](https://github.com/lockgraph/npm-registry-firewall/actions/workflows/ci.yaml)
[![Maintainability](https://lockgraph.github.io/npm-registry-firewall/repometry/maintainability.svg)](https://lockgraph.github.io/npm-registry-firewall/repometry/#overview?area=maintainability)
[![Test coverage](https://lockgraph.github.io/npm-registry-firewall/repometry/coverage.svg)](https://lockgraph.github.io/npm-registry-firewall/repometry/#overview?area=coverage)
[![npm (tag)](https://img.shields.io/npm/v/npm-registry-firewall)](https://www.npmjs.com/package/npm-registry-firewall)

Filter npm package versions before your package manager selects one. Run the proxy locally or share
a registry endpoint with your team. It runs on Node.js 14+ with **zero runtime dependencies**.

## Key Features

- Filter package versions by
  - `name` — package name
  - `org` — npm scope
  - [`version` range][fields] — for example, `>=1.0.0 <2.0.0`
  - `license` — license identifier
  - `dateRange` — publication dates
  - `age` — days since publication
  - `username` — npm publisher
  - a custom [`filter` function][filters]
  - vulnerability severity via the built-in [npm-registry-firewall/audit plugin][audit], with CVE and GHSA exclusions
- Give each [registry path][profiles] its own rules and share [presets][presets] across profiles.
- Load [external plugins][plugins] or extend the built-in HTTP server with middleware.
- [Warm your own packages][warmup], bound dependency prefetch and use separate stores for metadata and advisories.
- Run locally or on your own server without a cloud account or subscription.
- Use Node.js or Bun on Linux, Windows or macOS.
- Run without npm or installed runtime dependencies. [semver.js][semver] handles version comparison and range matching.

## Try it locally

Save this as `firewall.json`. The example blocks one version of `eventsource` and leaves the others visible.

```json
{
  "server": {"host": "127.0.0.1", "port": 8080},
  "firewall": {
    "/npm": {
      "registry": "https://registry.npmjs.org",
      "rules": [{"policy": "deny", "name": "eventsource", "version": "1.1.0"}]
    }
  }
}
```

Start the proxy in one terminal.

```sh
npm install npm-registry-firewall
npx npm-registry-firewall ./firewall.json
```

From a source checkout you can skip installation and run `node src/main/js/cli.js ./firewall.json`
or `bun src/main/js/cli.js ./firewall.json`. See [Development][development] for experimental Deno support.

In a second terminal, check the decision and ask npm for the available versions.

```sh
curl -sS http://127.0.0.1:8080/npm/_check/eventsource/1.1.0
# {"eventsource@1.1.0":"deny"}

npm view eventsource versions --registry=http://127.0.0.1:8080/npm/
```

The list should omit `1.1.0`. The flag only affects this command. To use the proxy for a project,
put `registry=http://127.0.0.1:8080/npm/` in that project's `.npmrc` while the proxy is running.

## What gets filtered

Rules run in order for each version. The first `allow`, `warn` or `deny` ends evaluation.
Versions with no decision remain available. A `warn` logs a warning on a tarball request.

| Request through the proxy | Result |
| --- | --- |
| Package metadata | Hides denied versions, updates distribution tags and rewrites matching registry tarball URLs. Returns `404` if no versions remain. |
| Tarball GET or HEAD | Returns `403` for a denied version, `404` for a missing version or `302` to the upstream tarball. |
| `_check` | Reports the decision without downloading a tarball. |

The proxy only sees requests sent to it. Check existing lockfiles, scoped registry settings and
direct Git or tarball dependencies when rolling it out. It does not inspect the contents of archives.
Treat configuration files and plugins as trusted code.

## Guides

| I want to… | Read |
| --- | --- |
| Run multiple profiles, set up TLS or embed the proxy in Node.js | [Configuration and API][configuration] |
| Match versions, use npm audit or exclude a CVE or GHSA | [Policy rules][policies] |
| Load a local module or register a custom check | [Plugins][plugins] · [Examples][examples] |
| Bound memory, tune warmup or debug a decision | [Operations][operations] |
| Run tests, measure performance or contribute | [Development][development] |

[Issues](https://github.com/lockgraph/npm-registry-firewall/issues) · [Security policy][security]

[configuration]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/configuration.md
[profiles]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/configuration.md#multiple-profiles
[presets]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/configuration.md#presets
[policies]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/policies.md
[fields]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/policies.md#standard-fields
[filters]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/policies.md#custom-filters
[semver]: https://github.com/lockgraph/npm-registry-firewall/blob/master/src/main/js/semver.js
[audit]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/policies.md#npm-audit-rules
[plugins]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/plugins.md
[operations]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/operations.md
[warmup]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/operations.md#cache-and-warmup
[development]: https://github.com/lockgraph/npm-registry-firewall/blob/master/guides/development.md
[examples]: https://github.com/lockgraph/npm-registry-firewall/tree/master/examples
[security]: https://github.com/lockgraph/npm-registry-firewall/blob/master/SECURITY.md

## License

[MIT](https://github.com/lockgraph/npm-registry-firewall/blob/master/LICENSE)
