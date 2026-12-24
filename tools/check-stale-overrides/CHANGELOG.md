# Changelog

## [3.1.4](https://github.com/galanov-and-co/gco-devkit/compare/check-stale-overrides-v3.1.3...check-stale-overrides-v3.1.4) (2026-12-16)


### Bug Fixes

* **check-stale-overrides:** pass a run whose only entries need no judging ([#2054](https://github.com/galanov-and-co/gco-devkit/issues/2054)) ([7056cb9](https://github.com/galanov-and-co/gco-devkit/commit/7056cb95c13083555391b09388a0ad620fe1f320))

## [3.1.3](https://github.com/galanov-and-co/gco-devkit/compare/check-stale-overrides-v3.1.2...check-stale-overrides-v3.1.3) (2026-12-14)


### Dependencies

* update vitest monorepo to v5 ([#1499](https://github.com/galanov-and-co/gco-devkit/issues/1499)) ([04d5838](https://github.com/galanov-and-co/gco-devkit/commit/04d583828c1176571aa4e0401ec28ff5bc2056f0)), refs [#1395](https://github.com/galanov-and-co/gco-devkit/issues/1395)

## [3.1.2](https://github.com/galanov-and-co/gco-devkit/compare/check-stale-overrides-v3.1.1...check-stale-overrides-v3.1.2) (2026-12-02)


### ⚠ BREAKING CHANGES

* **i18n:** @galanov-and-co/i18n's FormatJS peer ranges move to the new majors: @formatjs/intl-datetimeformat ^8.2.0, @formatjs/intl-numberformat ^10.1.0, @formatjs/intl-relativetimeformat ^13.0.3, @formatjs/intl-listformat ^9.1.0 and @formatjs/intl-pluralrules ^7.1.0. Twelve languages now format as their format_locale. The @galanov-and-co/i18n/workers/lean export is removed, with FormatClassesMissingError, the build entry's LEAN_WORKERS_ENTRY and syncedCatalogForEntry, and the bundle-input reasons formatjs-class and lean-entry; the build entry's FULL_WORKERS_ENTRY is WORKERS_ENTRY. Import catalogFor from @galanov-and-co/i18n/workers, or run gco-i18n sync, which writes it so.

### Features

* **i18n:** move FormatJS to the CLDR 49 majors ([#1623](https://github.com/galanov-and-co/gco-devkit/issues/1623)) ([2157ad2](https://github.com/galanov-and-co/gco-devkit/commit/2157ad2d4b31f433277851d3b7758ddc6b200ea8))


### Documentation

* **check-stale-overrides:** the probe's second resolve drops only the judged overrides ([#1678](https://github.com/galanov-and-co/gco-devkit/issues/1678)) ([7cb3911](https://github.com/galanov-and-co/gco-devkit/commit/7cb3911cc59d347865fe42b33f0b6129b06215d6))

## [3.1.1](https://github.com/galanov-and-co/gco-devkit/compare/check-stale-overrides-v3.1.0...check-stale-overrides-v3.1.1) (2026-11-25)


### Bug Fixes

* **check-stale-overrides:** pass a run whose every entry is withheld on principle ([#1547](https://github.com/galanov-and-co/gco-devkit/issues/1547)) ([45a54a8](https://github.com/galanov-and-co/gco-devkit/commit/45a54a8001ad09ce4a6f4f90b61be23ba6fee63c))

## [3.1.0](https://github.com/galanov-and-co/gco-devkit/compare/check-stale-overrides-v3.0.4...check-stale-overrides-v3.1.0) (2026-11-22)


### Features

* **create-gco-app:** exact-pin guards and Renovate records ([#1413](https://github.com/galanov-and-co/gco-devkit/issues/1413)) ([7f2554e](https://github.com/galanov-and-co/gco-devkit/commit/7f2554eb190d93f0fd6d9a860b625df65ab61655))

## [3.0.4](https://github.com/galanov-and-co/gco-devkit/compare/check-stale-overrides-v3.0.3...check-stale-overrides-v3.0.4) (2026-11-20)


### Bug Fixes

* **create-gco-app:** wait out the release-age race before failing an install ([#1377](https://github.com/galanov-and-co/gco-devkit/issues/1377)) ([064309c](https://github.com/galanov-and-co/gco-devkit/commit/064309cbc82a2310337a141ed157cd88dce69067))

## [3.0.3](https://github.com/galanov-and-co/gco-devkit/compare/check-stale-overrides-v3.0.2...check-stale-overrides-v3.0.3) (2026-11-08)


### Bug Fixes

* **create-gco-app:** let scan:osv fetch the Go toolchain go.mod declares ([#1144](https://github.com/galanov-and-co/gco-devkit/issues/1144)) ([803d715](https://github.com/galanov-and-co/gco-devkit/commit/803d715eeafef911bc1199b31772fc492fa6a535))

## [3.0.2](https://github.com/galanov-and-co/gco-devkit/compare/check-stale-overrides-v3.0.1...check-stale-overrides-v3.0.2) (2026-10-25)


### Bug Fixes

* **check-stale-overrides:** disable pnpm's optimistic repeat install in probes ([#1104](https://github.com/galanov-and-co/gco-devkit/issues/1104)) ([bb05ab8](https://github.com/galanov-and-co/gco-devkit/commit/bb05ab88f84ecf4099a929a128af914ef5ef366f)), closes [#1099](https://github.com/galanov-and-co/gco-devkit/issues/1099)
* **check-stale-overrides:** fail closed on inconclusive peer probes ([#1079](https://github.com/galanov-and-co/gco-devkit/issues/1079)) ([a1e59f0](https://github.com/galanov-and-co/gco-devkit/commit/a1e59f05fe9169d2452548432dd0c1360ec4cd4d)), closes [#343](https://github.com/galanov-and-co/gco-devkit/issues/343)

## [3.0.1](https://github.com/galanov-and-co/gco-devkit/compare/check-stale-overrides-v3.0.0...check-stale-overrides-v3.0.1) (2026-10-03)


### Bug Fixes

* **check-stale-overrides:** grade version-keyed overrides soundly and never remove an undecidable one ([#484](https://github.com/galanov-and-co/gco-devkit/issues/484)) ([89d4b11](https://github.com/galanov-and-co/gco-devkit/commit/89d4b119fb2673739ec9dd4b2e87a28cc29bb707)), closes [#342](https://github.com/galanov-and-co/gco-devkit/issues/342)
* **check-stale-overrides:** withhold removable verdicts from a cap or hold-down override ([#515](https://github.com/galanov-and-co/gco-devkit/issues/515)) ([72e3295](https://github.com/galanov-and-co/gco-devkit/commit/72e32957d8850f172e6c154731db6187cd2bc31f))

## [3.0.0](https://github.com/galanov-and-co/gco-devkit/compare/check-stale-overrides-v2.0.1...check-stale-overrides-v3.0.0) (2026-08-22)


### ⚠ BREAKING CHANGES

* **check-stale-overrides:** the checker reads `pnpm-workspace.yaml` instead of the root `package.json`, and it fails closed. pnpm 11 ignores a `pnpm.overrides` block in `package.json`, so before this release the tool printed `No overrides found in package.json.` and exited 0 in a repository with live overrides sitting in `pnpm-workspace.yaml` — a green run that had inspected nothing. **A job that was green can now go red on findings that were always there**, and a `pnpm.overrides` or `pnpm.peerDependencyRules` block left in `package.json` is itself reported as an error rather than read.
* **check-stale-overrides:** the exit contract is new. `0` — nothing stale, or every source was read and is empty; `1` — stale entries, which `--apply` can remove; `2` — the checker could not do its job: a missing, unreadable or unparseable input, a probe that failed to resolve, a registry lookup that failed. Anything consuming this tool that treated non-zero as "stale entries found" must now distinguish 1 from 2, and a run that judged nothing no longer passes silently.
* **check-stale-overrides:** `--apply` rewrites `pnpm-workspace.yaml` through a YAML document parser rather than a regex, so the retirement comment attached to each surviving entry is preserved byte for byte, and it no longer leaves a generated lockfile behind in a tree that had none.

### Features

* **devkit:** gate the Expo family in tooling, rules and Renovate ([#320](https://github.com/galanov-and-co/gco-devkit/issues/320)) ([c0ceee4](https://github.com/galanov-and-co/gco-devkit/commit/c0ceee448aa01c09bf616e82833fcf89962b23cb)), closes [#191](https://github.com/galanov-and-co/gco-devkit/issues/191) [#296](https://github.com/galanov-and-co/gco-devkit/issues/296)

## [2.0.1](https://github.com/galanov-and-co/gco-devkit/compare/check-stale-overrides-v1.0.0...check-stale-overrides-v2.0.1) (2026-07-18)


### Features

* **ci:** read GitHub Packages via one organization secret ([#57](https://github.com/galanov-and-co/gco-devkit/issues/57)) ([0a30db3](https://github.com/galanov-and-co/gco-devkit/commit/0a30db3d18ab921ff2c40aff12c2ceb3c9d56f0b))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))

## 1.0.0 (2026-05-07)


### Features

* extract 8 tooling packages from template repo (Phase 2) ([574d36f](https://github.com/galanov-and-co/gco-devkit/commit/574d36fcb037702babf87e40cb9efde0a891d607))
