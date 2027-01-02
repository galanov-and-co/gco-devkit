# Changelog

## [1.1.4](https://github.com/galanov-and-co/gco-devkit/compare/agent-v1.1.3...agent-v1.1.4) (2027-01-02)


### Bug Fixes

* correct small defects in the packages, shared workflows and project template ([#2324](https://github.com/galanov-and-co/gco-devkit/issues/2324)) ([5bae57d](https://github.com/galanov-and-co/gco-devkit/commit/5bae57d9f4a42e2787f3ecede6a8fc96443dd6e1))

## [1.1.3](https://github.com/galanov-and-co/gco-devkit/compare/agent-v1.1.2...agent-v1.1.3) (2026-12-22)


### Dependencies

* Update agent vendor pins ([#2130](https://github.com/galanov-and-co/gco-devkit/issues/2130)) ([6b231dc](https://github.com/galanov-and-co/gco-devkit/commit/6b231dc960c9ef960f3e00fc71341080e1d5bd96))

## [1.1.2](https://github.com/galanov-and-co/gco-devkit/compare/agent-v1.1.1...agent-v1.1.2) (2026-12-15)


### Dependencies

* Update agent vendor pins ([#1953](https://github.com/galanov-and-co/gco-devkit/issues/1953)) ([3f7287c](https://github.com/galanov-and-co/gco-devkit/commit/3f7287cc05c05b1831ebd2ae948e5e1105c28f0b))

## [1.1.1](https://github.com/galanov-and-co/gco-devkit/compare/agent-v1.1.0...agent-v1.1.1) (2026-12-14)


### Bug Fixes

* **agent:** refuse a path holding % or \ on the edge build ([#1913](https://github.com/galanov-and-co/gco-devkit/issues/1913)) ([5c2c1bf](https://github.com/galanov-and-co/gco-devkit/commit/5c2c1bfe39a2127130807391ea127581e925f35d)), closes [#1883](https://github.com/galanov-and-co/gco-devkit/issues/1883)


### Dependencies

* update agent vendor pins ([#1907](https://github.com/galanov-and-co/gco-devkit/issues/1907)) ([7f73e19](https://github.com/galanov-and-co/gco-devkit/commit/7f73e196e3b62e69398408b9d34d405fb6ab18ae))

## [1.1.0](https://github.com/galanov-and-co/gco-devkit/compare/agent-v1.0.2...agent-v1.1.0) (2026-11-22)


### Features

* **agent-codex:** pin @openai/codex 0.169.0, which lists gpt-6.2-sol and gpt-6.2-astra; known gap: below `full` the tool levels offer extra tools (gco-devkit[#1427](https://github.com/galanov-and-co/gco-devkit/issues/1427)) ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))
* **agent:** try Claude first in every text row and name exact model ids: claude-opus-5-5 (basic claude-sonnet-5-5 at high, retrieval claude-haiku-5-5), the max row at xhigh, Codex gpt-6.2-sol, gpt-6.2-astra and gpt-6-luna; needs agent-codex 1.1.0 or later ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))


### Bug Fixes

* **agent-claude:** pin @anthropic-ai/claude-agent-sdk 0.3.325, whose CLI knows claude-sonnet-5-5 and claude-haiku-5-5 ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))
* **agent-codex:** class modelNotFound as invalid and flexUnavailable and policyCapacityUnavailable as transient ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))
* **agent-codex:** turn view_image off where no built-in is given, and prove the rest inert ([#1452](https://github.com/galanov-and-co/gco-devkit/issues/1452)) ([52208a3](https://github.com/galanov-and-co/gco-devkit/commit/52208a3f4fc927adb7ec18cc4041473ce3b1cbdb))
* **i18n-cli:** route on the agent's Claude-first table; a Claude-only run reviews on the translator's own cell ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))

## [1.0.2](https://github.com/galanov-and-co/gco-devkit/compare/agent-v1.0.1...agent-v1.0.2) (2026-11-17)


### Bug Fixes

* **agent:** call readFileSync without a possibly undefined encoding ([#1328](https://github.com/galanov-and-co/gco-devkit/issues/1328)) ([b8f9113](https://github.com/galanov-and-co/gco-devkit/commit/b8f91139b30a35f1d2c36b1a97c9457c403c78e5))

## [1.0.1](https://github.com/galanov-and-co/gco-devkit/compare/agent-v1.0.0...agent-v1.0.1) (2026-11-13)


### Bug Fixes

* **deps:** clear the OSV scan findings on main ([#1172](https://github.com/galanov-and-co/gco-devkit/issues/1172)) ([309c429](https://github.com/galanov-and-co/gco-devkit/commit/309c42997b2cff04e20e02b65035cf9fcb627793))

## [1.0.0](https://github.com/galanov-and-co/gco-devkit/compare/agent-v0.3.0...agent-v1.0.0) (2026-10-13)


### ⚠ BREAKING CHANGES

* **agent:** createAgent takes each harness as its package's factory built it; install @galanov-and-co/agent-pi, -claude or -codex beside the core. A Pi response stream cut mid-answer is now transient and retried.
* **i18n-cli:** gco-i18n translate needs the harness package of each provider it runs on.
* **agent:** image() resolves with a job instead of a run to iterate; image({ runId }) and the media run are removed; generate_image becomes image_create, which answers the job's id at once; stop() no longer cancels a job; job.submitted and job.finished change shape; the Agent interface gains video and image.get; the fal key needs assets:read. See the README's "Moving from 0.3.0".

### Features

* **agent-claude:** the Claude harness for @galanov-and-co/agent ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent-codex:** the Codex harness for @galanov-and-co/agent ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent-pi:** the Pi harness for @galanov-and-co/agent, in both builds ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent:** ./testing export with a fake media provider (G2) ([bc14a78](https://github.com/galanov-and-co/gco-devkit/commit/bc14a78e1f56dc0e17313053b6b3be8e74d3fa64))
* **agent:** a bytes reference is uploaded privately and sent as a signed link (P3) ([bc14a78](https://github.com/galanov-and-co/gco-devkit/commit/bc14a78e1f56dc0e17313053b6b3be8e74d3fa64))
* **agent:** a download ends when it stalls, an upload at its bound (P2) ([bc14a78](https://github.com/galanov-and-co/gco-devkit/commit/bc14a78e1f56dc0e17313053b6b3be8e74d3fa64))
* **agent:** a failed submit says when it was never sent (P4) ([bc14a78](https://github.com/galanov-and-co/gco-devkit/commit/bc14a78e1f56dc0e17313053b6b3be8e74d3fa64))
* **agent:** a Pi model request with no first byte in 300 s is ended as transient ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent:** a picture in run() is bytes or an https link, with an optional detail (P6) ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent:** createAgent takes each harness as its package's factory built it, and a Pi response stream cut mid-answer is transient and retried (G1) ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent:** every paid Pi request carries a cost, reported by fal or estimated at fal's prices ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent:** image() returns a job; runs get image_create and the job_* tools (P1) ([bc14a78](https://github.com/galanov-and-co/gco-devkit/commit/bc14a78e1f56dc0e17313053b6b3be8e74d3fa64))
* **agent:** the image input has no mask (P5) ([bc14a78](https://github.com/galanov-and-co/gco-devkit/commit/bc14a78e1f56dc0e17313053b6b3be8e74d3fa64))
* **agent:** the routing table's Codex cells move to gpt-6-sol and gpt-6-luna, and retrieval's Claude cell to claude-haiku-5-5 ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))
* **agent:** video() and video.get() stubs that throw invalid ([bc14a78](https://github.com/galanov-and-co/gco-devkit/commit/bc14a78e1f56dc0e17313053b6b3be8e74d3fa64))
* **i18n-cli:** translate builds each harness from its own package ([a020116](https://github.com/galanov-and-co/gco-devkit/commit/a020116a1ca83316f8bce20d12629651ab7924ce))

## [0.3.0](https://github.com/galanov-and-co/gco-devkit/compare/agent-v0.2.1...agent-v0.3.0) (2026-10-08)


### Features

* **agent:** read the routing table with models() ([#842](https://github.com/galanov-and-co/gco-devkit/issues/842)) ([18be43c](https://github.com/galanov-and-co/gco-devkit/commit/18be43c194da82d91ecbefa15c4df9f331646374))


### Bug Fixes

* **agent:** carry each source in the published source maps ([18be43c](https://github.com/galanov-and-co/gco-devkit/commit/18be43c194da82d91ecbefa15c4df9f331646374))
* **agent:** send the package's own version to Codex as clientInfo.version ([18be43c](https://github.com/galanov-and-co/gco-devkit/commit/18be43c194da82d91ecbefa15c4df9f331646374))

## [0.2.1](https://github.com/galanov-and-co/gco-devkit/compare/agent-v0.2.0...agent-v0.2.1) (2026-10-07)


### Bug Fixes

* **agent:** state what 0.2.0 ships in the README ([#820](https://github.com/galanov-and-co/gco-devkit/issues/820)) ([7e84bcf](https://github.com/galanov-and-co/gco-devkit/commit/7e84bcf865aab6c33ccb2e666e1581107caa3ed2))

## [0.2.0](https://github.com/galanov-and-co/gco-devkit/compare/agent-v0.1.0...agent-v0.2.0) (2026-10-07)


### Features

* **agent:** add the Pi harness, the edge build and fal media ([#813](https://github.com/galanov-and-co/gco-devkit/issues/813)) ([32b1574](https://github.com/galanov-and-co/gco-devkit/commit/32b157400617c7df2f54027ac097ff8a172920f6))

## 0.1.0 (2026-10-05)


### Features

* **agent:** add @galanov-and-co/agent with Claude and Codex harnesses ([#745](https://github.com/galanov-and-co/gco-devkit/issues/745)) ([bd0648e](https://github.com/galanov-and-co/gco-devkit/commit/bd0648eec9acc72905c85adb2800e2f57ae5a111))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))


### Tests

* **agent:** wait for the inner sleep before killing in the exited case ([#749](https://github.com/galanov-and-co/gco-devkit/issues/749)) ([14240ba](https://github.com/galanov-and-co/gco-devkit/commit/14240ba2aed26c3e3348e3ef8622c79b11ab4077))
