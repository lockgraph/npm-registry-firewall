# Architecture

[Home](../README.md) · [Configuration](configuration.md) · [Policies](policies.md) · [Operations](operations.md)

## Request flow

One [app](../src/main/js/app.js) owns a listener, registry connection pools, queues and caches.
At startup it prepares the routes and resolves each profile's plugins. Both transports use the
same [router](../src/main/js/http/router.js) and [policy engine](../src/main/js/firewall/engine/common.js).

```text
npm client
  └─ listener → server.base
       ├─ health, readiness, metrics
       └─ registry profile
            ├─ metadata, tarball, _check → package metadata → rules → response
            └─ other paths → upstream registry
```

A **packument** is the registry's JSON document for a package, including its versions,
publication times and distribution tags. The [firewall](../src/main/js/firewall/middleware.js)
uses it for all three checks below. Paths are relative to the [profile](configuration.md#multiple-profiles).
The [npm name limit](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#name) is
214 characters including the scope. `@scope/pkg` and `@scope%2Fpkg` count equally.
Versions are limited to [256 characters](https://github.com/npm/node-semver/blob/main/internal/constants.js).
The query counts towards the [URL limit](configuration.md#server-options) and does not change the matched package.

| Request | Response |
| --- | --- |
| `/pkg` (GET or HEAD) | Filtered metadata. `404` if no versions remain, `304` for a matching ETag. |
| `/pkg/-/pkg-1.0.0.tgz` (GET or HEAD) | `302` to the archive or a [proxied download](configuration.md#private-tarballs). `403` if denied, `404` for an unknown release or mismatched package name. |
| [Single or bulk `_check`](operations.md#verify-a-decision) | JSON decisions without an archive request. |

For a metadata response, the [renderer](../src/main/js/firewall/engine/packument.js) rewrites matching
registry URLs in `dist.tarball` to the public profile URL. It preserves tags that still resolve.
If `latest` loses its target, it picks the most recently published remaining stable release,
falling back to a prerelease. Other displaced tags look for a release containing `-<tag>.`.

[Other paths](../src/main/js/mwares/proxy.js) bypass version rules. For one upstream, GET and HEAD
responses stream with backpressure above the [buffer limit](configuration.md#performance) or when
size is unknown. Multiple upstreams require buffered responses.

## What requests can share

Even with storage disabled, overlapping requests can share work within one app.
[Registry priority](configuration.md#multiple-profiles) and decisions stay specific to each profile.

| Work | When it can be reused |
| --- | --- |
| Metadata read | Same package, registry, authorization and [forwarded headers](configuration.md#request-headers), even across overlapping registry lists. |
| Tarball availability probe | Multiple registries trigger HEAD probes. Only probes without forwarded headers or credentials share a lookup by URL. |
| Decompression and parsing | The same compressed buffer can share decompression. Built-ins can share parsing and version validation. Each request with a custom filter or plugin gets its own parsed object. |
| Audit | Releases of a package can share an advisory lookup. If earlier rules decide every release, the engine skips the lookup. |
| Rendered metadata and decisions | Static rules use the same snapshot for lookup and evaluation. Age, custom filters, customized regular expressions, external plugins and audit require fresh evaluation. See [retention after a request](operations.md#cache-and-warmup). |
| Compression | Identical bodies share gzip work by ETag. With storage off, requests for the same static view can still get a plain response or a 304 while gzip runs. |

With a single audit rule and info logging off, tarball and `_check` requests can match
advisories against just the requested versions. The engine still validates the entire packument.

A shared read's timeout starts at dispatch, including the wait for a socket. Joining leaves
the deadline unchanged. A disconnect ends the client's private transfer. Shared reads can
finish for other clients. Success and failure both release the pending entry.

[Startup and refresh](operations.md#startup-and-refresh) use separate reads and audit batches
so cancelling a pass leaves client work intact. Stopping the app cancels pending registry reads.
