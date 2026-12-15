# Plugins

[Home](../README.md) · [Policy rules](policies.md) · [Runnable example](../examples/README.md#check-install-scripts-before-audit)

Use a [custom filter](policies.md#custom-filters) for a predicate on one rule. Use a plugin
to return a decision directly, share checks across profiles or prepare data in advance.

## Write a plugin

Export a function that checks one release. For example, warn when the publisher omits
the license from the registry metadata.

```js
export default function missingLicense({entry}) {
  return entry.license ? false : 'warn'
}
```

Return `'allow'`, `'warn'` or `'deny'` to decide, or `false` or `undefined` to continue.
The engine stops on the first truthy result. Promises are supported.

| Context field | Contents |
| --- | --- |
| `entry` | Registry metadata for this release. |
| `rule` | The containing rule. |
| `options` | The options paired with the plugin, defaulting to `rule`. |
| `boundContext` | Package `name`, `registry`, `entrypoint`, `authorization`, resolved `pipeline`, `logger`, `traceId` and, for client requests, `clientIp`. |

Use `boundContext.logger` across awaits to preserve the trace. Pass app-specific state through
options or a closure. See [entry point compatibility](configuration.md#javascript-api) for
plugins that rely on implicit context.

## Load modules from configuration

In a profile's `rules`, reference the module by file, `file:` URL or package name.
Pair it with an options object as `[plugin, options]`. The
[install scripts example](../examples/install-scripts.mjs) checks the selected script
names without executing them.

```json
{
  "policy": "deny",
  "plugin": ["./install-scripts.mjs", {"hooks": ["preinstall", "postinstall"]}]
}
```

Relative file references start in the configuration file's directory. For an object passed
to `createApp`, they start in the working directory. The loader tries Node's `require.resolve`
there, then falls back to dynamic import from the firewall module. Export a function using
ESM `export default` or CommonJS `module.exports`.

## Register plugins

Register a name locally when [creating an app](configuration.md#javascript-api).
Given a configuration whose rules refer to `"scripts"`, supply the function in the plugin map.

```js
import {createApp} from 'npm-registry-firewall'
import scripts from './examples/install-scripts.mjs'

const app = createApp(config, {plugins: {scripts}})
await app.start()
```

`assertPolicy` accepts the same `plugins` map in its options. Built-in names
`npm-registry-firewall/std` and `npm-registry-firewall/audit` take precedence over registered
names, which take precedence over module lookup.

In JavaScript you can pass functions directly. A list runs left to right. Nest each options
pair inside the list. An explicit `plugin` replaces the implicit standard check.

```js
const deprecated = ({entry}) => entry.deprecated ? 'warn' : false
const rule = {
  policy: 'deny',
  plugin: [[scripts, {hooks: ['preinstall']}], deprecated]
}
```

## Errors and hooks

- **Startup.** Modules resolve once per profile before listening. A missing module or a
  non-function export makes `app.start()` reject.
- **Evaluation.** A thrown error or rejected promise is logged and the next step runs.
  Catch errors and return `'deny'` if failure must block a release. The built-in audit
  plugin has [specific failure responses](policies.md#failure-behavior).
- **Warmup.** An optional `plugin.warmup(context)` can run during [startup, refresh](operations.md#startup-and-refresh)
  or [prefetch](operations.md#dependency-prefetch), concurrently with requests. Errors are
  logged. Keep the check usable with a cold cache.

The hook receives `name`, `registry`, `logger` and optional `org`, `traceId` and `clientIp`.
Explicit plugin options merge into this object. The containing rule is omitted when no
separate options are provided.

## Trust and TypeScript

Plugins run with the proxy's privileges and can access registry credentials. Review modules
before loading them and keep authorization data out of logs.

The package exports `TPlugin`, `TValidationContext` and `TPolicy`.

```ts
import type {TPlugin} from 'npm-registry-firewall'

const deprecated: TPlugin = ({entry}) => entry.deprecated ? 'warn' : false
```
