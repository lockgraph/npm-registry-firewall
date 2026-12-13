# Policy rules

[Home](../README.md) · [Plugins](plugins.md)

Rules decide whether a package version can pass through the proxy. The standard
plugin is implicit, so a rule can use fields such as `name` and `version`
directly. Rules run in array order. The first matching rule that returns a
policy ends evaluation. A rule that does not match lets evaluation continue.

## Standard fields

| Field | What it matches | Example |
| --- | --- | --- |
| `name` | Package name, optionally followed by `@` and a semver range | `"name": "@babel/*"` |
| `org` | Package scope, with or without the leading `@` | `"org": "@babel"` |
| `version` | The current version against a semver range | `"version": ">=2.0.0 <3.0.0"` |
| `age` | Age in days, optionally a `[minimum, maximum]` interval | `"age": [0, 7]` |
| `dateRange` | Publish timestamp inside inclusive start and end dates | `"dateRange": ["2024-01-01", "2024-12-31T23:59:59.999Z"]` |
| `license` | License identifier, case-insensitive | `"license": "mit"` |
| `username` | npm publisher name, case-insensitive | `"username": "trusted-bot"` |
| `filter` | User supplied predicate function | JavaScript config only |
| `cond` | How specified standard fields combine | `"cond": "or"` |

`name`, `org`, `license` and `username` accept a string, comma-separated strings
or an array. A match on any value satisfies that field. Within string patterns for names and orgs, `*` matches
one or more characters. Other characters are literal. A JavaScript config may
use `RegExp` values for names and orgs.

The `name` field may include a range after the package name. For example, `"eventsource@<1.1.1"`
matches only that package at versions below `1.1.1`. Use the separate `version` field for a range
applying to any matched package. Ranges support semver comparators, `||`, hyphen ranges, `^`, `~`,
and `*`. Use `*` to match all stable versions. A range is limited to 4096 characters and 64
terms. Each `name@range` has the same limits.

For `age`, a single number is the minimum age in days. An array gives an
inclusive minimum and maximum age. Thus `5` selects versions at least five days
old, while `[0, 60]` selects versions published within the last 60 days.
`dateRange` endpoints are inclusive and may be date strings or millisecond
timestamps. The default condition is `and`, so every specified field must
match. Set `cond: "or"` to match when any specified field matches.

## Decisions and ordering

| Policy | Metadata behavior | Tarball behavior |
| --- | --- | --- |
| `allow` | Keep the version visible | Permit the request |
| `warn` | Keep the version visible | Permit and log the matching request |
| `deny` | Remove the version from metadata | Reject with HTTP 403 |

An unmatched rule continues to the next rule. A rule with a matching standard
filter returns its `policy`. If no rule returns a
policy, the version stays available. Put exceptions before broader rules. Here an explicit
exception keeps one release of `legacy-lib` available, even if it is new.

```js
const rules = [
  {policy: 'allow', name: 'legacy-lib', version: '1.2.3'},
  {policy: 'deny', name: 'legacy-lib'},
  {policy: 'warn', age: [0, 7]}
]
```

The `_check` endpoint evaluates the same rules and reports the first resulting
policy for a package version. Metadata requests omit denied versions. If every
version is removed, the metadata endpoint returns 404.

## Custom filters

A custom `filter` replaces the standard field checks on its rule. It may be asynchronous.
Use `entry` for version metadata, `boundContext` for request details and `options` for the
rule settings. The older flattened fields remain available.

```js
const rule = {
  policy: 'deny',
  filter: ({entry}) => Boolean(entry.deprecated)
}
```

If a filter throws, the engine logs the error and continues. Return `true`
from a `deny` filter when a failed check should block the version.
See [Plugins](plugins.md) for reusable checks.

## npm audit rules

The built-in `npm-registry-firewall/audit` plugin queries the registry's
[npm bulk advisory endpoint](https://docs.npmjs.com/cli/v11/commands/npm-audit/#bulk-advisory-endpoint).
Enable it by adding a rule. This example denies critical vulnerabilities, warns on high
and moderate ones, and explicitly allows low ones.

```js
const rules = [{
  plugin: ['npm-registry-firewall/audit', {
    critical: 'deny',
    moderate: 'warn',
    low: 'allow'
  }]
}]
```

The reverse form `{deny: 'critical', warn: 'moderate'}` assigns policies to severity thresholds.
The plugin takes the highest matching severity and looks for a policy at that level,
then at lower levels in order (critical → high → moderate → low).
At each level, an explicit key such as `critical: 'warn'` takes precedence. If several
policies target it, `deny` takes precedence over `warn`, then `allow`. `any` or `'*'` supplies the
fallback policy. Unknown severities use the fallback and cannot override a known severity. When no
mapping applies, the plugin returns `false` and the next rule runs.

Use `exclude` to waive selected advisories for this rule. It accepts a CVE ID,
a GHSA ID, or an array of IDs. Matching is exact and case-insensitive. Invalid
IDs and wildcard patterns are rejected during startup.

```js
const rule = {
  plugin: ['npm-registry-firewall/audit', {
    critical: 'deny',
    moderate: 'warn',
    exclude: ['CVE-2025-12345', 'GHSA-2345-6789-cfgh']
  }]
}
```

Exclusions inspect structured advisory fields (`id`, `github_advisory_id`,
`cve`, and `cves`) and exact `https://github.com/advisories/GHSA-…` URLs.
The plugin does not fetch aliases or infer IDs from free text. Some registries
omit CVE identifiers. If an advisory has a GitHub advisory URL, its GHSA ID can
be used. A grouped advisory is excluded by a CVE only when every ID in its
`cves` list is excluded. Its GHSA ID can exclude the whole advisory. Advisories
without an identifier that matches an exclusion still apply.

Every advisory range is validated, including excluded advisories. The plugin accepts at most 256
range terms across one package's advisories. Invalid or excessive ranges and malformed audit
responses produce HTTP 502 when no fallback registry succeeds. Some registries do not implement
the audit endpoint. Set the rule's `registry` option to use a different audit endpoint.

A network failure is handled like other plugin errors. The firewall logs the error and
continues to the next rule. A successful response with no matching vulnerability also
lets the next rule run.

See [Verify a decision](operations.md#verify-a-decision) for single and bulk checks.
