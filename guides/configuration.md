# Configuration and API

[Home](../README.md) · [Operations](operations.md) · [Policies](policies.md) · [Plugins](plugins.md)

## Load a configuration

Use the [quick start](../README.md#try-it-locally) JSON file or a CommonJS module that exports a config object.
Use a `.cjs` extension for CommonJS in an ES module project.

```sh
npx npm-registry-firewall ./firewall.json
```

The JavaScript API accepts a file path or object. Use an object for functions, regular expressions,
custom agents, or in-memory plugins.

```js
import {createApp} from 'npm-registry-firewall'

const app = createApp('./firewall.json')
await app.start()
```

`createApp` returns an app with `server`, normalized `config`, a `cache` getter, and `start()` and
`stop()` methods. Call `await app.stop()` during shutdown to close the server and release app-owned resources.

## Configuration shape

The top-level `server` configures the local HTTP(S) listener. `firewall` is a map from mount path to
upstream registry and policy rules. Each path creates an independent registry profile.

Each profile needs a `registry` URL or array of URLs. Its optional `entrypoint` is the complete public
route URL used in rewritten tarball links, including the path, e.g. `https://packages.example.org/npm`.

### Server options

| Option | Default | Description |
| --- | --- | --- |
| `host` | `127.0.0.1` | Address to bind |
| `port` | `8080` | Listener port, including `0` for an assigned port |
| `base` | `/` | Common URL mount prefix |
| `entrypoint` | Derived from scheme, host, and port | Public server URL used for generated links |
| `secure` | — | TLS key and certificate file paths |
| `healthcheck` | `/healthcheck` | Health endpoint path |
| `ready` | `/ready` with a warmup object, otherwise disabled | Startup readiness endpoint |
| `metrics` | `/metrics` | Metrics endpoint path |
| `keepAliveTimeout` | `61000` ms | HTTP keep-alive timeout |
| `headersTimeout` | `62000` ms | HTTP headers timeout |
| `requestTimeout` | `30000` ms | Request deadline. Set to `0` to disable the timer. |

Set `healthcheck`, `ready` or `metrics` to `null` to disable that endpoint. When `secure` is present, the
loader synchronously reads its key and certificate paths as UTF-8 before creating the HTTPS server.

Use your own TLS files. Relative paths start at the process working directory.

```js
const server = {
  host: '127.0.0.1',
  port: 8443,
  secure: {key: './private/key.pem', cert: './private/cert.pem'},
  entrypoint: 'https://packages.example.org'
}
```

Set `server.entrypoint` to the public origin when a reverse proxy changes the scheme, host or port.
The server appends the mount path unless a profile supplies its own `entrypoint`.

### Other top-level options

| Option | Default | Description |
| --- | --- | --- |
| `agent` | Internal keep-alive HTTP(S) agents | Agent options object or caller-supplied agent instance |
| `log.level` | `info` | Minimum log level |
| `zlib` | `node:zlib` | Module reference for compression support |
| `warmup` | `true` | [Startup package lists and local popularity](operations.md#startup-and-refresh). Boolean and numeric values retain legacy prefetch behavior. |
| `popularity` | Disabled | [Independent popularity provider](operations.md#popularity-provider). Set a bounded top-list limit to opt in. |
| `prefetch` | Legacy depth, off with a warmup object | [Dependency depth and total name limit](operations.md#dependency-prefetch) |
| `warmupLimit` | `128` | Fallback for `prefetch.limit` across all branches and levels |
| `refresh` | Off | Reload selected packages periodically, with `interval` in milliseconds |
| `cache` | `null` | Shared cache or [separate packument and audit providers](operations.md#per-entity-providers) |

For [file storage](operations.md#file-storage), specify `dir`, a positive `ttl` in minutes and a
positive integer `limit` in bytes. Relative paths start at the process working directory.
Set `memoryLimit` to keep frequently read files in memory. It defaults to zero bytes.

See [Operations](operations.md) for cache, warmup, logs, and monitoring. See
[Plugins](plugins.md) for plugin registration.

An `agent` options object creates app-owned `http.Agent` and `https.Agent` pools. With no `agent`,
the proxy uses keep-alive, up to 1,000 sockets per origin, `keepAliveMsecs: 20000` and `timeout: 20000`.
Supplying an options object replaces those defaults. You manage the lifetime of an agent instance
that you supply directly.

## Multiple profiles

Save this as `firewall.cjs` to serve two profiles. Supply the private token through the environment
and restrict access to the private route.

```js
module.exports = {
  server: {port: 8080},
  firewall: {
    '/public': {
      registry: 'https://registry.npmjs.org',
      rules: [{policy: 'deny', age: [0, 7]}]
    },
    '/internal': {
      registry: 'https://packages.example.org/npm',
      token: process.env.NPM_TOKEN
    }
  }
}
```

Profiles are checked in declaration order. Put specific paths first. A final `*` profile matches
any first path segment and uses it as the mount path.

**Credential scope matters.** A profile token authorizes upstream metadata requests for every client
of that route. It takes precedence over client authorization. Without a token, ordinary metadata requests
forward the incoming authorization header.

With a registry array the proxy requests metadata from **all** listed registries in parallel using the
same authorization. It waits for the responses and picks the first success in configuration order.
Keep registries with different access boundaries on separate profiles. The built-in audit plugin also
sends package names to its configured registries.

## Presets

On `server`, firewall profile, and rule objects, `extends` or `preset` loads one or more JSON or
CommonJS references. These names are aliases. Arrays from preset data and local configuration are concatenated.

A preset should export an object for the section that loads it. File paths resolve from the
working directory. Presets load synchronously via `require`, in order, followed by local settings.
For example, save this as `rules.json`.

```json
{"rules": [{"policy": "deny", "name": "eventsource@1.1.0"}]}
```

Use `{registry: 'https://registry.npmjs.org', extends: './rules.json'}` for a profile.
Its inherited rules run before local rules. Top-level configuration does not load presets.

## JavaScript API

`createApp(config, options)` accepts an object or file path. The optional second argument accepts a
logger, cache implementation, and plugin map.

`app.start()` prepares plugin pipelines and starts the listener. `app.stop()` stops the listener and
releases app-managed resources. `app.server` is the Node HTTP or HTTPS server. `app.config` exposes
normalized configuration.

When popularity is enabled, `app.popularity?.top('/npm', 10)` returns a promise for ranked
`{name, count}` entries. See [Popularity provider](operations.md#popularity-provider).

### Check a package policy

`assertPolicy` loads package metadata and resolves to `allow`, `warn`, `deny` or `undefined` when
there is no decision. Pass an expected policy as the second argument to reject on a mismatch.

```js
import {assertPolicy} from 'npm-registry-firewall'

const options = {
  name: 'eventsource',
  version: '1.1.0',
  registry: 'https://registry.npmjs.org',
  rules: [{policy: 'deny', name: 'eventsource@1.1.0'}]
}

await assertPolicy(options, 'deny')
```

Options include `name`, `version`, `registry`, `rules`, and optional `token` and `plugins`.
`rules` may be a single rule or an array. `plugins` maps local names to functions. See
[Policies](policies.md) for rule fields and [Plugins](plugins.md) for plugin options.

## TypeScript

The package includes [type declarations](../src/main/js/index.d.ts) and exports `TPolicy`,
`TPlugin<Options>` and `TValidationContext<Options>`. See the [typed plugin example](plugins.md#trust-and-typescript).

## Migrating from 1.x

Replace the array of firewall entries with a map keyed by each entry's former `base` path.
Move cache configuration to the top level and supply options or a cache instance in place of a factory.
One app shares its server, agent settings, cache and logging across routes. Create separate apps for
different listeners.
