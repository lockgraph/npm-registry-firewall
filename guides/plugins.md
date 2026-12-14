# Plugins

[Home](../README.md) · [Policies](policies.md)

Plugins let a policy inspect registry metadata and return a decision for a package version. A plugin runs inside the firewall process with the same privileges as the process.

## Write a plugin

A plugin is a function that receives a context object. It may return a policy immediately or return a promise.

```js
export default function installScripts({entry, options, rule}) {
  const hooks = options.hooks || ['preinstall', 'install', 'postinstall']
  return hooks.some(hook => entry.scripts?.[hook]) && rule.policy
}
```

The context contains `entry` with registry metadata for this version, `options` paired with the plugin, the containing `rule`, and `boundContext` with request details such as package `name`, `registry`, `entrypoint`, `authorization`, `logger`, and the resolved `pipeline`. Use `boundContext.traceId` for correlation. `boundContext.clientIp` is available for client requests.

The CLI and `npm-registry-firewall/core` pass context explicitly. Use `boundContext.logger` after an `await` to keep the request or background job trace. Supply any other app-specific state through plugin options or a closure. If a plugin calls `getCtx()` or `getConfig()`, run it with `createApp` from the original `npm-registry-firewall` entry point until it uses explicit context.

Return `allow`, `warn`, or `deny` to finish evaluation. Return `false`, `undefined`, or another falsy value to let the next plugin or rule run. The first truthy result ends evaluation, so return only a valid policy string.

This example reads script names without executing package scripts.

## Register plugins

For object configuration, pass named functions through the app's `plugins` option. Registration is local to that app.

```js
import {createApp} from 'npm-registry-firewall'

const scripts = ({entry, options, rule}) =>
  options.hooks.some(hook => entry.scripts?.[hook]) && rule.policy

const app = createApp({
  server: {port: 8080},
  firewall: {
    '/npm': {
      registry: 'https://registry.npmjs.org',
      rules: [{policy: 'deny', plugin: ['scripts', {hooks: ['preinstall']}]}]
    }
  }
}, {plugins: {scripts}})

await app.start()
```

`assertPolicy` also accepts a `plugins` map in its options. The built-in names `npm-registry-firewall/std` and `npm-registry-firewall/audit` are resolved before entries in the custom map.

You can put function references directly in JavaScript config. Use a tuple to give a function its own options.

```js
const deprecated = ({entry}) => entry.deprecated ? 'warn' : false
const rule = {
  policy: 'deny',
  plugin: [[installScripts, {hooks: ['preinstall']}], deprecated]
}
```

Plugin lists run left to right. A pair is `[plugin, options]`. When a rule has a policy but no plugin, the built-in `std` plugin evaluates it. With an explicit plugin, omitted options default to the containing rule.

## Load modules from configuration

String references can name a built-in, an installed package, or a file. File references can be relative paths, absolute paths, or `file:` URLs.

Modules must provide a default export that is a function. ESM uses `export default`. CommonJS can use `module.exports = function`. A CommonJS package or file works when resolved by Node from the config directory.

The CLI takes a config filename as its first argument. Relative plugin paths resolve from that file's directory. The loader looks for packages there using Node's `require.resolve` and falls back to a dynamic import from the firewall module. For an object passed directly to `createApp`, relative references resolve from the current working directory.

The included [plugin example](../examples/plugins.json) loads [install-scripts.mjs](../examples/install-scripts.mjs) beside its config. Run it with `node src/main/js/cli.js examples/plugins.json`.

```json
{
  "policy": "deny",
  "plugin": ["./install-scripts.mjs", {"hooks": ["preinstall", "postinstall"]}]
}
```

For a chain, nest each plugin and its options as a pair, for example `[["@team/policy", {"mode":"strict"}], "./fallback.mjs"]`.

## Errors and hooks

Plugin modules are resolved once per route before the server starts listening. A missing module or an export that is not a function makes `app.start()` reject. Fix the module reference or export, then start the app again.

If a plugin throws or rejects while checking a version, the firewall logs the error and continues to the next plugin or rule. This is fail-open for that plugin. Return `deny` explicitly when a failed check must block the version. The built-in audit plugin returns HTTP 502 for invalid advisory ranges and HTTP 503 when its [queue](configuration.md#performance) is full.

Plugins may define an optional `warmup` function. It can run during [startup, refresh or dependency prefetch](operations.md#cache-and-warmup), concurrently with requests.

Use the hook to populate the same cache as the version check. Always support a cold cache.
Limit concurrent work and keep per-package data bounded.

Warmup receives `name`, `registry`, `logger`, optional `org`, `traceId`, `clientIp` and separate plugin options. If options are the rule itself, only the package context is passed. Errors are logged and do not stop the proxy.

## Trust and TypeScript

Treat every plugin as trusted code. It runs in the proxy process and can access registry credentials through `boundContext.authorization`. Load only code you have reviewed and keep credentials out of plugin logs.

The package exports TypeScript definitions for `TPlugin`, `TValidationContext`, and `TPolicy`. Use `TPlugin` to type the options and return value.

```ts
import type {TPlugin} from 'npm-registry-firewall'

const policy: TPlugin<{hooks: string[]}> = ({entry, options, rule}) =>
  options.hooks.some(hook => entry.scripts?.[hook]) ? rule.policy || 'deny' : false
```
