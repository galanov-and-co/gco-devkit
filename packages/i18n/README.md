# @galanov-and-co/i18n

Locale-aware `Intl` wrappers, a BCP 47 tag type, and an `Intl` capability probe — shared by every GCO
runtime: the browser, a Cloudflare Worker, a build step, and React Native on Hermes.

This package owns **formatting**. It does not own **messages**: the catalog and the message runtime
differ by platform (Paraglide on web, i18next on mobile) and are wired by the scaffold.

## Entry points

One folder under `src/` and one entry point per place the code runs. Every entry point names its
`types` in the `exports` map.

| Entry point | Holds | Runs in |
|---|---|---|
| `.` | Formatters, the `LocaleTag` type, the capability probe (`src/shared/`) | Everywhere: browser, Cloudflare Worker, build step, React Native |
| `./react-native` | The `Intl` polyfill wiring (`src/react-native/`) | React Native |
| `./polyfill/react-native` | Alias of `./react-native`, kept for existing imports; it resolves to the same module, so importing both installs the polyfills once | React Native |

Only a `./react` or `./react-native` entry point may import React, and only a `./build` entry point may
import Node. `test/import-boundary.integration.test.ts` bundles every exported entry point with esbuild
and fails on any other `node:*`, `react` or `react-native` import, its dependencies' included; an export
that is not declared in `test/boundary.ts` fails it too.

## Why it exists

Two directives in `portfolio/rules/i18n.md` §4 are the whole of it:

- *Pass the locale explicitly to every formatting call. Never rely on the runtime's ambient locale.*
- *Never call an `Intl` constructor inline.*

An inline `new Intl.DateTimeFormat()` resolves against whatever locale the runtime happens to have, so
the same code renders one way in a Worker, another on a phone, and a third on the machine that ran the
test. Every function here takes a **required, validated** locale, and the branded `LocaleTag` type makes
the omission a compile error rather than a support ticket.

There is no plural helper, deliberately. Both message runtimes pluralize natively — Paraglide through
ICU syntax, i18next through its own — and a third implementation here would be parity for its own sake.

## Install

```bash
pnpm add @galanov-and-co/i18n
```

The `@formatjs/*` packages are **optional peer dependencies**, needed only by a React Native consumer
importing the `./react-native` entry (see below). Web and Worker consumers install nothing extra.

## Locale tags

```ts
import { canonicalizeLocaleTag, isLocaleTag, toLocaleTag } from '@galanov-and-co/i18n';

const locale = toLocaleTag('pt-BR'); // LocaleTag; throws InvalidLocaleTagError on anything else
isLocaleTag('pt-br'); // false — canonical casing is part of the contract
canonicalizeLocaleTag('pt-br'); // 'pt-BR'
canonicalizeLocaleTag('en_US'); // null — casing is the only thing it repairs
```

Accepted shape is `language[-Script][-REGION][-variant...]` with canonical casing. An extension
sequence (`en-US-u-ca-buddhist`) is rejected: a calendar or collation preference is not a market.
Validation is shape and casing only — it is not a lookup against the IANA subtag registry.

Alias tags are **not** rewritten (`iw` stays `iw`, `deu` stays `deu`), which keeps this module free of
any `Intl` dependency — it has to answer on the runtime whose `Intl` the capability probe is about to
test. `create-gco-app` canonicalizes through `Intl.getCanonicalLocales`, so it rewrites two whole
classes this does not:

- **Every ISO 639-2/T three-letter code that has a two-letter equivalent** — `deu`→`de`, `fra`→`fr`,
  `eng`→`en`, `zho`→`zh`, `spa`→`es`, `por`→`pt`, `nld`→`nl`, `ell`→`el`, and 419 more.
- **The deprecated two-letter aliases** — `in`→`id`, `iw`→`he`, `ji`→`yi`, `jw`→`jv`, `mo`→`ro`,
  `sh`→`sr-Latn`, `tl`→`fil`.

That is **434 divergent language subtags** out of the 18,252 two- and three-letter subtags swept, not
a handful of curiosities: `--locale deu` is a plausible thing for someone to type.

The divergence is nonetheless one-directional and cannot produce a broken project. Of all 18,252
subtags the scaffolder accepts, **zero** are rejected by `toLocaleTag` — the scaffolder always writes
the modern tag into `.gco.spec.json`, and every modern tag is valid here. It would surface only where
an alias arriving from outside the manifest (a stored preference, an `Accept-Language` value) is
compared against a manifest tag: negotiation would see `deu`, the manifest `de`, miss, and fall back.
Reconcile the two definitions when they are first wired together.

## Formatting

Every call takes the locale as its second argument, and every constructor is cached per
(locale, options).

```ts
import {
  createComparator,
  formatCurrency,
  formatDate,
  formatList,
  formatNumber,
  formatRelativeTime,
} from '@galanov-and-co/i18n';

formatDate(order.placedAt, locale, { dateStyle: 'long' });
formatNumber(4321.5, locale);
formatCurrency({ amount: 1999, currency: 'USD' }, locale); // '$19.99'
formatRelativeTime({ value: -3, unit: 'day' }, locale); // '3 days ago'
formatList(['a', 'b', 'c'], locale); // 'a, b, and c'
names.sort(createComparator(locale));
```

