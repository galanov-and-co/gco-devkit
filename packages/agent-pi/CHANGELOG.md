# Changelog

## [1.0.4](https://github.com/galanov-and-co/gco-devkit/compare/agent-pi-v1.0.3...agent-pi-v1.0.4) (2027-01-02)


### Bug Fixes

* correct small defects in the packages, shared workflows and project template ([#2324](https://github.com/galanov-and-co/gco-devkit/issues/2324)) ([5bae57d](https://github.com/galanov-and-co/gco-devkit/commit/5bae57d9f4a42e2787f3ecede6a8fc96443dd6e1))

## [1.0.3](https://github.com/galanov-and-co/gco-devkit/compare/agent-pi-v1.0.2...agent-pi-v1.0.3) (2026-12-17)


### Dependencies

* npm and github-actions non-major updates, Node 26.14.0, Playwright 1.65.2 ([#1985](https://github.com/galanov-and-co/gco-devkit/issues/1985)) ([da1b885](https://github.com/galanov-and-co/gco-devkit/commit/da1b8856e23cf41c885e065e1e7878c604ba7428))

## [1.0.2](https://github.com/galanov-and-co/gco-devkit/compare/agent-pi-v1.0.1...agent-pi-v1.0.2) (2026-12-14)


### Bug Fixes

* **agent-pi:** run on pi 1.10.0 ([#1937](https://github.com/galanov-and-co/gco-devkit/issues/1937)) ([c0964fd](https://github.com/galanov-and-co/gco-devkit/commit/c0964fd03d8b02a3693f20c2af9b6b2453bc1cf3))
* **agent:** refuse a path holding % or \ on the edge build ([#1913](https://github.com/galanov-and-co/gco-devkit/issues/1913)) ([5c2c1bf](https://github.com/galanov-and-co/gco-devkit/commit/5c2c1bfe39a2127130807391ea127581e925f35d)), refs [#1883](https://github.com/galanov-and-co/gco-devkit/issues/1883)


### Dependencies

* update vitest monorepo to v5 ([#1499](https://github.com/galanov-and-co/gco-devkit/issues/1499)) ([04d5838](https://github.com/galanov-and-co/gco-devkit/commit/04d583828c1176571aa4e0401ec28ff5bc2056f0)), refs [#1395](https://github.com/galanov-and-co/gco-devkit/issues/1395)

## [1.0.1](https://github.com/galanov-and-co/gco-devkit/compare/agent-pi-v1.0.0...agent-pi-v1.0.1) (2026-11-13)


### Bug Fixes

* **deps:** clear the OSV scan findings on main ([#1172](https://github.com/galanov-and-co/gco-devkit/issues/1172)) ([309c429](https://github.com/galanov-and-co/gco-devkit/commit/309c42997b2cff04e20e02b65035cf9fcb627793))

## [1.0.0](https://github.com/galanov-and-co/gco-devkit/compare/agent-pi-v1.0.0...agent-pi-v1.0.0) (2026-10-13)


### ⚠ BREAKING CHANGES

* **agent:** createAgent takes each harness as its package's factory built it; install @galanov-and-co/agent-pi, -claude or -codex beside the core. A Pi response stream cut mid-answer is now transient and retried.
* **i18n-cli:** gco-i18n translate needs the harness package of each provider it runs on.

### Features

* **agent-claude:** the Claude harness for @galanov-and-co/agent ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent-codex:** the Codex harness for @galanov-and-co/agent ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent-pi:** the Pi harness for @galanov-and-co/agent, in both builds ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent:** a Pi model request with no first byte in 300 s is ended as transient ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent:** a picture in run() is bytes or an https link, with an optional detail (P6) ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent:** createAgent takes each harness as its package's factory built it, and a Pi response stream cut mid-answer is transient and retried (G1) ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent:** every paid Pi request carries a cost, reported by fal or estimated at fal's prices ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent:** the routing table's Codex cells move to gpt-6-sol and gpt-6-luna, and retrieval's Claude cell to claude-haiku-5-5 ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **i18n-cli:** translate builds each harness from its own package ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))
