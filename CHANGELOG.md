## [2.17.6](https://github.com/lockgraph/npm-registry-firewall/compare/v2.17.5...v2.17.6) (2027-01-01)

### Fixes & improvements
* perf: cancel redundant mirror downloads and release superseded responses ([080c8d8b](https://github.com/lockgraph/npm-registry-firewall/commit/080c8d8b0588d19a870b6335aa7334e0b2347f54))
* fix: support native HTTP connection pooling and server lifecycle on modern Bun ([30b7289f](https://github.com/lockgraph/npm-registry-firewall/commit/30b7289f34f91e72e74dadec30dff168719c3a7d))
* fix: release paused upstream streams on client disconnect ([8928c021](https://github.com/lockgraph/npm-registry-firewall/commit/8928c0210fe18b0875c521b3c1b1e37a27502152))
* fix: release stopped Bun apps and prevent Deno from retrying cancelled requests ([7c999798](https://github.com/lockgraph/npm-registry-firewall/commit/7c999798eb0ec86c703c58c1963ff5923eb9c96a))
* fix: prevent socket leaks and enforce connection limits and upstream timeouts on Bun ([af02eefa](https://github.com/lockgraph/npm-registry-firewall/commit/af02eefafa863af75945d45aa784d78e3e33ebe7))
* perf: reuse metadata decisions and right-size gunzip buffers ([ea6981bc](https://github.com/lockgraph/npm-registry-firewall/commit/ea6981bc2894be025b4690397407fd3918e1411f))
* perf: cancel stale metadata inflates and track queue pressure ([98f4d91f](https://github.com/lockgraph/npm-registry-firewall/commit/98f4d91f5aba082c97060f673c76b40fe7f7aa70))
* perf: reuse log timestamps and avoid redundant context copies ([ff0fcb14](https://github.com/lockgraph/npm-registry-firewall/commit/ff0fcb1490aef04b4a97a7484b1b40a78a9d256a))
* perf: reduce allocations when rendering filtered packuments ([4b23b070](https://github.com/lockgraph/npm-registry-firewall/commit/4b23b070f108fe4539ac4e39db65bcb2137722f4))
* perf: reuse tarball validation and simplify static denial logging ([64692127](https://github.com/lockgraph/npm-registry-firewall/commit/6469212711617f041dd292c9bf801a5881574b8c))
* perf: avoid redundant regexp validation in static policy snapshots ([b4842339](https://github.com/lockgraph/npm-registry-firewall/commit/b4842339643e1098c6934e8e470d482847757324))
* perf: index matching package rules while preserving policy order ([4c643f27](https://github.com/lockgraph/npm-registry-firewall/commit/4c643f27668e3721d1da8c721e110c763780ac53))
* perf: share immutable policy decisions and reduce cache accounting allocations ([9f122625](https://github.com/lockgraph/npm-registry-firewall/commit/9f1226255c2451a5e46cc62228c2f88109bdeb32))
* perf: reduce native gunzip buffer allocations for small registry responses ([81965604](https://github.com/lockgraph/npm-registry-firewall/commit/8196560424733d790f84daa4f83175fcd6f96b19))
* perf: index static package rules and share bulk policy validation ([0833c14c](https://github.com/lockgraph/npm-registry-firewall/commit/0833c14cc4072ce2187c56315679aea07dc23594))

## [2.17.5](https://github.com/lockgraph/npm-registry-firewall/compare/v2.17.4...v2.17.5) (2026-12-25)

### Fixes & improvements
* perf: defer plugin logger binding and skip redundant policy scan ([c186ba35](https://github.com/lockgraph/npm-registry-firewall/commit/c186ba359af87ab09108d3f283a08f72c9e9a9c2))

## [2.17.4](https://github.com/lockgraph/npm-registry-firewall/compare/v2.17.3...v2.17.4) (2026-12-25)

### Fixes & improvements
* perf: reuse version indexes across static policy evaluations ([5551a04d](https://github.com/lockgraph/npm-registry-firewall/commit/5551a04df49f210165b595426506f8ba09fddef3))

## [2.17.3](https://github.com/lockgraph/npm-registry-firewall/compare/v2.17.2...v2.17.3) (2026-12-25)

### Fixes & improvements
* perf: index exact releases and reuse compiled package ranges ([205fafac](https://github.com/lockgraph/npm-registry-firewall/commit/205fafac8bc1565deaaa6fdd37e3ce0dec35d275))
* perf: skip groups of non-matching package rules across versions ([656f9595](https://github.com/lockgraph/npm-registry-firewall/commit/656f9595413fcdc890bcf58b20b40cdcf06c5c2d))
* fix: reject unsupported policy patterns and align public API types ([7de054f4](https://github.com/lockgraph/npm-registry-firewall/commit/7de054f4c62c7e31793f14d9ae96e4c47048b4e0))
* perf: reduce bulk grouping and HTTP body decoding overhead ([f91abc58](https://github.com/lockgraph/npm-registry-firewall/commit/f91abc5828c7ece90b6b89456cc39c9f5b27460f))
* perf: deduplicate bulk policy checks and reduce parsing allocations ([657d94f9](https://github.com/lockgraph/npm-registry-firewall/commit/657d94f9cfbd1fbb6c7e424210b6d6b841f4f65f))

## [2.17.2](https://github.com/lockgraph/npm-registry-firewall/compare/v2.17.1...v2.17.2) (2026-12-25)

### Fixes & improvements
* fix: address CodeQL findings and improve post-release verification ([7930557b](https://github.com/lockgraph/npm-registry-firewall/commit/7930557b50f5395d8345992fbb01fcfbce189ae1))

## [2.17.1](https://github.com/lockgraph/npm-registry-firewall/compare/v2.17.0...v2.17.1) (2026-12-25)

### Fixes & improvements
* fix: replace bundled TLS credentials with persistent local certificates ([2984ab0](https://github.com/lockgraph/npm-registry-firewall/commit/2984ab0cd420ce804688c84ab0299391562c5a8c))
* fix: release queued decompressions when warmup or refresh expires ([b2f1e7b](https://github.com/lockgraph/npm-registry-firewall/commit/b2f1e7b065ce3124809deed9b0b4af93f1e1ea9a))

## [2.17.0](https://github.com/lockgraph/npm-registry-firewall/compare/v2.16.2...v2.17.0) (2026-12-24)

### Fixes & improvements
* perf: balance metadata decompression by active slot occupancy ([a55a99e](https://github.com/lockgraph/npm-registry-firewall/commit/a55a99ed18e8956af810d6188db4cc06f7d2945a))
* perf: share in-flight metadata reads and bound concurrent decompression ([616749d](https://github.com/lockgraph/npm-registry-firewall/commit/616749d8b2db398687fda7525cdce6bc344025f1))
* fix(http): enforce URL limits before standalone server routing ([ba5ea9e](https://github.com/lockgraph/npm-registry-firewall/commit/ba5ea9e3ea679773533219a1b5bf7bf09eddc425))
* perf(packument): deduplicate uncached metadata parsing across version checks ([925cdb9](https://github.com/lockgraph/npm-registry-firewall/commit/925cdb9c6ab03511ebecbab465bc8d11d5c6bd13))
* perf(packument): restore distribution tags without sorting releases ([27067c6](https://github.com/lockgraph/npm-registry-firewall/commit/27067c64a37f28a3124d6cf53bd3dada0b36bba3))
* perf(semver): prevent cache thrashing during large release scans ([c82c217](https://github.com/lockgraph/npm-registry-firewall/commit/c82c2177333362c51a0d039ad76c0b5002c593cf))
* perf(cache): reuse validated release indexes for audit checks ([1978975](https://github.com/lockgraph/npm-registry-firewall/commit/19789758168f63f683d2c018a17b77f18280454e))
* perf(audit): limit advisory matching to requested releases ([fe1fd04](https://github.com/lockgraph/npm-registry-firewall/commit/fe1fd04aecc8d53ba98a3e14049850ca0c6ffd77))
* perf(cache): reuse static denials for hidden package metadata ([146f102](https://github.com/lockgraph/npm-registry-firewall/commit/146f102e34a850064f03b8d96249d24ba7be480f))
* perf: skip packument rendering during dependency prefetch ([bf5c92f](https://github.com/lockgraph/npm-registry-firewall/commit/bf5c92f6298e76b6eb56205a04f0be73d4b8b68a))

### Features
* feat: enforce strict regexp validation by default ([a1fdb86](https://github.com/lockgraph/npm-registry-firewall/commit/a1fdb86e484795a6de9c2bb933df921fe36d8f8c))

## [2.16.2](https://github.com/lockgraph/npm-registry-firewall/compare/v2.16.1...v2.16.2) (2026-12-17)

### Fixes & improvements
* perf: reuse license and publisher checks across package releases ([10218f8](https://github.com/lockgraph/npm-registry-firewall/commit/10218f842d7f2eb54c482e9d69dcdc5d03f7d1e7))
* perf: streamline version range evaluation and reduce per-release allocations ([01862d3](https://github.com/lockgraph/npm-registry-firewall/commit/01862d3e99aef0209fe8ddedce57540276314f47))
* fix(cache): isolate policy snapshots and skip incomplete packuments ([a99a2e7](https://github.com/lockgraph/npm-registry-firewall/commit/a99a2e782e9e7c3ce238f06a8a3360834de9cc84))
* fix: prevent stale cache writes and cancel redundant mirror reads ([404c2b5](https://github.com/lockgraph/npm-registry-firewall/commit/404c2b58e5e6565f132854e97290c75a897397a9))

## [2.16.1](https://github.com/lockgraph/npm-registry-firewall/compare/v2.16.0...v2.16.1) (2026-12-16)

### Fixes & improvements
* perf: adapt gzip history windows to payload size ([ab8b834](https://github.com/lockgraph/npm-registry-firewall/commit/ab8b83445ac5663f7bc258f8c16f64d2ae6de47f))
* perf: share in-flight packument parsing and gzip responses ([5691e71](https://github.com/lockgraph/npm-registry-firewall/commit/5691e71a26a4121f4ea982b20ce97221ae8860e5))
* perf: defer publication date parsing until required by policy rules ([56fa8dc](https://github.com/lockgraph/npm-registry-firewall/commit/56fa8dc81535d06c701cb96414d6350db4d4e061))
* perf: reduce gunzip allocations for highly compressed metadata ([1e8baf3](https://github.com/lockgraph/npm-registry-firewall/commit/1e8baf39e85a6116c469a3149149b25e7a90ebc1))
* perf: reduce gzip buffers and avoid copying releases for date rules ([79af62e](https://github.com/lockgraph/npm-registry-firewall/commit/79af62e4d0ed4b83806074657d4512aaed49c195))
* fix: release cancelled registry requests and reclaim idle pool capacity ([8fed84d](https://github.com/lockgraph/npm-registry-firewall/commit/8fed84d835d69d88c6bd4e772b941adf5978cfca))

## [2.16.0](https://github.com/lockgraph/npm-registry-firewall/compare/v2.15.0...v2.16.0) (2026-12-16)

### Features
* feat: isolate registry connection pools and bound upstream transfers ([95a5c75](https://github.com/lockgraph/npm-registry-firewall/commit/95a5c75f1db56a9dd8a1c30c54e98289e5447a85))
* feat: bound request inputs and stream authenticated registry downloads ([3ab3aaf](https://github.com/lockgraph/npm-registry-firewall/commit/3ab3aaf09324527de8a2d3a040aa2a444ed119a9))

### Fixes & improvements
* docs: add collapsible legacy policy syntax example ([ff77874](https://github.com/lockgraph/npm-registry-firewall/commit/ff778744bdd36080e6e49671537d2cd010e53539))

## [2.15.0](https://github.com/lockgraph/npm-registry-firewall/compare/v2.14.3...v2.15.0) (2026-12-15)

### Fixes & improvements
* perf: reuse package-level regex matches and streamline metadata filtering ([614d580](https://github.com/lockgraph/npm-registry-firewall/commit/614d580d7cbfe279d7ce7796e30fea47a401bb47))
* perf: reuse package selectors and streamline semver matching ([9edb1a9](https://github.com/lockgraph/npm-registry-firewall/commit/9edb1a9fdd636eedabe87f65c8e555424c5241d2))
* perf: skip disjoint semver ranges before evaluating releases ([9466625](https://github.com/lockgraph/npm-registry-firewall/commit/94666256adf80b404daa3a2a6b4168082bedbde3))
* perf: reduce allocations in synchronous policy evaluation ([2e72e93](https://github.com/lockgraph/npm-registry-firewall/commit/2e72e93e1a6bb76528b5b836626d9289b705754c))
* docs: streamline guides and document request flow ([d3a7939](https://github.com/lockgraph/npm-registry-firewall/commit/d3a7939ab621d900b427cddbc1b4484bf75d1a7d))

### Features
* feat: support policy envelopes, predicate negation and OSI license matching ([67dcf07](https://github.com/lockgraph/npm-registry-firewall/commit/67dcf0731d2a23941ba96d89151e410117a18dfe))

## [2.14.3](https://github.com/lockgraph/npm-registry-firewall/compare/v2.14.2...v2.14.3) (2026-12-15)

### Fixes & improvements
* perf: precompile route matchers and reduce benchmark overhead ([b65445f](https://github.com/lockgraph/npm-registry-firewall/commit/b65445f5283314c16df89b85c8f651f48d82c6d0))

## [2.14.2](https://github.com/lockgraph/npm-registry-firewall/compare/v2.14.1...v2.14.2) (2026-12-14)

### Fixes & improvements
* refactor: simplify policy evaluation, routing, caching and semver ([82e119a](https://github.com/lockgraph/npm-registry-firewall/commit/82e119aa29d2de39077b8d9ff7b92658d200c4d4))

## [2.14.1](https://github.com/lockgraph/npm-registry-firewall/compare/v2.14.0...v2.14.1) (2026-12-14)

### Fixes & improvements
* fix: release abandoned upstream requests and prevent cache buffer retention ([5c6b5b7](https://github.com/lockgraph/npm-registry-firewall/commit/5c6b5b7ce47fcab590337dba955ad8e8d4dcaaf9))
* fix: bound memory retention and release resources across server lifecycles ([11f0eeb](https://github.com/lockgraph/npm-registry-firewall/commit/11f0eeb467768fea031eb33f6a87b4d0159757d6))
* perf: reduce native gunzip buffer allocations ([4d771b5](https://github.com/lockgraph/npm-registry-firewall/commit/4d771b550e74fb41849df0ec7be3670b127a6589))
* perf: match package name lists once per packument ([e6ce4c2](https://github.com/lockgraph/npm-registry-firewall/commit/e6ce4c2a369b884f59f42fd36869414576b80394))

## [2.14.0](https://github.com/lockgraph/npm-registry-firewall/compare/v2.13.3...v2.14.0) (2026-12-14)

### Fixes & improvements
* fix(cache): avoid retaining oversized buffers for cached JSON and gzip responses ([f0d3f36](https://github.com/lockgraph/npm-registry-firewall/commit/f0d3f36729f094820a0a1f4d46391699d82a3db6))
* perf: narrow policy checks, skip range misses and refill bulk slots independently ([2b0375b](https://github.com/lockgraph/npm-registry-firewall/commit/2b0375b6535f3bcb159386161fb953a605d27565))
* perf: precompile policy ranges, share mirror reads and tune gzip ([032bced](https://github.com/lockgraph/npm-registry-firewall/commit/032bcedd5049e983889dc0c027166a460dc22570))
* perf: batch built-in audit checks across unresolved releases ([f252bea](https://github.com/lockgraph/npm-registry-firewall/commit/f252beadaa4e47e70d717759dd607712d5007ff5))
* perf: limit background contention and expose cached runtime metrics ([1880925](https://github.com/lockgraph/npm-registry-firewall/commit/18809252af94fdfcfa7c338cc7c89ca0c8b23a84))
* fix: cancel expired warmup requests and bound packument processing ([b14648c](https://github.com/lockgraph/npm-registry-firewall/commit/b14648c285085582419e55bdec231c194150a7fa))
* perf: stream bulk request decoding and support configurable body limits ([5820e8c](https://github.com/lockgraph/npm-registry-firewall/commit/5820e8c11e882e8dce12eb395cc1eb6d608a8f19))
* perf: exclude cached decisions from bulk concurrency limits ([881689e](https://github.com/lockgraph/npm-registry-firewall/commit/881689ec196d39bf2f2761e95a0875cd3c97a2bd))
* perf: reuse static policy fingerprints and bulk registry context ([fe2cc89](https://github.com/lockgraph/npm-registry-firewall/commit/fe2cc898bc25523bd1560190e2882dd33accf96c))
* perf: streamline policy evaluation and latest tag resolution ([109b823](https://github.com/lockgraph/npm-registry-firewall/commit/109b8232e1c42ab161751ad4465cb4a2f0775895))
* perf: bound packument decompression concurrency and memory usage ([8f03b67](https://github.com/lockgraph/npm-registry-firewall/commit/8f03b675744af4416d51332d30ea37eae02682f2))
* fix: bound audit batches and isolate queues per application ([d1bc7d1](https://github.com/lockgraph/npm-registry-firewall/commit/d1bc7d1dd488bd8de5f9703ecb8cb39bb0b36aed))
* perf: optimize packument processing and expose per-app performance settings ([33ed6b2](https://github.com/lockgraph/npm-registry-firewall/commit/33ed6b29bee7b830f290438b945be5c3684f0ea6))
* perf: group bulk policy checks and skip redundant dependency prefetc ([b98cecf](https://github.com/lockgraph/npm-registry-firewall/commit/b98cecfa4e1cb6f8f026b97aed180e2d0749e5c2))
* refactor: boost proxy performance ([a64f130](https://github.com/lockgraph/npm-registry-firewall/commit/a64f1301fbcfe53c76d824b80d14d96e62bf1687))
* fix(warmup): bound transitive dependency traversal and prevent cycles ([6c61b4a](https://github.com/lockgraph/npm-registry-firewall/commit/6c61b4aeb88b6cb68436b3c61ba47bad6f87df92))
* docs: reorganize documentation into task-oriented guides ([4275aa0](https://github.com/lockgraph/npm-registry-firewall/commit/4275aa029d5dc6ccba7ac7f723750b0964f947f4))
* fix(cache): enforce TTL on reads and handle concurrent expiration ([6bce5bd](https://github.com/lockgraph/npm-registry-firewall/commit/6bce5bdbc072b1bb4ef0237eb533e9bc8fd507e8))

### Features
* feat: support live concurrency tuning and accelerate uncached filtering ([779dc83](https://github.com/lockgraph/npm-registry-firewall/commit/779dc83b8ac6f08e1f03077bb4aca82d53991b0a))
* feat(cache): add pluggable package popularity tracking for warmup and refresh ([a41804b](https://github.com/lockgraph/npm-registry-firewall/commit/a41804b42a0d6d7145329ef31ace2632bcdde64e))
* feat(cache): retain frequently read file entries in a bounded LRU cache ([48e2e6b](https://github.com/lockgraph/npm-registry-firewall/commit/48e2e6b8f70244ab0e0bbe636feb192d97c6e2dd))
* feat(cache): add persistent file storage with TTL and integrity checks ([893f73d](https://github.com/lockgraph/npm-registry-firewall/commit/893f73d76312d7af0d3ead6dc5a55d7b0f5d06f1))
* feat(audit): support per-rule CVE and GHSA exclusions ([6100202](https://github.com/lockgraph/npm-registry-firewall/commit/6100202be0de9c4bd97ff2c6d3b133c4d147d308))
* feat(plugins): support external plugins and precompile rule pipelines ([e8267b8](https://github.com/lockgraph/npm-registry-firewall/commit/e8267b8d8ec59671400e9c36b9e40fceb0731cf1))

## [2.13.3](https://github.com/lockgraph/npm-registry-firewall/compare/v2.13.2...v2.13.3) (2026-12-13)

### Fixes & improvements
* fix(firewall): bound semver complexity and prevent regex abuse ([c72703f](https://github.com/lockgraph/npm-registry-firewall/commit/c72703f3a90057021d21b18f60ac094e26ddb23c))
* fix(semver): implement native range matching and remove runtime dependency on npm ([a422fdc](https://github.com/lockgraph/npm-registry-firewall/commit/a422fdc0c83e48df09b3dfc61d039bcc391e4ea3))
* fix(http): preserve filtered metadata across encodings and coalesce gzip requests ([d628ae7](https://github.com/lockgraph/npm-registry-firewall/commit/d628ae79b3d1ca436332b6e712ea4548d687d6a9))
* fix(cache): isolate registry metadata by credentials and prevent audit queue stalls ([c3d4a53](https://github.com/lockgraph/npm-registry-firewall/commit/c3d4a5399157f256a24210a9372c63426b960950))
* fix(cache): isolate app instances and release cache state on shutdown ([98b200f](https://github.com/lockgraph/npm-registry-firewall/commit/98b200f3971d1af574c9461bfdd255a06a2c51dc))
* perf(http): compile routes, stream proxy responses and coalesce decompression ([3d81ca2](https://github.com/lockgraph/npm-registry-firewall/commit/3d81ca2d9f21416ee5d5010e477371b38d1a837d))
* fix(warmup): bound concurrent prefetches and correct dependency depth ([c5051dc](https://github.com/lockgraph/npm-registry-firewall/commit/c5051dc663ae5b8a9fbf86dc9e182b4f88a5abea))
* fix(cache): enforce byte limits and stop warmup on cache overflow ([8cbcf49](https://github.com/lockgraph/npm-registry-firewall/commit/8cbcf4906b54004c8640805dc86d6bcba3fc437f))

## [2.13.2](https://github.com/antongolub/npm-registry-firewall/compare/v2.13.1...v2.13.2) (2023-11-02)

### Fixes & improvements
* docs: add roadmap ([bf87caf](https://github.com/antongolub/npm-registry-firewall/commit/bf87caf98f4e6b23a798bf350f458700fa8f7d83))

## [2.13.1](https://github.com/antongolub/npm-registry-firewall/compare/v2.13.0...v2.13.1) (2023-11-02)

### Fixes & improvements
* docs: mention presentation at HolyJS 2022 ([bd39b9d](https://github.com/antongolub/npm-registry-firewall/commit/bd39b9d987e53f5ce0a320036fa4a54809e22c32))

## [2.13.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.12.0...v2.13.0) (2023-10-30)

### Features
* feat: provide check api ([593093a](https://github.com/antongolub/npm-registry-firewall/commit/593093a076971941d571a2b31c19079240099b1a))

## [2.12.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.11.0...v2.12.0) (2023-10-28)

### Features
* feat: export `assertPolicy` helper to check pkg version against the rules preset ([11e5287](https://github.com/antongolub/npm-registry-firewall/commit/11e528704afe2b69259330c290d2722a2baa9cfc))

### Fixes & improvements
* refactor: separate engine firewall domain ([f779be5](https://github.com/antongolub/npm-registry-firewall/commit/f779be538ad05a1c83acdef36a69d697ec4eafa8))

## [2.11.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.10.1...v2.11.0) (2023-10-28)

### Fixes & improvements
* docs: allow zlib option in typings ([1d22e9e](https://github.com/antongolub/npm-registry-firewall/commit/1d22e9e1e375cf096f11b5eecc8b2dcb460326f2))

### Features
* feat: provide support for bun ([f69951e](https://github.com/antongolub/npm-registry-firewall/commit/f69951e80921f1db48f1b0542395d0e5e5acb8e4))

## [2.10.1](https://github.com/antongolub/npm-registry-firewall/compare/v2.10.0...v2.10.1) (2022-12-12)


### Bug Fixes

* add fromArrayBufferToBuffer util ([754163a](https://github.com/antongolub/npm-registry-firewall/commit/754163a33468048f8b7c750a05dc007c8ac94979))

# [2.10.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.9.3...v2.10.0) (2022-12-12)


### Features

* provide zlib customization ([3a55091](https://github.com/antongolub/npm-registry-firewall/commit/3a550910d5d0e5fceee538fd21ba7e349109b44b))

## [2.9.3](https://github.com/antongolub/npm-registry-firewall/compare/v2.9.2...v2.9.3) (2022-12-08)


### Performance Improvements

* tweak up zip layer ([324759b](https://github.com/antongolub/npm-registry-firewall/commit/324759b42c2189096f302cd45dedfe760c183aba))

## [2.9.2](https://github.com/antongolub/npm-registry-firewall/compare/v2.9.1...v2.9.2) (2022-12-08)


### Performance Improvements

* simplify cache hit flow ([b6c6b3a](https://github.com/antongolub/npm-registry-firewall/commit/b6c6b3ac75ad5aabf9fcb33f6b0bfd376b5ccfbc))

## [2.9.1](https://github.com/antongolub/npm-registry-firewall/compare/v2.9.0...v2.9.1) (2022-12-08)


### Bug Fixes

* fix cache bytesLength indicator ([91eeb24](https://github.com/antongolub/npm-registry-firewall/commit/91eeb243b985688a2121c34dc740afc5363d7efb))

# [2.9.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.8.0...v2.9.0) (2022-12-07)


### Bug Fixes

* fix distTags sorter ([7384aad](https://github.com/antongolub/npm-registry-firewall/commit/7384aad9d91eaf32d9b9a2b20cf5b5b393d9ed4e))


### Features

* log denied pkg versions ([3236f67](https://github.com/antongolub/npm-registry-firewall/commit/3236f6713b9b617933a4df0ab76dd7e324ad4fd8))

# [2.8.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.7.1...v2.8.0) (2022-12-07)


### Features

* provide configurable `warmup` depth ([7c70468](https://github.com/antongolub/npm-registry-firewall/commit/7c70468f8de779cd93a42b63c3fba978fac69967))

## [2.7.1](https://github.com/antongolub/npm-registry-firewall/compare/v2.7.0...v2.7.1) (2022-11-23)

# [2.7.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.6.3...v2.7.0) (2022-11-23)


### Features

* make `warmup` configurable ([f31ee91](https://github.com/antongolub/npm-registry-firewall/commit/f31ee91d03cb26f8c38a8676288579ab0f8b3f4d))

## [2.6.3](https://github.com/antongolub/npm-registry-firewall/compare/v2.6.2...v2.6.3) (2022-11-23)


### Bug Fixes

* exclude healthcheck from response-time metric ([d40303d](https://github.com/antongolub/npm-registry-firewall/commit/d40303d36988b1fde2ffa16b967d5b4040c324e3))

## [2.6.2](https://github.com/antongolub/npm-registry-firewall/compare/v2.6.1...v2.6.2) (2022-11-11)


### Bug Fixes

* properly resolve `distTags` ([2358e80](https://github.com/antongolub/npm-registry-firewall/commit/2358e8091e00bbbde8c44a3d6e6c83b57c7cf1a2))

## [2.6.1](https://github.com/antongolub/npm-registry-firewall/compare/v2.6.0...v2.6.1) (2022-11-10)


### Bug Fixes

* fix packuments entrypoint ([7dfd63c](https://github.com/antongolub/npm-registry-firewall/commit/7dfd63ca76e37657f271a24f1624f2052f3117ec))

# [2.6.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.5.5...v2.6.0) (2022-11-10)


### Features

* add `workerConcurrency` to config, simplify config injects ([d877d8c](https://github.com/antongolub/npm-registry-firewall/commit/d877d8c2a41d4d518fbd867a362e28581e56d475))

## [2.5.5](https://github.com/antongolub/npm-registry-firewall/compare/v2.5.4...v2.5.5) (2022-11-10)


### Performance Improvements

* extract deps after packument processing ([020e623](https://github.com/antongolub/npm-registry-firewall/commit/020e6233b55f3f9352c744edb959b8f816bad633))

## [2.5.4](https://github.com/antongolub/npm-registry-firewall/compare/v2.5.3...v2.5.4) (2022-11-10)


### Performance Improvements

* avoid redundant buffers init ([c1ce6c2](https://github.com/antongolub/npm-registry-firewall/commit/c1ce6c215743853ade5f0d65e2b2b55addc0ce2c))

## [2.5.3](https://github.com/antongolub/npm-registry-firewall/compare/v2.5.2...v2.5.3) (2022-11-10)


### Bug Fixes

* fix packument unzip ([6f236d1](https://github.com/antongolub/npm-registry-firewall/commit/6f236d16de27c011b839adc61e0781188722df7e))

## [2.5.2](https://github.com/antongolub/npm-registry-firewall/compare/v2.5.1...v2.5.2) (2022-11-09)


### Bug Fixes

* rm uppercase letters from metrics keys ([317d68f](https://github.com/antongolub/npm-registry-firewall/commit/317d68f1bbe07ea5bb85bd97312aec2f1b9b03a3))

## [2.5.1](https://github.com/antongolub/npm-registry-firewall/compare/v2.5.0...v2.5.1) (2022-11-09)

# [2.5.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.4.0...v2.5.0) (2022-11-09)


### Features

* expose `getMetricsDigest` API ([0270edd](https://github.com/antongolub/npm-registry-firewall/commit/0270edde1d81301c58fd38eb77f3dc8a232b16d0))

# [2.4.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.3.0...v2.4.0) (2022-11-09)


### Features

* log plugin name on error ([a2347ff](https://github.com/antongolub/npm-registry-firewall/commit/a2347ff1414dcd7625b037dac57a2b70cd7b4a00)), closes [#28](https://github.com/antongolub/npm-registry-firewall/issues/28)

# [2.3.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.2.0...v2.3.0) (2022-11-09)


### Features

* add cache state to metrics output ([cdc7019](https://github.com/antongolub/npm-registry-firewall/commit/cdc70193bec27f2cde4e8fbe1892061158b806ec))

# [2.2.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.1.1...v2.2.0) (2022-11-08)


### Features

* add response-time p metrics ([dff120b](https://github.com/antongolub/npm-registry-firewall/commit/dff120b3334fa7cb42fa04e30a4cdc01f66af7fc)), closes [#29](https://github.com/antongolub/npm-registry-firewall/issues/29)

## [2.1.1](https://github.com/antongolub/npm-registry-firewall/compare/v2.1.0...v2.1.1) (2022-11-08)


### Bug Fixes

* clear cache interval on stop ([10347a4](https://github.com/antongolub/npm-registry-firewall/commit/10347a42553122badf39abe67380fdd9f498c9c0))

# [2.1.0](https://github.com/antongolub/npm-registry-firewall/compare/v2.0.0...v2.1.0) (2022-11-06)


### Features

* expose `createRoutes` and `getConfig` API ([7d25627](https://github.com/antongolub/npm-registry-firewall/commit/7d25627e1b24d8bee42c9b0a973c921663240a9f))

# [2.0.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.35.0...v2.0.0) (2022-11-06)


### Features

* v2 ([23f421e](https://github.com/antongolub/npm-registry-firewall/commit/23f421e0675854f49b8a07fe637faf6b3bc46ea1))


### BREAKING CHANGES

* v2

# [1.35.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.34.1...v1.35.0) (2022-11-06)


### Code Refactoring

* make cache singleton ([825bdce](https://github.com/antongolub/npm-registry-firewall/commit/825bdce464432f34a0126dac2566b5ced9f0de55))


### Features

* introduce fallback firewall ([0758bda](https://github.com/antongolub/npm-registry-firewall/commit/0758bda6cf47e21a3742c5a67184543777b958c7))


### BREAKING CHANGES

* new config format

## [1.34.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.34.0...v1.34.1) (2022-11-03)


### Bug Fixes

* fix gunzip pipe ([276b9ab](https://github.com/antongolub/npm-registry-firewall/commit/276b9ab997113a2c2839d7a42e0893d325da11d2))

# [1.34.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.33.4...v1.34.0) (2022-11-03)


### Features

* use workers for gzip ([0d85c8a](https://github.com/antongolub/npm-registry-firewall/commit/0d85c8a261a68bb56718132d45afa4f6fff4c465))

## [1.33.4](https://github.com/antongolub/npm-registry-firewall/compare/v1.33.3...v1.33.4) (2022-11-02)


### Bug Fixes

* inject plugin opts to warmup ctx ([c935fb4](https://github.com/antongolub/npm-registry-firewall/commit/c935fb40019ec8405073ef8aecd50979740484e3))

## [1.33.3](https://github.com/antongolub/npm-registry-firewall/compare/v1.33.2...v1.33.3) (2022-11-02)


### Performance Improvements

* improve packument cache callback ([2e49493](https://github.com/antongolub/npm-registry-firewall/commit/2e4949304c87f89f8401320166d8c587bce916f9))

## [1.33.2](https://github.com/antongolub/npm-registry-firewall/compare/v1.33.1...v1.33.2) (2022-11-01)


### Performance Improvements

* log warmup errors as warings ([39b42a8](https://github.com/antongolub/npm-registry-firewall/commit/39b42a80591bf838b61e3e4a37fb3ce8418ff18c))

## [1.33.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.33.0...v1.33.1) (2022-11-01)


### Bug Fixes

* fix audit plugins warmup, add debug point ([bd4b62c](https://github.com/antongolub/npm-registry-firewall/commit/bd4b62c39e84cfcff08e52e822e07edf51c76691))

# [1.33.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.32.3...v1.33.0) (2022-11-01)


### Features

* add cache byte limit option ([8e525be](https://github.com/antongolub/npm-registry-firewall/commit/8e525be13c6867c3d104acfa95712225850f4dae))

## [1.32.3](https://github.com/antongolub/npm-registry-firewall/compare/v1.32.2...v1.32.3) (2022-11-01)


### Performance Improvements

* store packuments in memory as gzip ([ad602c2](https://github.com/antongolub/npm-registry-firewall/commit/ad602c2485fb95fdb9accb93f6dc2f91aa0cb74f)), closes [#74](https://github.com/antongolub/npm-registry-firewall/issues/74)

## [1.32.2](https://github.com/antongolub/npm-registry-firewall/compare/v1.32.1...v1.32.2) (2022-10-31)


### Performance Improvements

* tweak up cache hit flow ([ae697ef](https://github.com/antongolub/npm-registry-firewall/commit/ae697efbe1f4feafbdcbf4b667d1bc706a125dc2))

## [1.32.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.32.0...v1.32.1) (2022-10-30)


### Performance Improvements

* use concurrent scheme for audit api ([df2906b](https://github.com/antongolub/npm-registry-firewall/commit/df2906b01081ded61e2db8e2ca419955aaa96e2e))

# [1.32.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.31.0...v1.32.0) (2022-10-29)


### Features

* add warmup for audit plugin ([c39fb2b](https://github.com/antongolub/npm-registry-firewall/commit/c39fb2b78764aa603cfe32c04aff6a7a1e855827)), closes [#71](https://github.com/antongolub/npm-registry-firewall/issues/71)


### Performance Improvements

* optimize audit api batches ([9bdb327](https://github.com/antongolub/npm-registry-firewall/commit/9bdb327b19a54c78b600ab2100824c6d8703a974))

# [1.31.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.30.6...v1.31.0) (2022-10-28)


### Bug Fixes

* gzip fixes ([332cce3](https://github.com/antongolub/npm-registry-firewall/commit/332cce31bb1ed1e707e829ef68a05e67094625e1))
* use warmup if cache enabled ([ea98328](https://github.com/antongolub/npm-registry-firewall/commit/ea98328e4cb9db4a03085546abeee423b83059bd))


### Features

* add cache warmup ([622573c](https://github.com/antongolub/npm-registry-firewall/commit/622573c8e1c6c4307605743a4db1cf8c981d5da1))

## [1.30.6](https://github.com/antongolub/npm-registry-firewall/compare/v1.30.5...v1.30.6) (2022-10-28)


### Bug Fixes

* routing ([f334125](https://github.com/antongolub/npm-registry-firewall/commit/f3341250a52c9b63ac62700d0ef9691e902361da))

## [1.30.5](https://github.com/antongolub/npm-registry-firewall/compare/v1.30.4...v1.30.5) (2022-10-28)


### Performance Improvements

* optimize etag generator ([181051f](https://github.com/antongolub/npm-registry-firewall/commit/181051fc5ae1b9e591b2cabd3ad15b37783dc643))
* use redirects for tarballs ([681ed67](https://github.com/antongolub/npm-registry-firewall/commit/681ed67c053754390ed2fcaf646c4ceed6599bad)), closes [#68](https://github.com/antongolub/npm-registry-firewall/issues/68)

## [1.30.4](https://github.com/antongolub/npm-registry-firewall/compare/v1.30.3...v1.30.4) (2022-10-07)


### Performance Improvements

* performance improvements ([0e48a13](https://github.com/antongolub/npm-registry-firewall/commit/0e48a132351c313b900d70e93be0626d9e597ebc))

## [1.30.3](https://github.com/antongolub/npm-registry-firewall/compare/v1.30.2...v1.30.3) (2022-10-06)


### Bug Fixes

* targets proxying race ([6f60886](https://github.com/antongolub/npm-registry-firewall/commit/6f608867c051f4d7bdecef881740d3dcf28fafa1))

## [1.30.2](https://github.com/antongolub/npm-registry-firewall/compare/v1.30.1...v1.30.2) (2022-10-05)


### Bug Fixes

* log only stacktraces of 5xx errors ([43412ce](https://github.com/antongolub/npm-registry-firewall/commit/43412ce276a6391b7a3b980f1e2f939b24ddb378))
* use constant instead of 500 ([3a473a8](https://github.com/antongolub/npm-registry-firewall/commit/3a473a8f643f483e4ca4455d9096a44fb71c361d))

## [1.30.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.30.0...v1.30.1) (2022-10-04)


### Bug Fixes

* do not log stacktrace on 404 ([70af1c0](https://github.com/antongolub/npm-registry-firewall/commit/70af1c06b7d39f709402d5ef1a9204d90b39288a))

# [1.30.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.29.1...v1.30.0) (2022-10-04)


### Features

* support several target registries ([aa06883](https://github.com/antongolub/npm-registry-firewall/commit/aa0688309f541f409b544344ed5dc2c5d3d2d0a4)), closes [#62](https://github.com/antongolub/npm-registry-firewall/issues/62)

## [1.29.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.29.0...v1.29.1) (2022-10-04)


### Bug Fixes

* set 3xx, 404 log level to info ([5028c87](https://github.com/antongolub/npm-registry-firewall/commit/5028c87b176724ffd576910fba4b9d71f1a91ffb))

# [1.29.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.28.0...v1.29.0) (2022-10-02)


### Features

* export `getCtx` as a part of plugin api ([bde1fec](https://github.com/antongolub/npm-registry-firewall/commit/bde1fec31897039e2a50bee33782495a3959ac07))

# [1.28.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.27.0...v1.28.0) (2022-10-02)


### Features

* support custom http agent ([da9c8c7](https://github.com/antongolub/npm-registry-firewall/commit/da9c8c7857a4c2bb27aa970c8a4d5fd1c2db4ebd))

# [1.27.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.26.1...v1.27.0) (2022-10-01)


### Features

* assert http method in firewall mware ([5fb8c10](https://github.com/antongolub/npm-registry-firewall/commit/5fb8c10287b420cced93058864fc72d161d30b67))
* return 304 if etag matches if-none-match header ([ba8ea16](https://github.com/antongolub/npm-registry-firewall/commit/ba8ea16b20e70c1bac8d26c0ce56fa72f528885e))

## [1.26.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.26.0...v1.26.1) (2022-09-30)


### Bug Fixes

* add dot to tarball/packument regexps ([6ccddc1](https://github.com/antongolub/npm-registry-firewall/commit/6ccddc1830496bc1ca72ff7e822eb27ea8e551aa))

# [1.26.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.25.4...v1.26.0) (2022-09-28)


### Features

* log req.method and req.url on end event. ([c9f7a70](https://github.com/antongolub/npm-registry-firewall/commit/c9f7a70e62f82dbb2cc3a350a4377f06e9578d41))
* make log level configurable, add debug logs for http layer ([9231fb7](https://github.com/antongolub/npm-registry-firewall/commit/9231fb7ca2dfbd719495c559868fe4fd6bde938f))
* provide custom http(s) agent cfg ([df46e2f](https://github.com/antongolub/npm-registry-firewall/commit/df46e2f35cfbfce604184436bbb40e28d766e97f)), closes [#59](https://github.com/antongolub/npm-registry-firewall/issues/59)

## [1.25.4](https://github.com/antongolub/npm-registry-firewall/compare/v1.25.3...v1.25.4) (2022-08-04)


### Performance Improvements

* rm redundant regex chunks memo ([75aebc8](https://github.com/antongolub/npm-registry-firewall/commit/75aebc8d76b0f4f3dbd5ad1943ecc89ae2b3e330))

## [1.25.3](https://github.com/antongolub/npm-registry-firewall/compare/v1.25.2...v1.25.3) (2022-08-04)


### Bug Fixes

* handle url-encoded slashes case-insensitively ([ef9a937](https://github.com/antongolub/npm-registry-firewall/commit/ef9a93762dc7b347e3f3cb9034e1dbb6f8128664))

## [1.25.2](https://github.com/antongolub/npm-registry-firewall/compare/v1.25.1...v1.25.2) (2022-07-11)

## [1.25.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.25.0...v1.25.1) (2022-07-09)

# [1.25.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.24.0...v1.25.0) (2022-06-02)


### Features

* add registry option for audit plugin ([32266b5](https://github.com/antongolub/npm-registry-firewall/commit/32266b59c65c7221cc69ac1b880981426770f524))

# [1.24.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.23.2...v1.24.0) (2022-06-02)


### Features

* pass req auth header as config token fallback ([3f8d053](https://github.com/antongolub/npm-registry-firewall/commit/3f8d0530af7ea8556ae3af0059dde7ae16a75eef))

## [1.23.2](https://github.com/antongolub/npm-registry-firewall/compare/v1.23.1...v1.23.2) (2022-05-28)

## [1.23.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.23.0...v1.23.1) (2022-05-14)


### Bug Fixes

* **types:** fix `createLogger` iface ([9129f76](https://github.com/antongolub/npm-registry-firewall/commit/9129f7611b78e2ec8d7172c7b5d6c7f85dc4eae2))

# [1.23.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.22.1...v1.23.0) (2022-04-30)


### Features

* provide cond option for std plugin ([d2e8e8b](https://github.com/antongolub/npm-registry-firewall/commit/d2e8e8b475fc8688ba65b9301dc16200a4183e20)), closes [#41](https://github.com/antongolub/npm-registry-firewall/issues/41)

## [1.22.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.22.0...v1.22.1) (2022-04-29)

# [1.22.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.21.0...v1.22.0) (2022-04-29)


### Features

* support `presets` as string[] ([f8ca3c0](https://github.com/antongolub/npm-registry-firewall/commit/f8ca3c075e45d3930edf1b3692a910e234cc03bd))

# [1.21.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.20.3...v1.21.0) (2022-04-29)


### Features

* support `.c?js` for configs ([3cfad7d](https://github.com/antongolub/npm-registry-firewall/commit/3cfad7d40c7692ad5887bc7c2200b58cb8b6e581)), closes [#38](https://github.com/antongolub/npm-registry-firewall/issues/38)

## [1.20.3](https://github.com/antongolub/npm-registry-firewall/compare/v1.20.2...v1.20.3) (2022-04-29)

## [1.20.2](https://github.com/antongolub/npm-registry-firewall/compare/v1.20.1...v1.20.2) (2022-04-29)


### Bug Fixes

* **config:** normalize `registry` and `entrypoint` fields ([4b3c94c](https://github.com/antongolub/npm-registry-firewall/commit/4b3c94c45cb8b79df7845417487d79bc554ae549))

## [1.20.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.20.0...v1.20.1) (2022-04-28)


### Bug Fixes

* handle packument CL and TE headers clash ([e11eebb](https://github.com/antongolub/npm-registry-firewall/commit/e11eebbc96a1b5ab61ceef758062f87682eea924))

# [1.20.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.19.0...v1.20.0) (2022-04-27)


### Features

* provide configurable cacheFactory ([afb23c0](https://github.com/antongolub/npm-registry-firewall/commit/afb23c039795716f2d7e8564abc2bac05cda4fb7)), closes [#30](https://github.com/antongolub/npm-registry-firewall/issues/30) [#33](https://github.com/antongolub/npm-registry-firewall/issues/33)

# [1.19.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.18.0...v1.19.0) (2022-04-21)


### Features

* add `preset` alias for `extends` ([41a50ac](https://github.com/antongolub/npm-registry-firewall/commit/41a50acd666fdef01c4700748a41e85deef82381)), closes [#22](https://github.com/antongolub/npm-registry-firewall/issues/22)

# [1.18.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.17.0...v1.18.0) (2022-04-19)


### Features

* match org w/o @ prefix ([2faba25](https://github.com/antongolub/npm-registry-firewall/commit/2faba2555919c95625c9164aa28e2b8768a42f8d)), closes [#21](https://github.com/antongolub/npm-registry-firewall/issues/21)

# [1.17.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.16.0...v1.17.0) (2022-04-18)


### Features

* support custom log formatters ([d9b9f3c](https://github.com/antongolub/npm-registry-firewall/commit/d9b9f3c67aa73f3922273394b71d8478ea9ccc05))

# [1.16.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.15.0...v1.16.0) (2022-04-18)


### Features

* **config:** let version be part of name ([2e2bb91](https://github.com/antongolub/npm-registry-firewall/commit/2e2bb910020e8db3d9e3172a767b857ede160a14)), closes [#23](https://github.com/antongolub/npm-registry-firewall/issues/23)
* **config:** support regexp for username, license, name, org ([39188b3](https://github.com/antongolub/npm-registry-firewall/commit/39188b334875bd91f3faf5b5d168c6f760da39f6))

# [1.15.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.14.2...v1.15.0) (2022-04-17)


### Features

* configurable `logger` ([7a2d4fb](https://github.com/antongolub/npm-registry-firewall/commit/7a2d4fbdef6af2ff8f186762318a042059554a96))


### Performance Improvements

* print error stacktrace ([dcab6f1](https://github.com/antongolub/npm-registry-firewall/commit/dcab6f15e72eab17d74ef1e7c3fe2d7f0365e6c9))

## [1.14.2](https://github.com/antongolub/npm-registry-firewall/compare/v1.14.1...v1.14.2) (2022-04-17)

## [1.14.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.14.0...v1.14.1) (2022-04-17)


### Bug Fixes

* **audit:** fix severity range match ([39a6369](https://github.com/antongolub/npm-registry-firewall/commit/39a636923ee8b852716e95c72bfd452588b65a4f))

# [1.14.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.13.1...v1.14.0) (2022-04-17)


### Features

* turn on `gzip` ([573d867](https://github.com/antongolub/npm-registry-firewall/commit/573d86760d5a7ff68ce31756dab9f8b82b7931d4)), closes [#25](https://github.com/antongolub/npm-registry-firewall/issues/25)

## [1.13.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.13.0...v1.13.1) (2022-04-17)

# [1.13.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.12.1...v1.13.0) (2022-04-17)


### Features

* add audit plugin ([f186feb](https://github.com/antongolub/npm-registry-firewall/commit/f186feb0542e413fc3eb71e412b7bd0e84e09caf)), closes [#20](https://github.com/antongolub/npm-registry-firewall/issues/20)
* provide plugin API ([9cc3f9b](https://github.com/antongolub/npm-registry-firewall/commit/9cc3f9b9cf7e2cb51cd8209d9463bd8a9f06c9d1))


### Performance Improvements

* cache improvements, share firewall instances between routes ([6361d6c](https://github.com/antongolub/npm-registry-firewall/commit/6361d6c6b59219fd7a84c117ec490b23473493d8))

## [1.12.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.12.0...v1.12.1) (2022-04-16)

# [1.12.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.11.0...v1.12.0) (2022-04-16)


### Bug Fixes

* update ts libdefs, support `extends` for config top level ([30a2324](https://github.com/antongolub/npm-registry-firewall/commit/30a23245702060d2f0d3de36b970ec7ccad4f0af))


### Features

* expose basic metrics — uptime, cpu, mem usage ([e40bdde](https://github.com/antongolub/npm-registry-firewall/commit/e40bdde7a3b55b12342be231f18c0bcf5fe240d7))

# [1.11.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.10.0...v1.11.0) (2022-04-16)


### Features

* provide `extends` for configs ([187fa24](https://github.com/antongolub/npm-registry-firewall/commit/187fa242abc5e35acaf0758375c4f138c428b1cc)), closes [#12](https://github.com/antongolub/npm-registry-firewall/issues/12)

# [1.10.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.9.2...v1.10.0) (2022-04-16)


### Bug Fixes

* fix cache config init ([e6f95d8](https://github.com/antongolub/npm-registry-firewall/commit/e6f95d8bf73ef1e6bab50442d2d332d2324d812e))
* fix rules resolver for multi-config ([f800a31](https://github.com/antongolub/npm-registry-firewall/commit/f800a31e6314be8bf9d4efb2ced0f9502b68c7fd))
* **type:** allow `warn` policy ([254029d](https://github.com/antongolub/npm-registry-firewall/commit/254029d6568cdea2b96aaac8985d89aef04c2a34))


### Features

* add cache for resolved directives ([836a4c4](https://github.com/antongolub/npm-registry-firewall/commit/836a4c46f852a3a61f76c1427c5bf4e674f3c54d)), closes [#14](https://github.com/antongolub/npm-registry-firewall/issues/14)

## [1.9.2](https://github.com/antongolub/npm-registry-firewall/compare/v1.9.1...v1.9.2) (2022-04-15)

## [1.9.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.9.0...v1.9.1) (2022-04-14)

# [1.9.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.8.0...v1.9.0) (2022-04-14)


### Bug Fixes

* fix run on windows ([74c29a0](https://github.com/antongolub/npm-registry-firewall/commit/74c29a0b690a3cc8e90c106f293989a265b1de72))


### Features

* add custom `filter` ([e6ef827](https://github.com/antongolub/npm-registry-firewall/commit/e6ef82734da4d2725e9e48a8dc6a0e82e38def7b)), closes [#11](https://github.com/antongolub/npm-registry-firewall/issues/11)
* let `filter` be acync ([6777474](https://github.com/antongolub/npm-registry-firewall/commit/6777474433778158efbb1035def821d0c38dd81a)), closes [#11](https://github.com/antongolub/npm-registry-firewall/issues/11)

# [1.8.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.7.0...v1.8.0) (2022-04-13)


### Features

* introduce `warn` directive ([ceef817](https://github.com/antongolub/npm-registry-firewall/commit/ceef817b704cf9a1a8159b8ecf2cba45f979f8c3))

# [1.7.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.6.0...v1.7.0) (2022-04-13)


### Features

* add token auth ([8c0606b](https://github.com/antongolub/npm-registry-firewall/commit/8c0606b8f640b44c17c3de2d138816f695c50728))

# [1.6.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.5.0...v1.6.0) (2022-04-13)


### Features

* add configurable entrypoint for tarballs ([06784d7](https://github.com/antongolub/npm-registry-firewall/commit/06784d77687e849d5710841921a260189cce078b))

# [1.5.0](https://github.com/antongolub/npm-registry-firewall/compare/v1.4.6...v1.5.0) (2022-04-13)


### Bug Fixes

* **firewall:** fix filter by name ([6bbdbb0](https://github.com/antongolub/npm-registry-firewall/commit/6bbdbb04fca1351f907db2b9a38adac92ea6ddcd))


### Features

* add filter by age ([59a1c7b](https://github.com/antongolub/npm-registry-firewall/commit/59a1c7b211353c245b74217eba7b00d2aa548c3c))

## [1.4.6](https://github.com/antongolub/npm-registry-firewall/compare/v1.4.5...v1.4.6) (2022-04-12)


### Performance Improvements

* ci tweak ups ([e709abd](https://github.com/antongolub/npm-registry-firewall/commit/e709abde2f9c10da07bd7e47a9cc22ec429a7779))

## [1.4.5](https://github.com/antongolub/npm-registry-firewall/compare/v1.4.4...v1.4.5) (2022-04-12)


### Performance Improvements

* tech release ([301ebf3](https://github.com/antongolub/npm-registry-firewall/commit/301ebf39c9456a05dbadd114665eabae2a168968))

## [1.4.4](https://github.com/antongolub/npm-registry-firewall/compare/v1.4.3...v1.4.4) (2022-04-12)


### Performance Improvements

* tech release ([5c6ce4d](https://github.com/antongolub/npm-registry-firewall/commit/5c6ce4d9d328a7462f7da5d07ba2c38369796d9e))

## [1.4.3](https://github.com/antongolub/npm-registry-firewall/compare/v1.4.2...v1.4.3) (2022-04-12)

## [1.4.2](https://github.com/antongolub/npm-registry-firewall/compare/v1.4.1...v1.4.2) (2022-04-12)

## [1.4.1](https://github.com/antongolub/npm-registry-firewall/compare/v1.4.0...v1.4.1) (2022-04-12)
