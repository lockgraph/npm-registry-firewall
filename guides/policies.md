# Policy rules

[Home](../README.md) · [Profiles](configuration.md#multiple-profiles) · [Plugins](plugins.md) · [Verify a decision](operations.md#verify-a-decision)

## Decisions and ordering

For each release, the firewall evaluates the profile's `rules` in order. **The first decision
wins**, including `allow` and `warn`. Put exceptions before broader rules.

```js
const rules = [
  {policy: 'allow', name: 'legacy-lib', version: '1.2.3'},
  {policy: 'deny', name: 'legacy-lib'},
  {policy: 'warn', age: [0, 7]}
]
```

| Decision | Metadata | Tarball request |
| --- | --- | --- |
| `allow` | Keep the version | Permit |
| `warn` | Keep the version | Permit and log a warning |
| `deny` | Hide the version | Reject |
| No matching rule | Keep the version | Permit |

Here `legacy-lib@1.2.3` bypasses both later rules. Only releases of other packages reach
the age check. See [request flow](architecture.md#request-flow) for HTTP responses.

## Standard fields

A rule without `plugin` uses `npm-registry-firewall/std`. Specify a `policy` and the fields
to match. All specified fields must match by default (`cond: 'and'`). Use `cond: 'or'` to
accept any matching field. A standard rule with just `policy` matches every release.

| Field | Example value | Match |
| --- | --- | --- |
| `name` | `"@babel/*"` | Package name, optionally followed by `@range`. |
| `org` | `"@babel"` | Scope with or without `@`. |
| `version` | `">=2.0.0 <3.0.0"` | Semver range for all matching packages. |
| `age` | `[0, 7]` | Days since publication. A number sets a minimum. A pair gives inclusive bounds. |
| `dateRange` | `["2024-01-01", "2024-12-31T23:59:59.999Z"]` | Inclusive timestamps as date strings or Unix milliseconds. |
| `license` | `"mit"` | License identifier, case-insensitive. |
| `username` | `"trusted-bot"` | Publisher's npm username, case-insensitive. |

`name`, `org`, `license` and `username` accept one string, comma-separated values or an array.
Any value can satisfy that field. In names and scopes, each `*` matches **one or more**
characters. Other characters are literal. JavaScript configurations also accept `RegExp`
for these two fields.

Use `"name": "eventsource@<1.1.1"` to restrict a range to one name. The built-in
[semver matcher](../src/main/js/semver.js) supports comparators, `||`, hyphen ranges,
`^`, `~` and `*`. A standalone `*` matches stable releases. Each range, including the range in
`name@range`, can contain up to 4096 characters and 64 terms.

## Custom filters

A `filter` **replaces the standard field checks** on its rule. A truthy result applies the
rule's `policy`. A falsy result continues evaluation. Filters may be asynchronous.

```js
const rule = {
  policy: 'deny',
  filter: ({entry}) => Boolean(entry.deprecated)
}
```

Filters receive the [plugin context](plugins.md#write-a-plugin) with rule settings in
`options`. Legacy flattened fields remain available. A thrown error is logged and evaluation
continues. If a failed check must block the release, catch the error and return `true`
from a `deny` filter.

## npm audit rules

The built-in audit plugin sends package names to the registry's
[bulk advisory endpoint](https://docs.npmjs.com/cli/v11/commands/npm-audit/#bulk-advisory-endpoint).
Set `registry` in the plugin options to select another trusted registry.

```js
const rule = {
  plugin: ['npm-registry-firewall/audit', {
    critical: 'deny',
    moderate: 'warn',
    low: 'allow',
    exclude: ['CVE-2025-12345', 'GHSA-2345-6789-cfgh']
  }]
}
```

This example denies critical vulnerabilities, warns on high and moderate ones and allows
low ones. Omit `exclude` unless you intend to waive specific advisories.

1. Find the highest severity affecting the release after exclusions.
2. Starting there, look for a mapping down the scale `critical → high → moderate → low`.
   A direct mapping such as `critical: 'warn'` takes priority over reverse mappings such as
   `deny: 'critical'`. Conflicting reverse mappings prefer `deny`, then `warn`, then `allow`.
3. Use `any` or `'*'` as a fallback for unmapped or unknown severities. A known severity
   outranks an unknown one. No matching advisory or applicable policy lets the next rule run.

### Exclusions

`exclude` accepts one CVE or GHSA ID or an array. Matching is exact and case-insensitive.
Invalid IDs and wildcards fail startup. The plugin checks `id`, `github_advisory_id`,
`cve`, `cves` and exact `https://github.com/advisories/GHSA-…` URLs. It neither fetches
aliases nor infers IDs from text. Some registries supply only a GHSA URL.

To waive a grouped advisory, exclude its GHSA ID or **every** ID in its `cves` list.
All ranges still undergo validation, including excluded ones.

### Failure behavior

| Outcome | Result |
| --- | --- |
| Network error without a successful fallback | Log the error and continue to the next rule. |
| Malformed advisory data or invalid ranges | HTTP 502 if no usable response is available. The limit is 256 range terms across a package's advisories. |
| [Audit queue](configuration.md#bulk-checks-and-advisories) at capacity | HTTP 503. |
