# Security policy

## Report a vulnerability

[Report privately on GitHub](https://github.com/lockgraph/npm-registry-firewall/security/advisories/new).
Include the proxy version, runtime, transport, minimal configuration, steps to reproduce,
expected and observed behavior, and impact. Remove credentials, private keys and internal URLs.

## Versions

Use the latest 2.x release. If you run 1.x, mention whether you can reproduce the issue
on 2.x. For production on Node.js, use a [supported LTS release](https://nodejs.org/en/about/previous-releases).

## Threat model

- **Clients.** Enforce authentication, rate limits and access to individual profiles and
  operational endpoints at the network boundary. A [profile token](guides/configuration.md#request-headers)
  can grant clients access to private packages.
- **Registries.** Decisions depend on upstream metadata and advisories. Trust each mirror
  with the credentials it receives. Use [TLS](guides/configuration.md#tls-and-public-urls)
  and keep package integrity checks enabled on clients.
- **Coverage.** [Package rules](guides/architecture.md#request-flow) apply only to matched routes.
  Other paths pass through. [Direct downloads and local caches](README.md#what-gets-filtered)
  can bypass the proxy entirely.
- **Configuration.** Load only trusted configuration and plugins. They run in the proxy process.
  [Unmatched versions](guides/policies.md#decisions-and-ordering) are allowed.
  Review [plugin error handling](guides/plugins.md#errors-and-hooks) before relying on a check to block access.
