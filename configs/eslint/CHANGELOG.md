# Changelog

## [4.1.1](https://github.com/galanov-and-co/gco-devkit/compare/config-eslint-v4.1.0...config-eslint-v4.1.1) (2026-12-27)


### Bug Fixes

* **configs:** lint packages list as peers only what every project needs ([#2210](https://github.com/galanov-and-co/gco-devkit/issues/2210)) ([14cbbac](https://github.com/galanov-and-co/gco-devkit/commit/14cbbac2f402b6aaf500ea1f99bde70f7255edb9))

## [4.1.0](https://github.com/galanov-and-co/gco-devkit/compare/config-eslint-v4.0.1...config-eslint-v4.1.0) (2026-12-27)


### Features

* lint rules for plain CSS websites and UI libraries ([#2196](https://github.com/galanov-and-co/gco-devkit/issues/2196)) ([f2399fa](https://github.com/galanov-and-co/gco-devkit/commit/f2399fa2fc8286acfed45b38e356681bcd5a3265))

## [4.0.1](https://github.com/galanov-and-co/gco-devkit/compare/config-eslint-v4.0.0...config-eslint-v4.0.1) (2026-11-13)


### Bug Fixes

* **deps:** clear the OSV scan findings on main ([#1172](https://github.com/galanov-and-co/gco-devkit/issues/1172)) ([309c429](https://github.com/galanov-and-co/gco-devkit/commit/309c42997b2cff04e20e02b65035cf9fcb627793))

## [4.0.0](https://github.com/galanov-and-co/gco-devkit/compare/config-eslint-v3.0.0...config-eslint-v4.0.0) (2026-10-01)


### ⚠ BREAKING CHANGES

* **eslint-rules:** every config now reports inline `Intl` constructors, `localeCompare` and digit strips. A later block that declares its own `no-restricted-syntax`, or one passed in `createTsConfig`'s `additionalRules`, drops the shared entries unless it spreads `i18nRestrictedSyntax`. `no-hardcoded-user-string` reports shapes it passed before: accessibility attributes, island props, Alert arguments, router titles and phrases in exported objects; lint a module of developer prose (SQL, prompts) with the rule off, or disable the line with a reason.

### Features

* **eslint-rules:** physical-direction rule, i18n restricted syntax ([#667](https://github.com/galanov-and-co/gco-devkit/issues/667)) ([9a6e838](https://github.com/galanov-and-co/gco-devkit/commit/9a6e838829dbfb2dda5f4db1d1c2068ccd55d752))

## [3.0.0](https://github.com/galanov-and-co/gco-devkit/compare/config-eslint-v2.0.1...config-eslint-v3.0.0) (2026-09-24)


### ⚠ BREAKING CHANGES

* **config-eslint:** the peer eslint-plugin-import is replaced by eslint-plugin-import-x ^4.17.1, and the rules are renamed from import/* to import-x/* (import-x/order, import-x/no-unresolved). Consumers rename their import/* overrides and eslint-disable directives; Expo consumers that relied on an import/resolver setting add import-x/internal-regex '^@/'. See the README's Migrating from 2.x.

### Features

* **config-eslint:** order imports through eslint-plugin-import-x ([#540](https://github.com/galanov-and-co/gco-devkit/issues/540)) ([bd9476a](https://github.com/galanov-and-co/gco-devkit/commit/bd9476a91fc9c04eb374d7a40ffce7b7f5e0af86))

## [2.0.1](https://github.com/galanov-and-co/gco-devkit/compare/config-eslint-v1.0.0...config-eslint-v2.0.1) (2026-07-18)


### Features

* **ci:** read GitHub Packages via one organization secret ([#57](https://github.com/galanov-and-co/gco-devkit/issues/57)) ([0a30db3](https://github.com/galanov-and-co/gco-devkit/commit/0a30db3d18ab921ff2c40aff12c2ceb3c9d56f0b))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))

## 1.0.0 (2026-05-07)


### Features

* bootstrap gco-devkit with config packages (Phase 1) ([d6aa53a](https://github.com/galanov-and-co/gco-devkit/commit/d6aa53aa654b9815a7bfa4f4011c22c144990b6d))