`formatCurrency` takes money the way it is stored and transported: an **integer count of minor units**
plus an ISO 4217 code. It reads the currency's minor-unit exponent from ICU, so `1999` renders as
`$19.99`, `¥1,999` and `KWD 1.999` without the caller knowing which currencies have how many digits.
A fractional amount throws — `19.99` minor units is a caller that already divided.

`createComparator` exists because bare `localeCompare()` resolves against the runtime's locale, so a
list sorts differently in a Worker than on a developer's machine and no single-environment test can
see it.

## The capability probe

React Native's Hermes engine implements `Intl` in part: `Collator` is complete, `DateTimeFormat` and
`NumberFormat` delegate to the platform's own ICU (so iOS and Android disagree), and `PluralRules`,
`RelativeTimeFormat` and `ListFormat` are absent entirely.

```ts
import { assertIntlCapabilities, detectIntlCapabilities } from '@galanov-and-co/i18n';

assertIntlCapabilities([locale]); // throws IntlCapabilityError, naming what is missing
detectIntlCapabilities([locale]); // the same information, without throwing
```

Passing the project's locales checks **locale data** as well as the constructors — the
polyfill-installed-but-locale-data-forgotten case, which a `typeof Intl.ListFormat` check misses
entirely. It never degrades silently: a wrong date in a locale nobody on the team reads is invisible
until a user reports it.

## React Native

Import the `./react-native` entry **first**, then locale data, then assert:

```ts
import '@galanov-and-co/i18n/react-native';

import '@formatjs/intl-pluralrules/locale-data/en.js';
import '@formatjs/intl-numberformat/locale-data/en.js';
import '@formatjs/intl-datetimeformat/locale-data/en.js';
import '@formatjs/intl-relativetimeformat/locale-data/en.js';
import '@formatjs/intl-listformat/locale-data/en.js';
// only if the app formats an instant in a named time zone:
import '@formatjs/intl-datetimeformat/add-golden-tz.js';

import { assertIntlCapabilities, toLocaleTag } from '@galanov-and-co/i18n';

assertIntlCapabilities([toLocaleTag('en')]);
```

The entry installs the seven `@formatjs` polyfills in dependency order, forcing each one over
Hermes's partial native implementation so iOS and Android agree. The order and the reasoning are
documented in `src/react-native/index.ts`. `@galanov-and-co/i18n/polyfill/react-native`, the path
earlier releases documented, is an alias of the same module and keeps working.

Locale data is **not** imported by that entry, and cannot be: which locales exist is a property of the
consuming project, and a static list here would either ship every locale's data in every bundle or
silently ship the wrong one. The assertion above is what turns that split into a startup failure
instead of a wrong number on a screen.

## Development

```bash
pnpm quality:local   # lint:tsc, build, test
```

Unit tests live beside their sources as `*.unit.test.ts`. `tsconfig.json` covers them so the
`@ts-expect-error` assertions in `src/shared/explicit-locale.unit.test.ts` are type-checked;
`tsconfig.build.json` excludes them from `dist/`. `tsconfig.json` loads no ambient types, so a Node
global in runtime code is a type error.

The package-level tests live in `test/`, type-checked by `test/tsconfig.json` with Node's types:

- `import-boundary.integration.test.ts` holds each entry point to its runtime (see
  [Entry points](#entry-points)), with a self-check over `test/fixtures/boundary/`.
- `consumer-smoke.integration.test.ts` packs the package, installs the tarball into a throwaway
  project, and imports every entry point in the table above under Node ESM, through esbuild and
  through the TypeScript resolver (`nodenext` and `bundler`). It packs with scripts off and first
  checks that `dist/` is what the current sources compile to, so run `pnpm build` before a bare
  `vitest run`; `quality:local` does.

`lint:tsc` type-checks both projects.

`test` runs `lint:tsc` itself — `pnpm lint:tsc && vitest run` — rather than relying on a `pretest`
hook, and that is deliberate twice over.

The type-check has to be inside `test` at all because devkit CI runs only `pnpm -r --if-present run
build` and `pnpm -r --if-present run test` (`.github/workflows/devkit-ci.yml`), never `lint:tsc`, and
`build` compiles `tsconfig.build.json`, which excludes the test files. Outside `test`, the guard would
exist locally and be absent from the pipeline it protects.

It is inlined rather than hooked because of how this particular guard fails. The `@ts-expect-error`
assertions in `src/shared/explicit-locale.unit.test.ts` are directives that esbuild strips without checking,
so vitest cannot see them: seed a locale default on any wrapper and `vitest run` alone still reports
every test passing, while `tsc --noEmit` reports `TS2578`. A hook that silently stopped running would
therefore turn the guard off with nothing going red — the exact silent-green failure this package
exists to prevent. A `prebuild` hook that stopped running leaves a stale `dist/` and something
eventually breaks; this one has no such backstop, so it does not get to depend on a default.

There is no `pretest` key, so nothing double-runs. Note that pnpm's pre-hook suppression matches the
**literal script name** — the guard is `!scripts[name].includes('pre' + name)` — and
`pnpm lint:tsc && vitest run` does not contain the string `pretest`. Re-adding a `pretest` here would
therefore run it *in addition to* the inline call, type-checking twice, rather than being suppressed.
Verified on pnpm 11.15.1. (`quality:local` does already type-check twice, which costs about a second.)
