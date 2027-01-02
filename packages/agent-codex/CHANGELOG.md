# Changelog

## [1.1.4](https://github.com/galanov-and-co/gco-devkit/compare/agent-codex-v1.1.3...agent-codex-v1.1.4) (2027-01-02)


### Bug Fixes

* correct small defects in the packages, shared workflows and project template ([#2324](https://github.com/galanov-and-co/gco-devkit/issues/2324)) ([5bae57d](https://github.com/galanov-and-co/gco-devkit/commit/5bae57d9f4a42e2787f3ecede6a8fc96443dd6e1))

## [1.1.3](https://github.com/galanov-and-co/gco-devkit/compare/agent-codex-v1.1.2...agent-codex-v1.1.3) (2026-12-22)


### Dependencies

* Update agent vendor pins ([#2130](https://github.com/galanov-and-co/gco-devkit/issues/2130)) ([6b231dc](https://github.com/galanov-and-co/gco-devkit/commit/6b231dc960c9ef960f3e00fc71341080e1d5bd96))

## [1.1.2](https://github.com/galanov-and-co/gco-devkit/compare/agent-codex-v1.1.1...agent-codex-v1.1.2) (2026-12-14)


### Dependencies

* update agent vendor pins ([#1907](https://github.com/galanov-and-co/gco-devkit/issues/1907)) ([7f73e19](https://github.com/galanov-and-co/gco-devkit/commit/7f73e196e3b62e69398408b9d34d405fb6ab18ae))

## [1.1.1](https://github.com/galanov-and-co/gco-devkit/compare/agent-codex-v1.1.0...agent-codex-v1.1.1) (2026-11-22)


### Bug Fixes

* **agent-codex:** turn view_image off where no built-in is given, and prove the rest inert ([#1452](https://github.com/galanov-and-co/gco-devkit/issues/1452)) ([52208a3](https://github.com/galanov-and-co/gco-devkit/commit/52208a3f4fc927adb7ec18cc4041473ce3b1cbdb))

## [1.1.0](https://github.com/galanov-and-co/gco-devkit/compare/agent-codex-v1.0.1...agent-codex-v1.1.0) (2026-11-22)


### Features

* **agent-codex:** pin @openai/codex 0.169.0, which lists gpt-6.2-sol and gpt-6.2-astra; known gap: below `full` the tool levels offer extra tools (gco-devkit[#1427](https://github.com/galanov-and-co/gco-devkit/issues/1427)) ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))
* **agent:** try Claude first in every text row and name exact model ids: claude-opus-5-5 (basic claude-sonnet-5-5 at high, retrieval claude-haiku-5-5), the max row at xhigh, Codex gpt-6.2-sol, gpt-6.2-astra and gpt-6-luna; needs agent-codex 1.1.0 or later ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))


### Bug Fixes

* **agent-claude:** pin @anthropic-ai/claude-agent-sdk 0.3.325, whose CLI knows claude-sonnet-5-5 and claude-haiku-5-5 ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))
* **agent-codex:** class modelNotFound as invalid and flexUnavailable and policyCapacityUnavailable as transient ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))
* **i18n-cli:** route on the agent's Claude-first table; a Claude-only run reviews on the translator's own cell ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))

## [1.0.1](https://github.com/galanov-and-co/gco-devkit/compare/agent-codex-v1.0.0...agent-codex-v1.0.1) (2026-11-13)


### Bug Fixes

* **deps:** clear the OSV scan findings on main ([#1172](https://github.com/galanov-and-co/gco-devkit/issues/1172)) ([309c429](https://github.com/galanov-and-co/gco-devkit/commit/309c42997b2cff04e20e02b65035cf9fcb627793))

## [1.0.0](https://github.com/galanov-and-co/gco-devkit/compare/agent-codex-v1.0.0...agent-codex-v1.0.0) (2026-10-13)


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
