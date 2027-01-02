# Changelog

## [7.6.1](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v7.6.0...gco-doctor-v7.6.1) (2027-01-02)


### Bug Fixes

* correct small defects in the packages, shared workflows and project template ([#2324](https://github.com/galanov-and-co/gco-devkit/issues/2324)) ([5bae57d](https://github.com/galanov-and-co/gco-devkit/commit/5bae57d9f4a42e2787f3ecede6a8fc96443dd6e1))

## [7.6.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v7.5.0...gco-doctor-v7.6.0) (2026-12-27)


### Features

* **gco-doctor:** warn about a copied description until the production deploy ([#2235](https://github.com/galanov-and-co/gco-devkit/issues/2235)) ([469b0a2](https://github.com/galanov-and-co/gco-devkit/commit/469b0a2cde87a095450e7694e10da7de4699959d))

## [7.5.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v7.4.0...gco-doctor-v7.5.0) (2026-12-24)


### Features

* **gco-doctor:** find a component whose API address cannot stand ([#2166](https://github.com/galanov-and-co/gco-devkit/issues/2166)) ([a51969a](https://github.com/galanov-and-co/gco-devkit/commit/a51969a89f105c9ddee852fde9062fba5e9bed53))

## [7.4.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v7.3.0...gco-doctor-v7.4.0) (2026-12-19)


### Features

* **create-gco-app:** build SSR websites with the Cloudflare Vite plugin 2 and deploy them with cf ([#2089](https://github.com/galanov-and-co/gco-devkit/issues/2089)) ([6e83741](https://github.com/galanov-and-co/gco-devkit/commit/6e83741c685e12883f865abeddae4715e7c30afa))

## [7.3.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v7.2.1...gco-doctor-v7.3.0) (2026-12-15)


### Features

* **gco-doctor:** report a Durable Object host without its version metadata ([1503875](https://github.com/galanov-and-co/gco-devkit/commit/15038754c3491aff9f50c06bcccf42a2eee8ae62)), refs [#1834](https://github.com/galanov-and-co/gco-devkit/issues/1834)
* retire the dated release-age lists and the checks that read them ([#2041](https://github.com/galanov-and-co/gco-devkit/issues/2041)) ([9349192](https://github.com/galanov-and-co/gco-devkit/commit/9349192a31e3587b5ee9f6f8d8443a0a3a6e619b))

## [7.2.1](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v7.2.0...gco-doctor-v7.2.1) (2026-12-14)


### Dependencies

* update vitest monorepo to v5 ([#1499](https://github.com/galanov-and-co/gco-devkit/issues/1499)) ([04d5838](https://github.com/galanov-and-co/gco-devkit/commit/04d583828c1176571aa4e0401ec28ff5bc2056f0)), refs [#1395](https://github.com/galanov-and-co/gco-devkit/issues/1395)

## [7.2.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v7.1.0...gco-doctor-v7.2.0) (2026-12-12)


### Bug Fixes

* **gco-doctor:** derive binding env names as create-gco-app does, and create D1s in enam ([ea7058d](https://github.com/galanov-and-co/gco-devkit/commit/ea7058d4d18fc1f9dc4438336aef2193a2130533))

## [7.1.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v7.0.0...gco-doctor-v7.1.0) (2026-12-08)


### Features

* **create-gco-app:** a worker that hosts Durable Object classes ([#1750](https://github.com/galanov-and-co/gco-devkit/issues/1750)) ([6d10332](https://github.com/galanov-and-co/gco-devkit/commit/6d10332e62be0c2bc5a44fc3bf92c44bf109512c))
* **create-gco-app:** bind a Durable Object or worker across scripts ([#1775](https://github.com/galanov-and-co/gco-devkit/issues/1775)) ([3516798](https://github.com/galanov-and-co/gco-devkit/commit/3516798bf9fc6cc168f3b15fdb0c93d05304500f))

## [7.0.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v6.0.0...gco-doctor-v7.0.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* `add` and `dev` refuse a worker without `src/worker.generated.ts` or one closed bindings region in `wrangler.toml`, and a workflow file create-gco-app writes that lacks its marks, naming each file; `create` runs the same check on its own output. For a worker, `add binding` takes the kind, `add binding <worker> d1 <db>`, and the two-argument form is refused with that fix. A worker test's `applyMigrations` takes the binding name (`applyMigrations('DB_MAIN')`) instead of the database. gco-doctor's `binding-parity` check now fails a project whose generated file or region binds a D1 binding name the manifest does not, or lacks one it does.

### Features

* generate each worker's bindings and check their parity ([#1595](https://github.com/galanov-and-co/gco-devkit/issues/1595)) ([a72218a](https://github.com/galanov-and-co/gco-devkit/commit/a72218a402717d4c9ed51327c45007e3eef695b5))
* workers opt in to i18n ([#1620](https://github.com/galanov-and-co/gco-devkit/issues/1620)) ([065d850](https://github.com/galanov-and-co/gco-devkit/commit/065d8504bfb610638581e22a724fa96cf40ea959))


### Bug Fixes

* **gco-doctor:** read dated maturity-gate exemptions from the project script ([#1683](https://github.com/galanov-and-co/gco-devkit/issues/1683)) ([4f6586d](https://github.com/galanov-and-co/gco-devkit/commit/4f6586dc80b093636f204afbf2cd0176371585e1))

## [6.0.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v5.0.1...gco-doctor-v6.0.0) (2026-11-25)


### ⚠ BREAKING CHANGES

* **create-gco-app:** a worker's "databases" in .gco.spec.json is replaced by "bindings": [{ "kind": "d1", "to": "<database>" }], one entry per database. create-gco-app and gco-doctor refuse a worker that still has "databases" and print its replacement. Every create-gco-app add and dev command also refuses a duplicate component or database name and a recorded path that is not a directory.

### Features

* **create-gco-app:** bind workers through typed bindings ([#1540](https://github.com/galanov-and-co/gco-devkit/issues/1540)) ([c2cc08f](https://github.com/galanov-and-co/gco-devkit/commit/c2cc08fbdc2e9e0982c532a920063b17f9f959b1))

## [5.0.1](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v5.0.0...gco-doctor-v5.0.1) (2026-11-22)


### Bug Fixes

* **gco-doctor:** name both causes of ERR_PNPM_NO_MATURE_MATCHING_VERSION ([#1470](https://github.com/galanov-and-co/gco-devkit/issues/1470)) ([231e344](https://github.com/galanov-and-co/gco-devkit/commit/231e3442421a88f6db11460b1418d91e5acd15ed))

## [5.0.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v4.2.0...gco-doctor-v5.0.0) (2026-11-20)


### ⚠ BREAKING CHANGES

* **create-gco-app:** the frontend component type and add frontend are removed. Write "type": "website" in .gco.spec.json for each frontend component; its "path" stays as it is. create --frontend is now create --website.

### Features

* **create-gco-app:** name the web component type website ([d23b7e7](https://github.com/galanov-and-co/gco-devkit/commit/d23b7e7d834bcec49a652c2f77f086358afc289a))

## [4.2.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v4.1.0...gco-doctor-v4.2.0) (2026-11-10)


### Features

* **postgres-migrate:** Go migration program under a session lock ([#1158](https://github.com/galanov-and-co/gco-devkit/issues/1158)) ([5c8e1be](https://github.com/galanov-and-co/gco-devkit/commit/5c8e1be92bf29e7a5f336cefeb29f82f5bbf26ee))

## [4.1.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v4.0.2...gco-doctor-v4.1.0) (2026-10-30)


### Features

* **gco-doctor:** check rendered Worker deployments and class prod as production ([#1120](https://github.com/galanov-and-co/gco-devkit/issues/1120)) ([22bc8fd](https://github.com/galanov-and-co/gco-devkit/commit/22bc8fd7722c9bf1c2c4a0024725e9b324eb7a49))

## [4.0.2](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v4.0.1...gco-doctor-v4.0.2) (2026-10-24)


### Bug Fixes

* **gco-doctor:** timebox Nightale maturity exceptions ([#1076](https://github.com/galanov-and-co/gco-devkit/issues/1076)) ([61c1634](https://github.com/galanov-and-co/gco-devkit/commit/61c1634d5b5041561ca289f0730d53be3edcff27))

## [4.0.1](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v4.0.0...gco-doctor-v4.0.1) (2026-10-18)


### Bug Fixes

* **gco-doctor:** fail an i18n block without maxTier as gco-i18n does ([#1014](https://github.com/galanov-and-co/gco-devkit/issues/1014)) ([aafb16c](https://github.com/galanov-and-co/gco-devkit/commit/aafb16cd117c2cc6d684ade0d1dabdb8f05d2343))

## [4.0.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v3.5.3...gco-doctor-v4.0.0) (2026-10-17)


### ⚠ BREAKING CHANGES

* **gco-doctor:** the new goose-version rule fails a project that passed before. It errors on each Go component whose go.mod requires github.com/pressly/goose/v3 at a version other than the one the Postgres database package's installed @galanov-and-co/postgres-migrate pins in its goose-version file, and on a project whose go.mod requires goose while that database package has no @galanov-and-co/postgres-migrate installed. To align, run pnpm install in the database package, then set the go.mod's goose requirement to the version in <database>/node_modules/@galanov-and-co/postgres-migrate/goose-version.

### Features

* **gco-doctor:** fail a go.mod whose goose is not postgres-migrate's ([#1002](https://github.com/galanov-and-co/gco-devkit/issues/1002)) ([86f84a6](https://github.com/galanov-and-co/gco-devkit/commit/86f84a6962f9720bfd26b24a998af2ebbc12c4fd))

## [3.5.3](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v3.5.2...gco-doctor-v3.5.3) (2026-10-17)


### Bug Fixes

* point i18n citations at the rewritten wiki rule and overview ([#852](https://github.com/galanov-and-co/gco-devkit/issues/852)) ([cc15f11](https://github.com/galanov-and-co/gco-devkit/commit/cc15f11278bdaac91247a6d0e0b79fe06372ae85))

## [3.5.2](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v3.5.1...gco-doctor-v3.5.2) (2026-10-17)


### Bug Fixes

* **i18n-cli:** print every translate command with its go-ahead flags ([#984](https://github.com/galanov-and-co/gco-devkit/issues/984)) ([6b1737c](https://github.com/galanov-and-co/gco-devkit/commit/6b1737cd5556caaf87682fce2cfff863660be242))

## [3.5.1](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v3.5.0...gco-doctor-v3.5.1) (2026-10-07)


### Bug Fixes

* **gco-doctor:** report the placeholder description in i18n/en.json ([#798](https://github.com/galanov-and-co/gco-devkit/issues/798)) ([62a39a7](https://github.com/galanov-and-co/gco-devkit/commit/62a39a76000ab57b7777ce27ea432799801dbf13))

## [3.5.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v3.4.0...gco-doctor-v3.5.0) (2026-10-04)


### Features

* scaffold deploy defaults and add the gco-doctor deploy rule ([#738](https://github.com/galanov-and-co/gco-devkit/issues/738)) ([570a7f9](https://github.com/galanov-and-co/gco-devkit/commit/570a7f960e9e901ef610a4455a4c9f628bc786bf))

## [3.4.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v3.3.1...gco-doctor-v3.4.0) (2026-10-04)


### Features

* **i18n-cli:** rename i18n-tool to i18n-cli ([#734](https://github.com/galanov-and-co/gco-devkit/issues/734)) ([05c7399](https://github.com/galanov-and-co/gco-devkit/commit/05c73997f6ac450d4f805af291b8f5194a1dbb57))

## [3.3.1](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v3.3.0...gco-doctor-v3.3.1) (2026-10-02)


### Bug Fixes

* **i18n-tool:** accept a declared FormatJS package before the first install ([#705](https://github.com/galanov-and-co/gco-devkit/issues/705)) ([c10c116](https://github.com/galanov-and-co/gco-devkit/commit/c10c1167101716f8d1a673a908c0c959ef28ed5f))
* **i18n-tool:** judge a translate-owned catalog per key; refuse "manual" in pseudo-locales ([#700](https://github.com/galanov-and-co/gco-devkit/issues/700)) ([3a80760](https://github.com/galanov-and-co/gco-devkit/commit/3a80760432305fac57694a2e4adf212b589ea475))

## [3.3.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v3.2.0...gco-doctor-v3.3.0) (2026-10-02)


### Features

* **gco-doctor:** report unwired pseudo-locale sweep and scan callers ([#702](https://github.com/galanov-and-co/gco-devkit/issues/702)) ([70884ad](https://github.com/galanov-and-co/gco-devkit/commit/70884ad41a3e3b39149963bc523e324e0f038aeb))
* **i18n:** load a pseudo-locale's format data by its own tag, and kmr's mobile data as ku's ([#697](https://github.com/galanov-and-co/gco-devkit/issues/697)) ([bd5c79d](https://github.com/galanov-and-co/gco-devkit/commit/bd5c79d511a0800d869290bff27f60a8f74d5657))

## [3.2.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v3.1.0...gco-doctor-v3.2.0) (2026-10-02)


### Features

* **gco-doctor:** ask maxTier-shape Worker builds for the bundle-input gate ([#682](https://github.com/galanov-and-co/gco-devkit/issues/682)) ([9ecd5c6](https://github.com/galanov-and-co/gco-devkit/commit/9ecd5c68b23ec13aac770aed06c3eff2d6350733))

## [3.1.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v3.0.0...gco-doctor-v3.1.0) (2026-09-30)


### Features

* **i18n-tool:** add gco-i18n sync, check and lock import ([#649](https://github.com/galanov-and-co/gco-devkit/issues/649)) ([a7574ed](https://github.com/galanov-and-co/gco-devkit/commit/a7574edb1c21ea114b2afe93119d540a25f303eb))
* **issues:** consolidate the label set to seven and drop expo-sdk ([#429](https://github.com/galanov-and-co/gco-devkit/issues/429)) ([853de03](https://github.com/galanov-and-co/gco-devkit/commit/853de03d954a41afae606c258cae87b0cb620c23))

## [3.0.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v2.1.0...gco-doctor-v3.0.0) (2026-08-23)


### ⚠ BREAKING CHANGES

* **devkit:** gco-doctor takes a major. `supply-chain-gate` enforces the maturity gate as a CI rule, and `expo-notifier` (registered after 2.1.0) errors on a workspace declaring an expo-bearing named catalog with no scheduled caller. Both fail input that previously passed.

### Features

* **ci:** add the Expo adoptable-SDK notifier ([#303](https://github.com/galanov-and-co/gco-devkit/issues/303)) ([2d86ad7](https://github.com/galanov-and-co/gco-devkit/commit/2d86ad700bace068362b651fa8af2699f7b623aa)), closes [#207](https://github.com/galanov-and-co/gco-devkit/issues/207)
* **devkit:** gate the Expo family in tooling, rules and Renovate ([#320](https://github.com/galanov-and-co/gco-devkit/issues/320)) ([c0ceee4](https://github.com/galanov-and-co/gco-devkit/commit/c0ceee448aa01c09bf616e82833fcf89962b23cb)), closes [#191](https://github.com/galanov-and-co/gco-devkit/issues/191) [#296](https://github.com/galanov-and-co/gco-devkit/issues/296)
* **scaffold:** gate the Expo family like everything else ([#312](https://github.com/galanov-and-co/gco-devkit/issues/312)) ([771353a](https://github.com/galanov-and-co/gco-devkit/commit/771353a343eebb1950d82d276e1b1072f1f91344)), closes [#297](https://github.com/galanov-and-co/gco-devkit/issues/297) [#296](https://github.com/galanov-and-co/gco-devkit/issues/296)

## [2.1.0](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v2.0.1...gco-doctor-v2.1.0) (2026-08-09)


### Features

* **i18n:** scaffold the en-XA pseudo-locale with enforcement gates ([#162](https://github.com/galanov-and-co/gco-devkit/issues/162)) ([dd63166](https://github.com/galanov-and-co/gco-devkit/commit/dd63166593d0caa174efae8f86dd15c542915b8d))
* **scaffold:** declare project locales in the manifest ([#130](https://github.com/galanov-and-co/gco-devkit/issues/130)) ([c065418](https://github.com/galanov-and-co/gco-devkit/commit/c065418ef9afa1c783faa321747287b7444a0360))
* **scaffolder:** add frontend i18n runtime by default ([#150](https://github.com/galanov-and-co/gco-devkit/issues/150)) ([afaf43f](https://github.com/galanov-and-co/gco-devkit/commit/afaf43f244c1b19e101e2370adafbacf2411f44c))

## [2.0.1](https://github.com/galanov-and-co/gco-devkit/compare/gco-doctor-v1.0.0...gco-doctor-v2.0.1) (2026-07-18)


### ⚠ BREAKING CHANGES

* **devkit:** \`create-gco-app check\` is removed. Use \`gco-doctor\` instead.

### Features

* **ci:** read GitHub Packages via one organization secret ([#57](https://github.com/galanov-and-co/gco-devkit/issues/57)) ([0a30db3](https://github.com/galanov-and-co/gco-devkit/commit/0a30db3d18ab921ff2c40aff12c2ceb3c9d56f0b))
* **create-gco-app:** add mobile (Expo/React Native) component type ([fd596e1](https://github.com/galanov-and-co/gco-devkit/commit/fd596e1de398f8be76c9f1e4f0c7bbdafc95f639))
* **devkit:** consolidate compliance checks into gco-doctor; extract DB migrate packages ([49f0d42](https://github.com/galanov-and-co/gco-devkit/commit/49f0d428ed6244a8c9a00e6718e527f07b362970))
* **gco-docs,gco-doctor:** mobile docs corpus + doctor checks ([128b232](https://github.com/galanov-and-co/gco-devkit/commit/128b2328bdff9806cf5f440214afe3fd99334af8))
* **gco-doctor:** consolidate gco-docs-check and surface warnings ([2fb6695](https://github.com/galanov-and-co/gco-devkit/commit/2fb669524460ac1daf6131f4106de334222109b4))
* migrate corpus + MCP to gco-wiki; wiki-native scaffolder; slim devkit ([#53](https://github.com/galanov-and-co/gco-devkit/issues/53)) ([064cc03](https://github.com/galanov-and-co/gco-devkit/commit/064cc03a8cd024340731372283e3711a0654a22c))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))
