# Changelog

## [8.3.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v8.3.0...i18n-cli-v8.3.1) (2027-01-02)


### Bug Fixes

* correct small defects in the packages, shared workflows and project template ([#2324](https://github.com/galanov-and-co/gco-devkit/issues/2324)) ([5bae57d](https://github.com/galanov-and-co/gco-devkit/commit/5bae57d9f4a42e2787f3ecede6a8fc96443dd6e1))

## [8.3.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v8.2.0...i18n-cli-v8.3.0) (2027-01-01)


### Features

* label new issues from-human or from-agent ([#2309](https://github.com/galanov-and-co/gco-devkit/issues/2309)) ([f3ad12f](https://github.com/galanov-and-co/gco-devkit/commit/f3ad12f7fd5baf788516928a18df8ce80bce73a7))

## [8.2.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v8.1.0...i18n-cli-v8.2.0) (2026-12-27)


### Features

* **i18n-cli:** copy and transform texts without a model ([#2244](https://github.com/galanov-and-co/gco-devkit/issues/2244)) ([d49e8f2](https://github.com/galanov-and-co/gco-devkit/commit/d49e8f2b35c3dc3457092edd4df0032858eeb048))

## [8.1.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v8.0.3...i18n-cli-v8.1.0) (2026-12-19)


### Features

* **deploy:** deploy a Vite-built website's Build Output with cf ([#2083](https://github.com/galanov-and-co/gco-devkit/issues/2083)) ([2203448](https://github.com/galanov-and-co/gco-devkit/commit/2203448b14c6046eb1eede1f1b9345dd9aa01276))

## [8.0.3](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v8.0.2...i18n-cli-v8.0.3) (2026-12-15)


### Bug Fixes

* **i18n-cli:** sync drops the lock entries of messages deleted from the catalog ([68e3ae2](https://github.com/galanov-and-co/gco-devkit/commit/68e3ae27d5698098fb02cf8b079dc53a50b5e3ba)), refs [#1931](https://github.com/galanov-and-co/gco-devkit/issues/1931)
* **i18n-cli:** sync keeps a lock entry another process rewrote while it ran ([46349b0](https://github.com/galanov-and-co/gco-devkit/commit/46349b009abda227ce9950bf7d3ba8debae5c713)), refs [#1931](https://github.com/galanov-and-co/gco-devkit/issues/1931)
* **i18n:** the picker returns focus after a press on a control that takes none ([c5d6c43](https://github.com/galanov-and-co/gco-devkit/commit/c5d6c439a87d3ecbcdcd75a72b4bf222ffe6dc9f)), refs [#1894](https://github.com/galanov-and-co/gco-devkit/issues/1894)

## [8.0.2](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v8.0.1...i18n-cli-v8.0.2) (2026-12-15)


### Dependencies

* npm and github-actions non-major updates, Node 26.14.0, Playwright 1.65.2 ([#1985](https://github.com/galanov-and-co/gco-devkit/issues/1985)) ([da1b885](https://github.com/galanov-and-co/gco-devkit/commit/da1b8856e23cf41c885e065e1e7878c604ba7428))

## [8.0.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v8.0.0...i18n-cli-v8.0.1) (2026-12-14)


### Dependencies

* update vitest monorepo to v5 ([#1499](https://github.com/galanov-and-co/gco-devkit/issues/1499)) ([04d5838](https://github.com/galanov-and-co/gco-devkit/commit/04d583828c1176571aa4e0401ec28ff5bc2056f0)), closes [#1395](https://github.com/galanov-and-co/gco-devkit/issues/1395)

## [8.0.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v7.2.0...i18n-cli-v8.0.0) (2026-12-03)


### ⚠ BREAKING CHANGES

* **i18n:** @galanov-and-co/i18n's FormatJS peer ranges move to the new majors: @formatjs/intl-datetimeformat ^8.2.0, @formatjs/intl-numberformat ^10.1.0, @formatjs/intl-relativetimeformat ^13.0.3, @formatjs/intl-listformat ^9.1.0 and @formatjs/intl-pluralrules ^7.1.0. Twelve languages now format as their format_locale. The @galanov-and-co/i18n/workers/lean export is removed, with FormatClassesMissingError, the build entry's LEAN_WORKERS_ENTRY and syncedCatalogForEntry, and the bundle-input reasons formatjs-class and lean-entry; the build entry's FULL_WORKERS_ENTRY is WORKERS_ENTRY. Import catalogFor from @galanov-and-co/i18n/workers, or run gco-i18n sync, which writes it so.

### Features

* **i18n:** move FormatJS to the CLDR 49 majors ([#1623](https://github.com/galanov-and-co/gco-devkit/issues/1623)) ([2157ad2](https://github.com/galanov-and-co/gco-devkit/commit/2157ad2d4b31f433277851d3b7758ddc6b200ea8))
* workers opt in to i18n ([#1620](https://github.com/galanov-and-co/gco-devkit/issues/1620)) ([065d850](https://github.com/galanov-and-co/gco-devkit/commit/065d8504bfb610638581e22a724fa96cf40ea959))

## [7.2.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v7.1.1...i18n-cli-v7.2.0) (2026-11-25)


### Features

* **i18n-cli:** let a reviewed model value equal the English under identicalAllowed ([#1582](https://github.com/galanov-and-co/gco-devkit/issues/1582)) ([fdf51f6](https://github.com/galanov-and-co/gco-devkit/commit/fdf51f6e4bfd1d406f0dc70218706f5f44e16aa9))

## [7.1.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v7.1.0...i18n-cli-v7.1.1) (2026-11-25)


### Bug Fixes

* **i18n-cli:** fail short language-ID passages only on English ([#1571](https://github.com/galanov-and-co/gco-devkit/issues/1571)) ([528c734](https://github.com/galanov-and-co/gco-devkit/commit/528c7340b6be3ca13b4a8e5978c237365994dc8a))

## [7.1.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v7.0.0...i18n-cli-v7.1.0) (2026-11-22)


### Features

* **agent-codex:** pin @openai/codex 0.169.0, which lists gpt-6.2-sol and gpt-6.2-astra; known gap: below `full` the tool levels offer extra tools (gco-devkit[#1427](https://github.com/galanov-and-co/gco-devkit/issues/1427)) ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))
* **agent:** try Claude first in every text row and name exact model ids: claude-opus-5-5 (basic claude-sonnet-5-5 at high, retrieval claude-haiku-5-5), the max row at xhigh, Codex gpt-6.2-sol, gpt-6.2-astra and gpt-6-luna; needs agent-codex 1.1.0 or later ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))


### Bug Fixes

* **agent-claude:** pin @anthropic-ai/claude-agent-sdk 0.3.325, whose CLI knows claude-sonnet-5-5 and claude-haiku-5-5 ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))
* **agent-codex:** class modelNotFound as invalid and flexUnavailable and policyCapacityUnavailable as transient ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))
* **i18n-cli:** route on the agent's Claude-first table; a Claude-only run reviews on the translator's own cell ([f203668](https://github.com/galanov-and-co/gco-devkit/commit/f203668984a42493607783c805cb255587623ec1))

## [7.0.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v6.0.3...i18n-cli-v7.0.0) (2026-11-20)


### ⚠ BREAKING CHANGES

* a `frontend` component is refused, naming its fix: rename it `website`
* **create-gco-app:** the frontend component type and add frontend are removed. Write "type": "website" in .gco.spec.json for each frontend component; its "path" stays as it is. create --frontend is now create --website.

### Features

* **create-gco-app:** name the web component type website ([d23b7e7](https://github.com/galanov-and-co/gco-devkit/commit/d23b7e7d834bcec49a652c2f77f086358afc289a))
* **i18n-cli:** language picker outputs ([#1388](https://github.com/galanov-and-co/gco-devkit/issues/1388)) ([408abc8](https://github.com/galanov-and-co/gco-devkit/commit/408abc8ddc83de1e5467d9b6a1d1a5ab0158f04c))
* **i18n-cli:** sync writes the language picker's outputs for a website or mobile component whose English catalog holds the picker's keys: the committed match-table module, one offer file per language, and each shipped language's name in the built catalogs, typed in `messages.d.ts`

## [6.0.3](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v6.0.2...i18n-cli-v6.0.3) (2026-10-18)


### Bug Fixes

* **i18n-cli:** final review cycle 1 findings (area B) ([#1015](https://github.com/galanov-and-co/gco-devkit/issues/1015)) ([3849e31](https://github.com/galanov-and-co/gco-devkit/commit/3849e3115299b93ed8e4715606cf85839a55ddf6))
* **i18n:** final review fixes: FormatJS 7.8.1, pseudo-locale by region, stale docs ([#1016](https://github.com/galanov-and-co/gco-devkit/issues/1016)) ([98918f0](https://github.com/galanov-and-co/gco-devkit/commit/98918f02c9360ac4ef0c794c40f13ef259c54e1d))
* state the rule, not a plan id, in shipped messages ([#1011](https://github.com/galanov-and-co/gco-devkit/issues/1011)) ([6efdc04](https://github.com/galanov-and-co/gco-devkit/commit/6efdc04725ecaec92df93a5d5d46579582e1b41b))

## [6.0.2](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v6.0.1...i18n-cli-v6.0.2) (2026-10-17)


### Bug Fixes

* **i18n-cli:** print every translate command with its go-ahead flags ([#984](https://github.com/galanov-and-co/gco-devkit/issues/984)) ([6b1737c](https://github.com/galanov-and-co/gco-devkit/commit/6b1737cd5556caaf87682fce2cfff863660be242))

## [6.0.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v6.0.0...i18n-cli-v6.0.1) (2026-10-14)


### Bug Fixes

* **i18n-cli:** name agent 1.0.0 in README and missing-agent refusal ([#935](https://github.com/galanov-and-co/gco-devkit/issues/935)) ([a5881a9](https://github.com/galanov-and-co/gco-devkit/commit/a5881a91035210db14fde7bdaafb1d6f969413d4))

## [6.0.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v5.0.1...i18n-cli-v6.0.0) (2026-10-13)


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

## [5.0.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v5.0.0...i18n-cli-v5.0.1) (2026-10-12)


### Bug Fixes

* **i18n-cli:** scan a Worker that declares no assets ([#900](https://github.com/galanov-and-co/gco-devkit/issues/900)) ([b9808d2](https://github.com/galanov-and-co/gco-devkit/commit/b9808d26163e86b867e20c369557cc27d09853ae))
* **i18n-cli:** write each component's FormatJS data from its own install ([#897](https://github.com/galanov-and-co/gco-devkit/issues/897)) ([1311f7c](https://github.com/galanov-and-co/gco-devkit/commit/1311f7c608907e214891b4e40ec2944b670c9da2))
* **pseudo-scan:** export the Expo app without Hermes bytecode ([#898](https://github.com/galanov-and-co/gco-devkit/issues/898)) ([214fa68](https://github.com/galanov-and-co/gco-devkit/commit/214fa68f505bd67d013662d244ede4b50518b91a))

## [5.0.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v4.5.0...i18n-cli-v5.0.0) (2026-10-11)


### ⚠ BREAKING CHANGES

* **i18n-cli:** translate needs @galanov-and-co/agent installed in the product (an optional peer); without it, translate prints its refusal on one line and exits 1, while sync and check still exit 0. --category now names a row of the agent's routing table (high, max, medium, ...). See tools/i18n-cli/README.md, "The model layer" and "translate".

### Features

* **i18n-cli:** run translate on @galanov-and-co/agent ([#850](https://github.com/galanov-and-co/gco-devkit/issues/850)) ([bbd1df4](https://github.com/galanov-and-co/gco-devkit/commit/bbd1df404af0aa95a88d995617c099c090693278))

## [4.5.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v4.4.0...i18n-cli-v4.5.0) (2026-10-10)


### Features

* **i18n:** bound Worker memory with two language buckets ([#854](https://github.com/galanov-and-co/gco-devkit/issues/854)) ([c861989](https://github.com/galanov-and-co/gco-devkit/commit/c86198901c1d2e17c2dc654fc0ba094b7e8910df))

## [4.4.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v4.3.0...i18n-cli-v4.4.0) (2026-10-09)


### Features

* **i18n-cli:** add --redo; a partial run never raises a verdict ([#855](https://github.com/galanov-and-co/gco-devkit/issues/855)) ([ad72e90](https://github.com/galanov-and-co/gco-devkit/commit/ad72e909e012c5f6c3e24fc40519720e510c48ed))

## [4.3.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v4.2.0...i18n-cli-v4.3.0) (2026-10-08)


### Features

* **i18n-cli:** translate named keys again with --keys and --note ([#830](https://github.com/galanov-and-co/gco-devkit/issues/830)) ([b19aab1](https://github.com/galanov-and-co/gco-devkit/commit/b19aab15a7c4b172fd05a3eb09b3b16bfc72891d))


### Bug Fixes

* **i18n-cli:** hold and fill the catalog of a language shipped again ([#836](https://github.com/galanov-and-co/gco-devkit/issues/836)) ([e49060d](https://github.com/galanov-and-co/gco-devkit/commit/e49060d09b928e38ff11e2897d5b7b80505bb66c))

## [4.2.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v4.1.0...i18n-cli-v4.2.0) (2026-10-08)


### Features

* **i18n:** a Worker bundles the FormatJS classes only when its languages need them ([#818](https://github.com/galanov-and-co/gco-devkit/issues/818)) ([ad5688b](https://github.com/galanov-and-co/gco-devkit/commit/ad5688bb5935181a4a58c5c569e605ea138ae8f1))

## [4.1.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v4.0.0...i18n-cli-v4.1.0) (2026-10-07)


### Features

* **i18n:** scan the upload form, answer --help, and check languages in the template Worker build ([#817](https://github.com/galanov-and-co/gco-devkit/issues/817)) ([4dbd24c](https://github.com/galanov-and-co/gco-devkit/commit/4dbd24cb3e3beede00fb51081ebb2271ef8a785d))

## [4.0.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v3.0.1...i18n-cli-v4.0.0) (2026-10-07)


### ⚠ BREAKING CHANGES

* **i18n:** the 25 excluded codes are no longer registry languages; a spec naming one is refused.

### Features

* **i18n:** exclude the 25 languages that failed qualification ([#774](https://github.com/galanov-and-co/gco-devkit/issues/774)) ([5c0e38d](https://github.com/galanov-and-co/gco-devkit/commit/5c0e38de9e17f43022021503200bd9ab46f29320))


### Bug Fixes

* **i18n:** format a language loaded alone on React Native and probe Hermes in a scaffolded app ([#795](https://github.com/galanov-and-co/gco-devkit/issues/795)) ([9849bbb](https://github.com/galanov-and-co/gco-devkit/commit/9849bbb98b679d71bae887b529cb7dd5bf7067f9))
* **i18n:** judge a capability by the engine's claim and a second default locale ([#789](https://github.com/galanov-and-co/gco-devkit/issues/789)) ([b8d7ad2](https://github.com/galanov-and-co/gco-devkit/commit/b8d7ad26a77d1befef210b475a9f5a782628b5e4))

## [3.0.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v3.0.0...i18n-cli-v3.0.1) (2026-10-05)


### Bug Fixes

* **i18n:** resolve React Native plural rules by lookup and repair fraction operands ([#778](https://github.com/galanov-and-co/gco-devkit/issues/778)) ([23b2904](https://github.com/galanov-and-co/gco-devkit/commit/23b2904f7b05686a0f46e94695dcb722b36f2fa9))

## [3.0.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-cli-v2.4.2...i18n-cli-v3.0.0) (2026-10-04)


### Features

* **i18n-cli:** rename i18n-tool to i18n-cli ([#734](https://github.com/galanov-and-co/gco-devkit/issues/734)) ([05c7399](https://github.com/galanov-and-co/gco-devkit/commit/05c73997f6ac450d4f805af291b8f5194a1dbb57))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))

## [2.4.2](https://github.com/galanov-and-co/gco-devkit/compare/i18n-tool-v2.4.1...i18n-tool-v2.4.2) (2026-10-03)


### Bug Fixes

* **i18n-tool:** keep the lock hold out of i18n/ ([#729](https://github.com/galanov-and-co/gco-devkit/issues/729)) ([56a2dda](https://github.com/galanov-and-co/gco-devkit/commit/56a2ddacbf7b590d720488377fc72c190e931cc6))

## [2.4.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-tool-v2.4.0...i18n-tool-v2.4.1) (2026-10-03)


### Bug Fixes

* **i18n-tool:** keep concurrent lock updates; scope-shrink without origin ([#719](https://github.com/galanov-and-co/gco-devkit/issues/719)) ([575b0c6](https://github.com/galanov-and-co/gco-devkit/commit/575b0c6de2c9db5821575041698550bf1c54db00))

## [2.4.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-tool-v2.3.0...i18n-tool-v2.4.0) (2026-10-03)


### Features

* **i18n:** sync one component with --component; ignore pseudo-locale assets under any base ([#710](https://github.com/galanov-and-co/gco-devkit/issues/710)) ([3a21d43](https://github.com/galanov-and-co/gco-devkit/commit/3a21d43f05acb95e08c9f969b930ec6acd9edf01))

## [2.3.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-tool-v2.2.1...i18n-tool-v2.3.0) (2026-10-02)


### Features

* **i18n:** load a pseudo-locale's format data by its own tag, and kmr's mobile data as ku's ([#697](https://github.com/galanov-and-co/gco-devkit/issues/697)) ([bd5c79d](https://github.com/galanov-and-co/gco-devkit/commit/bd5c79d511a0800d869290bff27f60a8f74d5657))


### Bug Fixes

* **i18n-tool:** accept a declared FormatJS package before the first install ([#705](https://github.com/galanov-and-co/gco-devkit/issues/705)) ([c10c116](https://github.com/galanov-and-co/gco-devkit/commit/c10c1167101716f8d1a673a908c0c959ef28ed5f))
* **i18n-tool:** judge a translate-owned catalog per key; refuse "manual" in pseudo-locales ([#700](https://github.com/galanov-and-co/gco-devkit/issues/700)) ([3a80760](https://github.com/galanov-and-co/gco-devkit/commit/3a80760432305fac57694a2e4adf212b589ea475))
* **i18n-tool:** read scope-shrink trailers from the pull request's own commits ([#695](https://github.com/galanov-and-co/gco-devkit/issues/695)) ([b4cc2db](https://github.com/galanov-and-co/gco-devkit/commit/b4cc2db9e2156591d066858b8294059fe97555b8))
* **i18n-tool:** write no review record for a key no review round reached ([#698](https://github.com/galanov-and-co/gco-devkit/issues/698)) ([94d861e](https://github.com/galanov-and-co/gco-devkit/commit/94d861ead9c9b040d687dc2ec85274cc23921766))

## [2.2.1](https://github.com/galanov-and-co/gco-devkit/compare/i18n-tool-v2.2.0...i18n-tool-v2.2.1) (2026-10-02)


### Bug Fixes

* **i18n-tool:** load the data a mobile pseudo-locale's own tag formats by ([#691](https://github.com/galanov-and-co/gco-devkit/issues/691)) ([c78d994](https://github.com/galanov-and-co/gco-devkit/commit/c78d99493a418f8bc352ae29f83de28deed4db96))

## [2.2.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-tool-v2.1.0...i18n-tool-v2.2.0) (2026-10-01)


### Features

* **i18n:** build gates, git check classes and CI pseudo-locale scan ([#666](https://github.com/galanov-and-co/gco-devkit/issues/666)) ([63ecc8c](https://github.com/galanov-and-co/gco-devkit/commit/63ecc8cb81495ef90b4e18af788e9ec732bf6546))

## [2.1.0](https://github.com/galanov-and-co/gco-devkit/compare/i18n-tool-v2.0.1...i18n-tool-v2.1.0) (2026-10-01)


### Features

* **i18n-tool:** gco-i18n translate, pseudo and transliterated locales ([#655](https://github.com/galanov-and-co/gco-devkit/issues/655)) ([5af4747](https://github.com/galanov-and-co/gco-devkit/commit/5af4747fec255a891cccfa9e0e81e038de62cd12))

## 2.0.1 (2026-09-30)


### Features

* **i18n-tool:** add gco-i18n sync, check and lock import ([#649](https://github.com/galanov-and-co/gco-devkit/issues/649)) ([a7574ed](https://github.com/galanov-and-co/gco-devkit/commit/a7574edb1c21ea114b2afe93119d540a25f303eb))


### Bug Fixes

* **create-gco-app:** republish with resolvable dependency specifiers ([#69](https://github.com/galanov-and-co/gco-devkit/issues/69)) ([becd898](https://github.com/galanov-and-co/gco-devkit/commit/becd898102e0e9bb2257ac4b28acd2a57213c9bd))
