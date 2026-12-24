# Changelog

## [4.0.4](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v4.0.3...openapi-toolkit-v4.0.4) (2026-12-15)


### Bug Fixes

* **openapi-toolkit:** write the edge.errors.ts a Worker's contract imports ([166b447](https://github.com/galanov-and-co/gco-devkit/commit/166b447b74a6f86a19930a9caf0887b1da649413)), refs [#1715](https://github.com/galanov-and-co/gco-devkit/issues/1715)

## [4.0.3](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v4.0.2...openapi-toolkit-v4.0.3) (2026-12-15)


### Dependencies

* **create-gco-app:** this week's create-gco-app updates in one branch ([#1978](https://github.com/galanov-and-co/gco-devkit/issues/1978)) ([6e2f129](https://github.com/galanov-and-co/gco-devkit/commit/6e2f129536d0eb35c44d2c8faa1e1764490c669e))
* npm and github-actions non-major updates, Node 26.14.0, Playwright 1.65.2 ([#1985](https://github.com/galanov-and-co/gco-devkit/issues/1985)) ([da1b885](https://github.com/galanov-and-co/gco-devkit/commit/da1b8856e23cf41c885e065e1e7878c604ba7428))

## [4.0.2](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v4.0.1...openapi-toolkit-v4.0.2) (2026-12-14)


### Dependencies

* update vitest monorepo to v5 ([#1499](https://github.com/galanov-and-co/gco-devkit/issues/1499)) ([04d5838](https://github.com/galanov-and-co/gco-devkit/commit/04d583828c1176571aa4e0401ec28ff5bc2056f0)), closes [#1395](https://github.com/galanov-and-co/gco-devkit/issues/1395)

## [4.0.1](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v4.0.0...openapi-toolkit-v4.0.1) (2026-12-10)


### Dependencies

* **create-gco-app:** Update openapi-toolkit pins ([#1484](https://github.com/galanov-and-co/gco-devkit/issues/1484)) ([0e073a6](https://github.com/galanov-and-co/gco-devkit/commit/0e073a6a7db0546718053a59e9cf3326d4d723d3))

## [4.0.0](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v3.0.0...openapi-toolkit-v4.0.0) (2026-11-24)


### ⚠ BREAKING CHANGES

* **openapi-toolkit:** createClient requires { httpErrors: "return" | "reject" }, so regenerate clients with openapi:codegen when bumping; a stale client.ts fails to compile. Coming from 2.x, also declare orval ^8.46.0 in every importer of the toolkit. Fetch-mode clients no longer reject on a non-2xx: branch on result.status, read result.data?.code, and keep catch for network failures only. React-query-mode clients and their hooks still reject, now with ApiError: isError, retry and onError work as before, and code parsing the message keeps working. Strict generation now needs edge.types.ts beside the contract when an operation names a non-422 error, and each such response must declare application/json or the operation must use manual mode. For such an operation the default arm no longer accepts a declared status or a plain number.

### Bug Fixes

* **openapi-toolkit:** honour declared error responses ([#1520](https://github.com/galanov-and-co/gco-devkit/issues/1520)) ([5797d5d](https://github.com/galanov-and-co/gco-devkit/commit/5797d5d7607d9c24612f39454cfd6a9763760bf2))

## [3.0.0](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v2.2.1...openapi-toolkit-v3.0.0) (2026-11-22)


### ⚠ BREAKING CHANGES

* **openapi-toolkit:** orval is now a peer dependency. Every importer of @galanov-and-co/openapi-toolkit declares orval itself; create-gco-app's templates declare orval: catalog: beside the toolkit.

### Features

* **openapi-toolkit:** take orval as a peer ([#1402](https://github.com/galanov-and-co/gco-devkit/issues/1402)) ([241bf04](https://github.com/galanov-and-co/gco-devkit/commit/241bf04a6ed8c8252bd517bd9993d0ad6a8283fa))

## [2.2.1](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v2.2.0...openapi-toolkit-v2.2.1) (2026-11-13)


### Bug Fixes

* **deps:** clear the OSV scan findings on main ([#1172](https://github.com/galanov-and-co/gco-devkit/issues/1172)) ([309c429](https://github.com/galanov-and-co/gco-devkit/commit/309c42997b2cff04e20e02b65035cf9fcb627793))

## [2.2.0](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v2.1.3...openapi-toolkit-v2.2.0) (2026-11-09)


### Features

* **openapi-toolkit:** configure clients from an origin; root codegen covers later services ([#1142](https://github.com/galanov-and-co/gco-devkit/issues/1142)) ([3adeb4c](https://github.com/galanov-and-co/gco-devkit/commit/3adeb4c3a6aca78b9e5a84141ce8e997766cb7ef))

## [2.1.3](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v2.1.2...openapi-toolkit-v2.1.3) (2026-10-19)


### Bug Fixes

* restore the tree after the codegen and build drift checks ([#1048](https://github.com/galanov-and-co/gco-devkit/issues/1048)) ([130dde9](https://github.com/galanov-and-co/gco-devkit/commit/130dde9f6b94af548bceda792756c34e8985f832))

## [2.1.2](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v2.1.1...openapi-toolkit-v2.1.2) (2026-10-01)


### Bug Fixes

* **create-gco-app:** route template Intl through i18n, logical CSS ([#668](https://github.com/galanov-and-co/gco-devkit/issues/668)) ([27d50ac](https://github.com/galanov-and-co/gco-devkit/commit/27d50ac8e9871bfa14a9f63cd5951d597220fec3))
* **openapi-toolkit:** correct Worker scaffold contracts ([f0e9d9a](https://github.com/galanov-and-co/gco-devkit/commit/f0e9d9a535732fc329a178a23578913b24a83743)), closes [#291](https://github.com/galanov-and-co/gco-devkit/issues/291) [#499](https://github.com/galanov-and-co/gco-devkit/issues/499)

## [2.1.1](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v2.1.0...openapi-toolkit-v2.1.1) (2026-09-26)


### Bug Fixes

* raise orval, js-yaml and @redocly/cli floors past advisories ([#596](https://github.com/galanov-and-co/gco-devkit/issues/596)) ([1710faa](https://github.com/galanov-and-co/gco-devkit/commit/1710faae012fcb9e7c43faa1342ac6a8c9f57191))

## [2.1.0](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v2.0.3...openapi-toolkit-v2.1.0) (2026-08-23)


### Features

* **ci:** make CI parallel-safe and classify every job's runner ([#142](https://github.com/galanov-and-co/gco-devkit/issues/142)) ([9aee5b4](https://github.com/galanov-and-co/gco-devkit/commit/9aee5b45466e851465204215be69005eb9d27952))


### Bug Fixes

* **create-gco-app:** make a freshly scaffolded project installable again ([#135](https://github.com/galanov-and-co/gco-devkit/issues/135)) ([213083e](https://github.com/galanov-and-co/gco-devkit/commit/213083e65fa78a9a6f2124e8670fd3d1e6de358a))
* **scaffolder:** complete i18n final review ([#156](https://github.com/galanov-and-co/gco-devkit/issues/156)) ([574949a](https://github.com/galanov-and-co/gco-devkit/commit/574949a9a076f22c72127dd8f445348715843fc0))

## [2.0.3](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v2.0.2...openapi-toolkit-v2.0.3) (2026-07-19)


### Bug Fixes

* **openapi-toolkit:** migrate to js-yaml v5 ([#89](https://github.com/galanov-and-co/gco-devkit/issues/89)) ([d7ff052](https://github.com/galanov-and-co/gco-devkit/commit/d7ff052552f1cffb246f6fc6d5b0907fef27651b))

## [2.0.2](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v2.0.1...openapi-toolkit-v2.0.2) (2026-07-18)


### Bug Fixes

* **openapi-toolkit:** no-op build/--check on a zero-spec config ([#101](https://github.com/galanov-and-co/gco-devkit/issues/101)) ([6740bfc](https://github.com/galanov-and-co/gco-devkit/commit/6740bfc12dae7bf8adadda5161d4bc09eff03341))

## [2.0.1](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v1.1.0...openapi-toolkit-v2.0.1) (2026-07-15)


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))
* **openapi-toolkit:** declare runtime deps so the published package stands alone ([#100](https://github.com/galanov-and-co/gco-devkit/issues/100)) ([ce2a529](https://github.com/galanov-and-co/gco-devkit/commit/ce2a5296ecd25d63837ae941f4b548bd5d1b7c39))

## [1.1.0](https://github.com/galanov-and-co/gco-devkit/compare/openapi-toolkit-v1.0.0...openapi-toolkit-v1.1.0) (2026-07-14)


### Features

* **ci:** read GitHub Packages via one organization secret ([#57](https://github.com/galanov-and-co/gco-devkit/issues/57)) ([0a30db3](https://github.com/galanov-and-co/gco-devkit/commit/0a30db3d18ab921ff2c40aff12c2ceb3c9d56f0b))
* **create-gco-app:** add mobile (Expo/React Native) component type ([fd596e1](https://github.com/galanov-and-co/gco-devkit/commit/fd596e1de398f8be76c9f1e4f0c7bbdafc95f639))
* **create-gco-app:** full parity audit + Part 2 acceptance suite ([2f78f88](https://github.com/galanov-and-co/gco-devkit/commit/2f78f8899053058d84eb46a19b07ff302c2e5301))
* **create-gco-app:** mobile OpenAPI react-query client + Renovate freeze + Semgrep ([2dcaae1](https://github.com/galanov-and-co/gco-devkit/commit/2dcaae19a043f49f8a1426390ed718bb3854d405))


### Bug Fixes

* **mobile:** resolve 3 regressions caught by the full docker acceptance run ([1b26cd7](https://github.com/galanov-and-co/gco-devkit/commit/1b26cd7f07300506ac26cdbbbe219a40c7bd184a))
* **openapi-toolkit:** emit streamlined module on manual-only surface ([fcb77d4](https://github.com/galanov-and-co/gco-devkit/commit/fcb77d4e5f5d0a21b2c578d07f1a43a9a0ae78fe))
* **openapi-toolkit:** emit trivial module when worker strict-gen has no operations ([3e03457](https://github.com/galanov-and-co/gco-devkit/commit/3e0345760f2ce400596089bb44ef8c4e89948aeb))
* **openapi-toolkit:** restore dist after --check regardless of outcome ([210a02d](https://github.com/galanov-and-co/gco-devkit/commit/210a02d4fe0a30d81ce30756674e0934e9d32e6a))

## 1.0.0 (2026-05-07)


### Features

* extract 8 tooling packages from template repo (Phase 2) ([574d36f](https://github.com/galanov-and-co/gco-devkit/commit/574d36fcb037702babf87e40cb9efde0a891d607))


### Bug Fixes

* correct pnpm run --if-present flag position and add openapi-toolkit files field ([4db0a65](https://github.com/galanov-and-co/gco-devkit/commit/4db0a65bf152a94f9286de1a417b3d0bdb272740))
