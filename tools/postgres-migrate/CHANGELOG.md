# Changelog

## [3.2.9](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v3.2.8...postgres-migrate-v3.2.9) (2026-12-22)


### Dependencies

* Update non-major dependencies ([#2133](https://github.com/galanov-and-co/gco-devkit/issues/2133)) ([e61097d](https://github.com/galanov-and-co/gco-devkit/commit/e61097d7e50a006fa0ec848e8f30ca7f54a6b5b0))

## [3.2.8](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v3.2.7...postgres-migrate-v3.2.8) (2026-12-15)


### Dependencies

* **create-gco-app:** update go toolchain to v1.27.5 ([#1673](https://github.com/galanov-and-co/gco-devkit/issues/1673)) ([a7d2b42](https://github.com/galanov-and-co/gco-devkit/commit/a7d2b4226a81a3864028b0bb112dc7664e0419aa))

## [3.2.7](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v3.2.6...postgres-migrate-v3.2.7) (2026-12-14)


### Dependencies

* update vitest monorepo to v5 ([#1499](https://github.com/galanov-and-co/gco-devkit/issues/1499)) ([04d5838](https://github.com/galanov-and-co/gco-devkit/commit/04d583828c1176571aa4e0401ec28ff5bc2056f0)), closes [#1395](https://github.com/galanov-and-co/gco-devkit/issues/1395)

## [3.2.6](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v3.2.5...postgres-migrate-v3.2.6) (2026-12-11)


### Bug Fixes

* **postgres-migrate:** build the migration program on Go 1.26.12 ([82103a9](https://github.com/galanov-and-co/gco-devkit/commit/82103a9f7db0215f075d75854395e09f2e1fadcd))

## [3.2.5](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v3.2.4...postgres-migrate-v3.2.5) (2026-12-09)


### Dependencies

* **create-gco-app:** Update module github.com/pressly/goose/v3 to v3.30.2 ([#1487](https://github.com/galanov-and-co/gco-devkit/issues/1487)) ([e369bad](https://github.com/galanov-and-co/gco-devkit/commit/e369bad332fdfd13cb2dbeac90a3730dfc43a066))
* Update npm non-major dependencies ([#1478](https://github.com/galanov-and-co/gco-devkit/issues/1478)) ([fbaf3ab](https://github.com/galanov-and-co/gco-devkit/commit/fbaf3abd9f3bf4c7fc962f87f3a562c92bde05cd))

## [3.2.4](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v3.2.3...postgres-migrate-v3.2.4) (2026-11-16)


### Bug Fixes

* **postgres-migrate:** name a lock-wait cancellation one way whenever it lands ([#1287](https://github.com/galanov-and-co/gco-devkit/issues/1287)) ([a59f530](https://github.com/galanov-and-co/gco-devkit/commit/a59f530e6dd2ad122c4043c92f54a4d1dbc31bcd))

## [3.2.3](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v3.2.2...postgres-migrate-v3.2.3) (2026-11-15)


### Bug Fixes

* **deps:** bump otel to 1.47.0 to clear GHSA-q7gw-24fr-5p69 ([#1202](https://github.com/galanov-and-co/gco-devkit/issues/1202)) ([c5b76e2](https://github.com/galanov-and-co/gco-devkit/commit/c5b76e20de2fc91f2d1189fa45c69bd8fdd9baaa))
* **postgres-migrate:** name the cancellation when SIGTERM lands as a query starts ([#1218](https://github.com/galanov-and-co/gco-devkit/issues/1218)) ([756de44](https://github.com/galanov-and-co/gco-devkit/commit/756de4425f039212224e317bca45b8468aa99be4)), closes [#1217](https://github.com/galanov-and-co/gco-devkit/issues/1217)

## [3.2.2](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v3.2.1...postgres-migrate-v3.2.2) (2026-11-13)


### Bug Fixes

* **create-gco-app:** scaffold Go services on Go 1.26.11 ([#1184](https://github.com/galanov-and-co/gco-devkit/issues/1184)) ([a51bf9d](https://github.com/galanov-and-co/gco-devkit/commit/a51bf9dcd3f169a0fd9171f74babea9ba9c6c232))

## [3.2.1](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v3.2.0...postgres-migrate-v3.2.1) (2026-11-11)


### Bug Fixes

* **postgres-migrate:** write string defaults as the TypeScript string they hold ([#1166](https://github.com/galanov-and-co/gco-devkit/issues/1166)) ([0fafb14](https://github.com/galanov-and-co/gco-devkit/commit/0fafb1410922d1c6b8f6202db5b238038035b5f0))

## [3.2.0](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v3.1.0...postgres-migrate-v3.2.0) (2026-11-10)


### Features

* **postgres-migrate:** Go migration program under a session lock ([#1158](https://github.com/galanov-and-co/gco-devkit/issues/1158)) ([5c8e1be](https://github.com/galanov-and-co/gco-devkit/commit/5c8e1be92bf29e7a5f336cefeb29f82f5bbf26ee))

## [3.1.0](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v3.0.0...postgres-migrate-v3.1.0) (2026-10-17)


### Features

* one pinned goose, and migration names gco-doctor accepts ([#988](https://github.com/galanov-and-co/gco-devkit/issues/988)) ([9cb2dbb](https://github.com/galanov-and-co/gco-devkit/commit/9cb2dbbf24c67c3937b9e57e6dbd4daede884792))

## [3.0.0](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v2.0.1...postgres-migrate-v3.0.0) (2026-10-16)


### ⚠ BREAKING CHANGES

* **postgres-migrate:** the `staging` and `production` modes and their DB_URL_STAGING and DB_URL_PRODUCTION variables are removed; a deployed database is migrated by the migration image's `up --schemas`.

### Features

* **postgres-migrate:** up --schemas from the secret file, and generate ([#951](https://github.com/galanov-and-co/gco-devkit/issues/951)) ([86f7d98](https://github.com/galanov-and-co/gco-devkit/commit/86f7d984ed94c7282cf9a7716432639b2d5241d8))


### Bug Fixes

* **postgres-migrate:** name an open transaction, and match pg_toast schemas exactly ([#966](https://github.com/galanov-and-co/gco-devkit/issues/966)) ([7383081](https://github.com/galanov-and-co/gco-devkit/commit/7383081639425d2fa0d6b38e225fcc56f5358bb6))

## [2.0.1](https://github.com/galanov-and-co/gco-devkit/compare/postgres-migrate-v1.0.0...postgres-migrate-v2.0.1) (2026-07-18)


### ⚠ BREAKING CHANGES

* **devkit:** \`create-gco-app check\` is removed. Use \`gco-doctor\` instead.

### Features

* **ci:** read GitHub Packages via one organization secret ([#57](https://github.com/galanov-and-co/gco-devkit/issues/57)) ([0a30db3](https://github.com/galanov-and-co/gco-devkit/commit/0a30db3d18ab921ff2c40aff12c2ceb3c9d56f0b))
* **devkit:** consolidate compliance checks into gco-doctor; extract DB migrate packages ([49f0d42](https://github.com/galanov-and-co/gco-devkit/commit/49f0d428ed6244a8c9a00e6718e527f07b362970))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))
