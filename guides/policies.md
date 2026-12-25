# Policy rules

[Home](../README.md) · [Profiles](configuration.md#multiple-profiles) · [Plugins](plugins.md) · [Verify a decision](operations.md#verify-a-decision)

## Decisions and ordering

Give each standard rule one outer key, `allow`, `deny` or `warn`. Put the conditions inside.
For each release, the firewall evaluates `rules` in order. **The first decision wins.**

```js
const rules = [
  {allow: {name: 'legacy-lib', version: '1.2.3'}},
  {deny: {name: 'legacy-lib'}},
  {warn: {age: [0, 7]}}
]
```

<a name="compatibility"></a>
<details>
<summary>Legacy syntax — the same rules using <code>policy</code></summary>

```js
const rules = [
  {policy: 'allow', name: 'legacy-lib', version: '1.2.3'},
  {policy: 'deny', name: 'legacy-lib'},
  {policy: 'warn', age: [0, 7]}
]
```

Both forms use `npm-registry-firewall/std` and can share a `rules` array.
Flat rules support rule-level presets.
To negate a field, move the conditions inside the action and prefix the field name with `!`.

</details>

| Decision | Metadata | Tarball request |
| --- | --- | --- |
| `allow` | Keep the version | Permit |
| `warn` | Keep the version | Permit and log a warning |
| `deny` | Hide the version | Reject |
| No matching rule | Keep the version | Permit |

Here `legacy-lib@1.2.3` bypasses the age check. To keep that check for this version,
replace the first two rules with `{deny: {name: 'legacy-lib', '!version': '1.2.3'}}`.
See [request flow](architecture.md#request-flow) for HTTP responses.

## Standard fields

All conditions must match by default. Set `cond: 'or'` alongside the fields to match
any condition. An empty body such as `{deny: {}}` matches every release.

Prefix a field name with `!` to negate the entire match. For example,
`{deny: {'!license': ['MIT', 'ISC']}}` blocks releases with neither license,
including releases without license metadata. Use each field once, with or without `!`.

| Field | Example value | Match |
| --- | --- | --- |
| `name` | `"@babel/*"` | Package name, optionally followed by `@range`. |
| `org` | `"@babel"` | Scope with or without `@`. |
| `version` | `">=2.0.0 <3.0.0"` | Semver range for all matching packages. |
| `age` | `[0, 7]` | Days since publication. A number sets a minimum. A pair gives inclusive bounds. |
| `dateRange` | `["2024-01-01", "2024-12-31T23:59:59.999Z"]` | Inclusive timestamps as date strings or Unix milliseconds. |
| `license` | `"mit"` | License ID or [OSI group](#osi-licenses), case-insensitive. |
| `username` | `"trusted-bot"` | Publisher's npm username, case-insensitive. |

`name`, `org`, `license` and `username` accept one string, comma-separated values or an array.
Any value can satisfy that field. In names and scopes, each `*` matches **one or more**
characters. Other characters are literal. JavaScript configurations also accept
[regular expressions](#regular-expressions) for these two fields.
Standard `license` and `username` conditions require strings. A regular expression in
either field causes a configuration error even in `regexp: 'warn'` mode. Use a
[custom filter](#custom-filters) for more complex matching.

Use `"name": "eventsource@<1.1.1"` to restrict a range to one name. The built-in
[semver matcher](../src/main/js/semver.js) supports comparators, `||`, hyphen ranges,
`^`, `~` and `*`. A standalone `*` matches stable releases. Each range, including the range in
`name@range`, can contain up to 4096 characters and 64 terms.

### Regular expressions

To limit ReDoS risk, `regexp: 'strict'` (default) checks `name` and `org` patterns before the
server listens or `assertPolicy` contacts a registry. The same check applies to patterns in
server endpoint settings. Strict mode accepts a conservative subset of native `RegExp`.

- Up to 256 UTF-16 code units in `.source`. Flags `d`, `g`, `i`, `s`, `u` and `y` are allowed.
- Literals, anchors, dots, character classes, escaped metacharacters, `\/`, `\-` and
  `\d`, `\s`, `\w`, `\b` and their uppercase forms.
- At most one `?`, `*` or `+`. For `*` and `+`, start the pattern with `^` or put the
  quantifier last. For example, `/^@team\/[a-z0-9._-]+$/i` is accepted.

For alternatives such as `/^(lib|tool)$/`, use `['lib', 'tool']`.
To keep unsupported expressions, set **`regexp: 'warn'`** at the top level of the
configuration or in the options passed to `assertPolicy`. This logs a warning and runs
the original pattern, which can [block the event loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop#blocking-the-event-loop-redos).
Custom filters, plugins and edits after startup remain trusted JavaScript.

### OSI licenses

The [OSI preset](../examples/osi-compliant-licenses.json) uses `{"deny": {"!license": "OSI"}}`.
Only releases declaring a single listed ID reach the next rule. To accept additional IDs,
use `"!license": ["OSI", "LicenseRef-Team"]`.

The [bundled list](../src/main/js/firewall/plugins/osi.js) combines IDs marked `isOsiApproved`
in [SPDX 3.29.0](https://github.com/spdx/license-list-data/blob/v3.29.0/json/licenses.json)
with IDs in the [OSI directory](https://opensource.org/licenses), including legacy IDs.
Matching requires no network lookup. Missing or non-string values, `UNLICENSED`, the literal
`OSI` and compound expressions such as `MIT OR ISC` are denied by this preset.

## Custom filters

Use `filter` or `!filter` as the only field inside an action. A truthy filter result
triggers the action. With `!filter`, a falsy result triggers it instead. The firewall
waits for asynchronous filters to resolve before applying negation.

```js
const rule = {deny: {filter: ({entry}) => Boolean(entry.deprecated)}}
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
| Broken registry connection, incomplete response or oversized advisory batch | HTTP 502 if no configured mirror succeeds. |
| Registry returns HTTP 5xx | Propagate the error if no configured mirror succeeds. |
| Request deadline or idle registry connection | HTTP 408 or 504. See [server timeouts](configuration.md#server-options). |
| Malformed advisory data or invalid ranges | HTTP 502 if no usable response is available. The limit is 256 range terms across a package's advisories. |
| [Audit queue](configuration.md#bulk-checks-and-advisories) at capacity | HTTP 503. |
