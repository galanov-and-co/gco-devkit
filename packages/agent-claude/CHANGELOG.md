# Changelog

## [1.0.2](https://github.com/galanov-and-co/gco-devkit/compare/agent-claude-v1.0.1...agent-claude-v1.0.2) (2026-11-13)


### Bug Fixes

* **deps:** clear the OSV scan findings on main ([#1172](https://github.com/galanov-and-co/gco-devkit/issues/1172)) ([309c429](https://github.com/galanov-and-co/gco-devkit/commit/309c42997b2cff04e20e02b65035cf9fcb627793))

## [1.0.1](https://github.com/galanov-and-co/gco-devkit/compare/agent-claude-v1.0.0...agent-claude-v1.0.1) (2026-10-22)


### Bug Fixes

* **agent-claude,llm:** move the MCP SDK to 1.32.1 ([#1069](https://github.com/galanov-and-co/gco-devkit/issues/1069)) ([2a8abbe](https://github.com/galanov-and-co/gco-devkit/commit/2a8abbe63ec2e7aac4e7fa507fe5155592129608))

## [1.0.0](https://github.com/galanov-and-co/gco-devkit/compare/agent-claude-v1.0.0...agent-claude-v1.0.0) (2026-10-13)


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
