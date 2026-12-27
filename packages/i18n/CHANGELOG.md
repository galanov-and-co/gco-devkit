# Changelog

## [4.4.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v4.4.0...i18n-v4.4.1) (2026-12-27)


### Bug Fixes

* **i18n:** mark the language offer busy while it loads ([#2229](https://github.com/galanov-and-co/gco-devkit/issues/2229)) ([7d8b007](https://github.com/galanov-and-co/gco-devkit/commit/7d8b0073bbae972f2996a494a5a34e59f715e2e5))

## [4.4.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v4.3.0...i18n-v4.4.0) (2026-12-27)


### Features

* **i18n:** add an entry that shows plain text as a pseudo-locale ([#2199](https://github.com/galanov-and-co/gco-devkit/issues/2199)) ([9b37718](https://github.com/galanov-and-co/gco-devkit/commit/9b3771895971345e057d32a4bcabb81e47ce734f))

## [4.3.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v4.2.1...i18n-v4.3.0) (2026-12-19)


### Features

* **deploy:** deploy a Vite-built website's Build Output with cf ([#2083](https://github.com/galanov-and-co/gco-devkit/issues/2083)) ([2203448](https://github.com/galanov-and-co/gco-devkit/commit/2203448b14c6046eb1eede1f1b9345dd9aa01276))

## [4.2.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v4.2.0...i18n-v4.2.1) (2026-12-15)


### Bug Fixes

* **i18n:** the language picker returns focus to its trigger however it closes ([b79e359](https://github.com/galanov-and-co/gco-devkit/commit/b79e359c62911b789eb090584835937c29492089)), refs [#1894](https://github.com/galanov-and-co/gco-devkit/issues/1894)
* **i18n:** the picker leaves focus and a selection alone when the person went elsewhere ([2cb31d7](https://github.com/galanov-and-co/gco-devkit/commit/2cb31d762ff62d75553cc44fe3db435e6e21ab28)), refs [#1894](https://github.com/galanov-and-co/gco-devkit/issues/1894)
* **i18n:** the picker returns focus after a press on a control that takes none ([c5d6c43](https://github.com/galanov-and-co/gco-devkit/commit/c5d6c439a87d3ecbcdcd75a72b4bf222ffe6dc9f)), refs [#1894](https://github.com/galanov-and-co/gco-devkit/issues/1894)

## [4.2.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v4.1.2...i18n-v4.2.0) (2026-12-15)


### Features

* **i18n:** admit @formatjs/intl-getcanonicallocales 4 and move FormatJS minors ([#2010](https://github.com/galanov-and-co/gco-devkit/issues/2010)) ([91734f8](https://github.com/galanov-and-co/gco-devkit/commit/91734f8ad477e493c7f6ce3663382eea35347005))

## [4.1.2](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v4.1.1...i18n-v4.1.2) (2026-12-14)


### Dependencies

* npm and github-actions non-major updates, Node 26.14.0, Playwright 1.65.2 ([#1985](https://github.com/galanov-and-co/gco-devkit/issues/1985)) ([da1b885](https://github.com/galanov-and-co/gco-devkit/commit/da1b8856e23cf41c885e065e1e7878c604ba7428))

## [4.1.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v4.1.0...i18n-v4.1.1) (2026-12-14)


### Dependencies

* update vitest monorepo to v5 ([#1499](https://github.com/galanov-and-co/gco-devkit/issues/1499)) ([04d5838](https://github.com/galanov-and-co/gco-devkit/commit/04d583828c1176571aa4e0401ec28ff5bc2056f0)), refs [#1395](https://github.com/galanov-and-co/gco-devkit/issues/1395)

## [4.1.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v4.0.2...i18n-v4.1.0) (2026-12-13)


### Features

* **i18n:** ship the server offer from ./routing and align calendars ([#1896](https://github.com/galanov-and-co/gco-devkit/issues/1896)) ([1647d4f](https://github.com/galanov-and-co/gco-devkit/commit/1647d4fb273af55bf0c656588b5dffced2e4d185))

## [4.0.2](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v4.0.1...i18n-v4.0.2) (2026-12-11)


### Bug Fixes

* **i18n:** mobile apps print Thai, Persian and Pashto dates in their own calendar ([#1868](https://github.com/galanov-and-co/gco-devkit/issues/1868)) ([5611c3d](https://github.com/galanov-and-co/gco-devkit/commit/5611c3d469009da186b6ea70d8a562bec15dc958))

## [4.0.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v4.0.0...i18n-v4.0.1) (2026-12-05)


### Dependencies

* **create-gco-app:** Update formatjs ([#1672](https://github.com/galanov-and-co/gco-devkit/issues/1672)) ([e80cd29](https://github.com/galanov-and-co/gco-devkit/commit/e80cd29f1acad3ed70fc980ca606522d759bd08a))

## [4.0.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.9.0...i18n-v4.0.0) (2026-12-01)


### ⚠ BREAKING CHANGES

* **i18n:** @galanov-and-co/i18n's FormatJS peer ranges move to the new majors: @formatjs/intl-datetimeformat ^8.2.0, @formatjs/intl-numberformat ^10.1.0, @formatjs/intl-relativetimeformat ^13.0.3, @formatjs/intl-listformat ^9.1.0 and @formatjs/intl-pluralrules ^7.1.0. Twelve languages now format as their format_locale. The @galanov-and-co/i18n/workers/lean export is removed, with FormatClassesMissingError, the build entry's LEAN_WORKERS_ENTRY and syncedCatalogForEntry, and the bundle-input reasons formatjs-class and lean-entry; the build entry's FULL_WORKERS_ENTRY is WORKERS_ENTRY. Import catalogFor from @galanov-and-co/i18n/workers, or run gco-i18n sync, which writes it so.

### Features

* **i18n:** move FormatJS to the CLDR 49 majors ([#1623](https://github.com/galanov-and-co/gco-devkit/issues/1623)) ([2157ad2](https://github.com/galanov-and-co/gco-devkit/commit/2157ad2d4b31f433277851d3b7758ddc6b200ea8))

## [3.9.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.8.0...i18n-v3.9.0) (2026-11-27)


### Features

* workers opt in to i18n ([#1620](https://github.com/galanov-and-co/gco-devkit/issues/1620)) ([065d850](https://github.com/galanov-and-co/gco-devkit/commit/065d8504bfb610638581e22a724fa96cf40ea959))


### Bug Fixes

* **create-gco-app:** SSR template gaps: page checks read the built Worker, sitemap, build-tool gate ([#1608](https://github.com/galanov-and-co/gco-devkit/issues/1608)) ([1274120](https://github.com/galanov-and-co/gco-devkit/commit/127412024923868e6eba1c0df5cd162ccb48df32))

## [3.8.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.7.1...i18n-v3.8.0) (2026-11-25)


### Features

* **i18n-cli:** let a reviewed model value equal the English under identicalAllowed ([#1582](https://github.com/galanov-and-co/gco-devkit/issues/1582)) ([fdf51f6](https://github.com/galanov-and-co/gco-devkit/commit/fdf51f6e4bfd1d406f0dc70218706f5f44e16aa9))

## [3.7.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.7.0...i18n-v3.7.1) (2026-11-25)


### Bug Fixes

* **i18n:** accept Adamawa Fulfulde as Fula (ff) in language-ID ([#1557](https://github.com/galanov-and-co/gco-devkit/issues/1557)) ([92d70bc](https://github.com/galanov-and-co/gco-devkit/commit/92d70bce36fce1eee980f039a8c5a5c4adf7ebbc))

## [3.7.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.6.1...i18n-v3.7.0) (2026-11-22)


### Features

* **i18n:** the chosen language heads the language picker ([#1453](https://github.com/galanov-and-co/gco-devkit/issues/1453)) ([657d77c](https://github.com/galanov-and-co/gco-devkit/commit/657d77c6159e02301f62f61631b509125c586226))

## [3.6.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.6.0...i18n-v3.6.1) (2026-11-20)


### Bug Fixes

* **i18n:** the language picker clears its search when it closes ([#1405](https://github.com/galanov-and-co/gco-devkit/issues/1405)) ([69d1712](https://github.com/galanov-and-co/gco-devkit/commit/69d171241aeef1427a9a8b1c4e93ceb7a1d40530))

## [3.6.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.5.0...i18n-v3.6.0) (2026-11-20)


### Features

* **i18n:** language picker module ([#1390](https://github.com/galanov-and-co/gco-devkit/issues/1390)) ([1260046](https://github.com/galanov-and-co/gco-devkit/commit/12600461125c82a65c5c34b7b9b0247318ac79e5))

## [3.5.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.4.3...i18n-v3.5.0) (2026-11-19)


### Features

* **i18n:** picker names, rows and match table ([#1373](https://github.com/galanov-and-co/gco-devkit/issues/1373)) ([4709761](https://github.com/galanov-and-co/gco-devkit/commit/4709761df207c4ea195de4240029a705531cd95e))

## [3.4.3](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.4.2...i18n-v3.4.3) (2026-11-16)


### Bug Fixes

* **create-gco-app:** watch every first-party runtime dependency in the mobile Metro config ([#1276](https://github.com/galanov-and-co/gco-devkit/issues/1276)) ([e61d520](https://github.com/galanov-and-co/gco-devkit/commit/e61d5202b863125b1286c10248a209f1b1aabf89))

## [3.4.2](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.4.1...i18n-v3.4.2) (2026-10-18)


### Bug Fixes

* **i18n:** document per-language Intl data loading on React Native ([#1025](https://github.com/galanov-and-co/gco-devkit/issues/1025)) ([f9aad4b](https://github.com/galanov-and-co/gco-devkit/commit/f9aad4bf6c2b227fb90ee8bf6fdd3244991e75c6))

## [3.4.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.4.0...i18n-v3.4.1) (2026-10-18)


### Bug Fixes

* **i18n:** final review fixes: FormatJS 7.8.1, pseudo-locale by region, stale docs ([#1016](https://github.com/galanov-and-co/gco-devkit/issues/1016)) ([98918f0](https://github.com/galanov-and-co/gco-devkit/commit/98918f02c9360ac4ef0c794c40f13ef259c54e1d))
* **i18n:** read an alias value's subtags by their shape ([#1023](https://github.com/galanov-and-co/gco-devkit/issues/1023)) ([bbb9c40](https://github.com/galanov-and-co/gco-devkit/commit/bbb9c40bdb959812285488a2a0df0011d1b0984e))
* state the rule, not a plan id, in shipped messages ([#1011](https://github.com/galanov-and-co/gco-devkit/issues/1011)) ([6efdc04](https://github.com/galanov-and-co/gco-devkit/commit/6efdc04725ecaec92df93a5d5d46579582e1b41b))

## [3.4.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.3.0...i18n-v3.4.0) (2026-10-16)


### Features

* font coverage and a 1.5 line-height floor for scaffolded mobile apps ([#946](https://github.com/galanov-and-co/gco-devkit/issues/946)) ([a0446f8](https://github.com/galanov-and-co/gco-devkit/commit/a0446f82188cd5e886d6a4eee5bf51442a85bf81))

## [3.3.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.2.0...i18n-v3.3.0) (2026-10-12)


### Features

* **i18n:** write FormatJS data from a given install ([#904](https://github.com/galanov-and-co/gco-devkit/issues/904)) ([6c109f9](https://github.com/galanov-and-co/gco-devkit/commit/6c109f977d931b7b54d8aef719f29b9664819929))

## [3.2.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.1.0...i18n-v3.2.0) (2026-10-10)


### Features

* **i18n:** bound Worker memory with two language buckets ([#854](https://github.com/galanov-and-co/gco-devkit/issues/854)) ([c861989](https://github.com/galanov-and-co/gco-devkit/commit/c86198901c1d2e17c2dc654fc0ba094b7e8910df))

## [3.1.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v3.0.0...i18n-v3.1.0) (2026-10-08)


### Features

* **i18n:** a Worker bundles the FormatJS classes only when its languages need them ([#818](https://github.com/galanov-and-co/gco-devkit/issues/818)) ([ad5688b](https://github.com/galanov-and-co/gco-devkit/commit/ad5688bb5935181a4a58c5c569e605ea138ae8f1))

## [3.0.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v2.9.1...i18n-v3.0.0) (2026-10-06)


### ⚠ BREAKING CHANGES

* **i18n:** the 25 excluded codes are no longer registry languages; a spec naming one is refused.

### Features

* **i18n:** exclude the 25 languages that failed qualification ([#774](https://github.com/galanov-and-co/gco-devkit/issues/774)) ([5c0e38d](https://github.com/galanov-and-co/gco-devkit/commit/5c0e38de9e17f43022021503200bd9ab46f29320))


### Bug Fixes

* **i18n:** format a language loaded alone on React Native and probe Hermes in a scaffolded app ([#795](https://github.com/galanov-and-co/gco-devkit/issues/795)) ([9849bbb](https://github.com/galanov-and-co/gco-devkit/commit/9849bbb98b679d71bae887b529cb7dd5bf7067f9))
* **i18n:** judge a capability by the engine's claim and a second default locale ([#789](https://github.com/galanov-and-co/gco-devkit/issues/789)) ([b8d7ad2](https://github.com/galanov-and-co/gco-devkit/commit/b8d7ad26a77d1befef210b475a9f5a782628b5e4))

## [2.9.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v2.9.0...i18n-v2.9.1) (2026-10-05)


### Bug Fixes

* **i18n:** resolve React Native plural rules by lookup and repair fraction operands ([#778](https://github.com/galanov-and-co/gco-devkit/issues/778)) ([23b2904](https://github.com/galanov-and-co/gco-devkit/commit/23b2904f7b05686a0f46e94695dcb722b36f2fa9))

## [2.9.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v2.8.0...i18n-v2.9.0) (2026-10-03)


### Features

* **i18n:** add the ./routing export, the frontend locale router ([#716](https://github.com/galanov-and-co/gco-devkit/issues/716)) ([c6b2ab6](https://github.com/galanov-and-co/gco-devkit/commit/c6b2ab64ae0d2c76c3595cb6185a98441b90c740))

## [2.8.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v2.7.0...i18n-v2.8.0) (2026-10-03)


### Features

* **i18n:** sync one component with --component; ignore pseudo-locale assets under any base ([#710](https://github.com/galanov-and-co/gco-devkit/issues/710)) ([3a21d43](https://github.com/galanov-and-co/gco-devkit/commit/3a21d43f05acb95e08c9f969b930ec6acd9edf01))

## [2.7.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v2.6.0...i18n-v2.7.0) (2026-10-02)


### Features

* **i18n:** load a pseudo-locale's format data by its own tag, and kmr's mobile data as ku's ([#697](https://github.com/galanov-and-co/gco-devkit/issues/697)) ([bd5c79d](https://github.com/galanov-and-co/gco-devkit/commit/bd5c79d511a0800d869290bff27f60a8f74d5657))

## [2.6.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v2.5.0...i18n-v2.6.0) (2026-10-01)


### Features

* **i18n:** build gates, git check classes and CI pseudo-locale scan ([#666](https://github.com/galanov-and-co/gco-devkit/issues/666)) ([63ecc8c](https://github.com/galanov-and-co/gco-devkit/commit/63ecc8cb81495ef90b4e18af788e9ec732bf6546))

## [2.5.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v2.4.1...i18n-v2.5.0) (2026-10-01)


### Features

* **i18n-tool:** gco-i18n translate, pseudo and transliterated locales ([#655](https://github.com/galanov-and-co/gco-devkit/issues/655)) ([5af4747](https://github.com/galanov-and-co/gco-devkit/commit/5af4747fec255a891cccfa9e0e81e038de62cd12))

## [2.4.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v2.4.0...i18n-v2.4.1) (2026-09-30)


### Bug Fixes

* **i18n:** accept FormatJS datetimeformat 7.5 as a peer again ([#648](https://github.com/galanov-and-co/gco-devkit/issues/648)) ([5a54e14](https://github.com/galanov-and-co/gco-devkit/commit/5a54e149eebaf5ac133852eb6df0702741dffad8))

## [2.4.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v2.3.0...i18n-v2.4.0) (2026-09-29)


### Features

* **i18n:** load the CLDR data each runtime lacks through FormatJS ([#644](https://github.com/galanov-and-co/gco-devkit/issues/644)) ([38d3137](https://github.com/galanov-and-co/gco-devkit/commit/38d3137babeb046753e8ce1c03cd172a43267988))

## [2.3.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v2.2.0...i18n-v2.3.0) (2026-09-29)


### Features

* **i18n:** add the message runtime, catalogFor and the compiler ([#639](https://github.com/galanov-and-co/gco-devkit/issues/639)) ([fd10756](https://github.com/galanov-and-co/gco-devkit/commit/fd10756c479def56b72e9effd30c84733cdea4a2))

## [2.2.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v2.1.0...i18n-v2.2.0) (2026-09-28)


### Features

* **i18n:** language registry, locale matcher and format resolution ([#626](https://github.com/galanov-and-co/gco-devkit/issues/626)) ([1776af5](https://github.com/galanov-and-co/gco-devkit/commit/1776af559f6c73425d129dfbfdcb9a600e1dc49a))

## [2.1.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-v2.0.1...i18n-v2.1.0) (2026-09-27)


### Features

* **i18n:** one entry point per runtime, add ./react-native ([#623](https://github.com/galanov-and-co/gco-devkit/issues/623)) ([e553040](https://github.com/galanov-and-co/gco-devkit/commit/e5530405ef4ef2a3d9ea0e69dbe018565e496ecb))

## 2.0.1 (2026-08-04)


### Features

* **packages:** add @galanov-and-co/i18n and the no-hardcoded-user-string lint ([#133](https://github.com/galanov-and-co/gco-devkit/issues/133)) ([411f656](https://github.com/galanov-and-co/gco-devkit/commit/411f6560a9295338cf4a08f462b17a1b9b00cbc6))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))
