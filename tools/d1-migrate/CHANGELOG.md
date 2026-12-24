# Changelog

## [2.1.3](https://github.com/galanov-and-co/gco-devkit/compare/d1-migrate-v2.1.2...d1-migrate-v2.1.3) (2026-12-14)


### Dependencies

* npm and github-actions non-major updates, Node 26.14.0, Playwright 1.65.2 ([#1985](https://github.com/galanov-and-co/gco-devkit/issues/1985)) ([da1b885](https://github.com/galanov-and-co/gco-devkit/commit/da1b8856e23cf41c885e065e1e7878c604ba7428))

## [2.1.2](https://github.com/galanov-and-co/gco-devkit/compare/d1-migrate-v2.1.1...d1-migrate-v2.1.2) (2026-12-14)


### Dependencies

* update vitest monorepo to v5 ([#1499](https://github.com/galanov-and-co/gco-devkit/issues/1499)) ([04d5838](https://github.com/galanov-and-co/gco-devkit/commit/04d583828c1176571aa4e0401ec28ff5bc2056f0)), refs [#1395](https://github.com/galanov-and-co/gco-devkit/issues/1395)

## [2.1.1](https://github.com/galanov-and-co/gco-devkit/compare/d1-migrate-v2.1.0...d1-migrate-v2.1.1) (2026-12-12)


### Bug Fixes

* **d1-migrate:** declare its Node floor; fix five package READMEs ([#1893](https://github.com/galanov-and-co/gco-devkit/issues/1893)) ([41ec179](https://github.com/galanov-and-co/gco-devkit/commit/41ec179a062d60e34d564a9bf6d38bda39646877))

## [2.1.0](https://github.com/galanov-and-co/gco-devkit/compare/d1-migrate-v2.0.1...d1-migrate-v2.1.0) (2026-11-19)


### Features

* **d1-migrate:** refuse a rebuild that fills a missing column or drops a referenced table ([#1342](https://github.com/galanov-and-co/gco-devkit/issues/1342)) ([4caa3fa](https://github.com/galanov-and-co/gco-devkit/commit/4caa3faf8d6412f0469c3ee2b43ab17f6544589b))

## [2.0.1](https://github.com/galanov-and-co/gco-devkit/compare/d1-migrate-v1.0.0...d1-migrate-v2.0.1) (2026-07-18)


### ⚠ BREAKING CHANGES

* **devkit:** \`create-gco-app check\` is removed. Use \`gco-doctor\` instead.

### Features

* **ci:** read GitHub Packages via one organization secret ([#57](https://github.com/galanov-and-co/gco-devkit/issues/57)) ([0a30db3](https://github.com/galanov-and-co/gco-devkit/commit/0a30db3d18ab921ff2c40aff12c2ceb3c9d56f0b))
* **create-gco-app:** full parity audit + Part 2 acceptance suite ([2f78f88](https://github.com/galanov-and-co/gco-devkit/commit/2f78f8899053058d84eb46a19b07ff302c2e5301))
* **devkit:** consolidate compliance checks into gco-doctor; extract DB migrate packages ([49f0d42](https://github.com/galanov-and-co/gco-devkit/commit/49f0d428ed6244a8c9a00e6718e527f07b362970))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))
