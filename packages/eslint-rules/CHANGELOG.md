# Changelog

## [5.1.0](https://github.com/galanov-and-co/gco-devkit/compare/eslint-rules-v5.0.0...eslint-rules-v5.1.0) (2026-12-27)


### Features

* lint rules for plain CSS websites and UI libraries ([#2196](https://github.com/galanov-and-co/gco-devkit/issues/2196)) ([f2399fa](https://github.com/galanov-and-co/gco-devkit/commit/f2399fa2fc8286acfed45b38e356681bcd5a3265))

## [5.0.0](https://github.com/galanov-and-co/gco-devkit/compare/eslint-rules-v4.2.2...eslint-rules-v5.0.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* **eslint-rules:** list a query across modules by function in `schema-ownership`: `crossModuleQueries` names the file, the function, the other modules' tables it uses and the reason. An import those entries do not cover is refused, and so are another module's table named in SQL and an entry whose function is gone
* **eslint-rules:** ESLint refuses `schema-ownership`'s `allowBareImport`. Remove it, or list each function that used another module's tables in `crossModuleQueries`. A table named `<module>__<table>` in a string or a template is now checked too, when `src/<module>/` exists

### Features

* **eslint-rules:** list a query across modules by function in `schema-ownership`: `crossModuleQueries` names the file, the function, the other modules' tables it uses and the reason. An import those entries do not cover is refused, and so are another module's table named in SQL and an entry whose function is gone ([fd65a17](https://github.com/galanov-and-co/gco-devkit/commit/fd65a17d33aabe55743213f6d73d895c66b00102))
* **eslint-rules:** list cross-module queries by function ([#2160](https://github.com/galanov-and-co/gco-devkit/issues/2160)) ([fd65a17](https://github.com/galanov-and-co/gco-devkit/commit/fd65a17d33aabe55743213f6d73d895c66b00102))


### Bug Fixes

* **eslint-rules:** name `scheduleTask()` in `no-set-alarm`'s message ([fd65a17](https://github.com/galanov-and-co/gco-devkit/commit/fd65a17d33aabe55743213f6d73d895c66b00102))

## [4.2.2](https://github.com/galanov-and-co/gco-devkit/compare/eslint-rules-v4.2.1...eslint-rules-v4.2.2) (2026-12-14)


### Dependencies

* update vitest monorepo to v5 ([#1499](https://github.com/galanov-and-co/gco-devkit/issues/1499)) ([04d5838](https://github.com/galanov-and-co/gco-devkit/commit/04d583828c1176571aa4e0401ec28ff5bc2056f0)), closes [#1395](https://github.com/galanov-and-co/gco-devkit/issues/1395)

## [4.2.1](https://github.com/galanov-and-co/gco-devkit/compare/eslint-rules-v4.2.0...eslint-rules-v4.2.1) (2026-12-12)


### Bug Fixes

* **d1-migrate:** declare its Node floor; fix five package READMEs ([#1893](https://github.com/galanov-and-co/gco-devkit/issues/1893)) ([41ec179](https://github.com/galanov-and-co/gco-devkit/commit/41ec179a062d60e34d564a9bf6d38bda39646877))

## [4.2.0](https://github.com/galanov-and-co/gco-devkit/compare/eslint-rules-v4.1.0...eslint-rules-v4.2.0) (2026-12-09)


### Features

* **eslint-rules:** add four Durable Object lifecycle rules ([#1831](https://github.com/galanov-and-co/gco-devkit/issues/1831)) ([ff3b604](https://github.com/galanov-and-co/gco-devkit/commit/ff3b604bde6be0cae69b5442c7bae91556ae2c0b))

## [4.1.0](https://github.com/galanov-and-co/gco-devkit/compare/eslint-rules-v4.0.0...eslint-rules-v4.1.0) (2026-12-05)


### Features

* **eslint-rules:** add keep-objects-asleep for Durable Object code ([#1744](https://github.com/galanov-and-co/gco-devkit/issues/1744)) ([993be35](https://github.com/galanov-and-co/gco-devkit/commit/993be351d84ad5423bc1f4a20bbda2843622c24c))

## [4.0.0](https://github.com/galanov-and-co/gco-devkit/compare/eslint-rules-v3.0.0...eslint-rules-v4.0.0) (2026-11-27)


### ⚠ BREAKING CHANGES

* **eslint-rules:** `schema-ownership` no longer accepts `schemaPackage`. Pass `schemaPaths: ["<package>/schema"]` instead. ESLint refuses the old option at config load.

### Features

* **eslint-rules:** check every D1 binding and schema path a worker has ([#1643](https://github.com/galanov-and-co/gco-devkit/issues/1643)) ([6300de9](https://github.com/galanov-and-co/gco-devkit/commit/6300de9fe45c90886ff09961272e63731f0531a2))

## [3.0.0](https://github.com/galanov-and-co/gco-devkit/compare/eslint-rules-v2.2.0...eslint-rules-v3.0.0) (2026-10-01)


### ⚠ BREAKING CHANGES

* **eslint-rules:** every config now reports inline `Intl` constructors, `localeCompare` and digit strips. A later block that declares its own `no-restricted-syntax`, or one passed in `createTsConfig`'s `additionalRules`, drops the shared entries unless it spreads `i18nRestrictedSyntax`. `no-hardcoded-user-string` reports shapes it passed before: accessibility attributes, island props, Alert arguments, router titles and phrases in exported objects; lint a module of developer prose (SQL, prompts) with the rule off, or disable the line with a reason.

### Features

* **eslint-rules:** physical-direction rule, i18n restricted syntax ([#667](https://github.com/galanov-and-co/gco-devkit/issues/667)) ([9a6e838](https://github.com/galanov-and-co/gco-devkit/commit/9a6e838829dbfb2dda5f4db1d1c2068ccd55d752))

## [2.2.0](https://github.com/galanov-and-co/gco-devkit/compare/eslint-rules-v2.1.0...eslint-rules-v2.2.0) (2026-08-23)


### Features

* **i18n:** scaffold the en-XA pseudo-locale with enforcement gates ([#162](https://github.com/galanov-and-co/gco-devkit/issues/162)) ([dd63166](https://github.com/galanov-and-co/gco-devkit/commit/dd63166593d0caa174efae8f86dd15c542915b8d))
* **i18n:** wire shared runtime into generated apps ([#154](https://github.com/galanov-and-co/gco-devkit/issues/154)) ([6671eb8](https://github.com/galanov-and-co/gco-devkit/commit/6671eb8f5963bc8cba43b1f15623cb9cba4d10f6))

## [2.1.0](https://github.com/galanov-and-co/gco-devkit/compare/eslint-rules-v2.0.1...eslint-rules-v2.1.0) (2026-08-04)


### Features

* **packages:** add @galanov-and-co/i18n and the no-hardcoded-user-string lint ([#133](https://github.com/galanov-and-co/gco-devkit/issues/133)) ([411f656](https://github.com/galanov-and-co/gco-devkit/commit/411f6560a9295338cf4a08f462b17a1b9b00cbc6))
* **scaffolder:** add frontend i18n runtime by default ([#150](https://github.com/galanov-and-co/gco-devkit/issues/150)) ([afaf43f](https://github.com/galanov-and-co/gco-devkit/commit/afaf43f244c1b19e101e2370adafbacf2411f44c))

## [2.0.1](https://github.com/galanov-and-co/gco-devkit/compare/eslint-rules-v1.0.0...eslint-rules-v2.0.1) (2026-07-18)


### Features

* **ci:** read GitHub Packages via one organization secret ([#57](https://github.com/galanov-and-co/gco-devkit/issues/57)) ([0a30db3](https://github.com/galanov-and-co/gco-devkit/commit/0a30db3d18ab921ff2c40aff12c2ceb3c9d56f0b))
* migrate corpus + MCP to gco-wiki; wiki-native scaffolder; slim devkit ([#53](https://github.com/galanov-and-co/gco-devkit/issues/53)) ([064cc03](https://github.com/galanov-and-co/gco-devkit/commit/064cc03a8cd024340731372283e3711a0654a22c))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))

## 1.0.0 (2026-05-07)


### Features

* extract 8 tooling packages from template repo (Phase 2) ([574d36f](https://github.com/galanov-and-co/gco-devkit/commit/574d36fcb037702babf87e40cb9efde0a891d607))
