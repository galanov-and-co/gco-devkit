# @galanov-and-co/i18n

The message runtime and its compiler, locale-aware `Intl` wrappers, a BCP 47 tag type, an `Intl`
capability probe for React Native, and the language registry with its matcher — shared by every GCO
runtime: the browser, a Cloudflare Worker, a build step, and React Native on Hermes.

## Entry points

One folder under `src/` and one entry point per place the code runs. Every entry point names its
`types` in the `exports` map.

| Entry point | Holds | Runs in |
|---|---|---|
| `.` | The message runtime (`createT`, `t`, `t.html`), formatters, the `LocaleTag` type, the capability probe (React Native), and `registerFormatData` and `dropFormatData`, with the types `FormatData`, `FormatJsClass` and `FormatJsClasses`, which the generated page modules import (`src/shared/`) | Everywhere: browser, Cloudflare Worker, build step, React Native |
| `./workers` | `catalogFor`: a language's `t` read through the `ASSETS` binding, with a per-isolate cache bounded by bytes (`src/workers/`) | Cloudflare Worker |
| `./routing` | A frontend's root negotiation, `createLocaleRouter`, `localeRedirect`, `isComponentRoot`, `acceptLanguageTags` and `cookieValue`; the cookie it reads the stored preference from, `LOCALE_COOKIE_NAME`; and that cookie's writer for a language switcher, `localeCookie` with `LOCALE_COOKIE_MAX_AGE_SECONDS` (see [Routing](#routing)); the suggestion line's dismissal cookie, `OFFER_DISMISSED_COOKIE` and `OFFER_DISMISSED_COOKIE_NAME`, and the language a server-rendered line offers, `offerTag` (see [The suggestion line on a server](#the-suggestion-line-on-a-server)) (`src/routing/`) | Cloudflare Worker, SSR middleware, browser (the cookie writers) |
| `./react` | `withJsx`: `t.jsx` for React and React Native; React is a peer declared optional (see [Install](#install)) (`src/react/`) | React, React Native |
| `./picker` | The browser module a language picker runs, `initLanguagePicker`; the search the mobile sheet shares, `searchLanguages`; and the lean matcher, `leanMatch` (see [Language picker](#language-picker)) (`src/picker/`) | Browser; `searchLanguages` everywhere |
| `./pseudo` | `pseudoText(text, 'en-XA' \| 'ar-XB')`: plain text as a pseudo-locale shows it, for a page that converts text it has already rendered, such as a component's story. `{`, `<` and `'` are ordinary characters; for a catalog message use `./build`'s `pseudoLocalize` (`src/pseudo/`) | Everywhere |
| `./build` | The catalog compiler and the type generator `gco-i18n sync` runs, the pseudo-locale and transliteration transforms `gco-i18n translate` runs, a picker's [language names and match table](#build-language-names-and-the-match-table) and [markup check](#the-markup-check), and the [build gates](#build-gates) (`src/build/`) | Build step (Node) |
| `./registry` | The language registry, the matcher, a picker's rows (`pickerRows`), format resolution and the `.gco.spec.json` language sets (`src/registry/`) | Everywhere |
| `./react-native` | The `Intl` polyfill wiring (`src/react-native/`) | React Native |
| `./polyfill/react-native` | Alias of `./react-native`, the path a React Native root layout imports; it resolves to the same module, so importing both installs the polyfills once | React Native |

`./formatjs-data/*` is no entry point: it serves the carried FormatJS locale data, `vendor/formatjs-data/`, as is
(see [Format data a runtime lacks](#format-data-a-runtime-lacks)). Each file registers its data and exports nothing,
so `sideEffects` names them beside the polyfill entry.

Only the `./react` entry point may import React, and only a `./build` entry point may
import Node. `test/import-boundary.integration.test.ts` bundles every exported entry point with esbuild
and fails on any other `node:*`, `react` or `react-native` import, its dependencies' included, and on a free
reference to Node's `Buffer`, `process`, `global`, `require`, `setImmediate` or `clearImmediate` outside
`./build`: a Worker without `nodejs_compat` has none of them. An export that is not declared in
`test/boundary.ts` fails it too.

## Why it exists

Two directives in `portfolio/rules/i18n.md` §4 are the whole of it:

- *Pass the locale explicitly to every formatting call. Never rely on the runtime's ambient locale.*
- *Never call an `Intl` constructor inline.*

An inline `new Intl.DateTimeFormat()` resolves against whatever locale the runtime happens to have, so
the same code renders one way in a Worker, another on a phone, and a third on the machine that ran the
test. Every function here takes a **required, validated** locale, and the branded `LocaleTag` type makes
the omission a compile error rather than a support ticket.

A message runtime that pluralizes through `Intl.PluralRules` cannot know that 46 registry languages have
no CLDR plural rules, which the engine then answers with some other language's (Node's: en-US).
`getPluralRules(locale)` is the rule to hand it: `other` for every count in those 46, `Intl.PluralRules`
otherwise. This package's own runtime takes it through `formattersFor`.

## Install

```bash
pnpm add @galanov-and-co/i18n
```

The seven `@formatjs/*` packages, `react` and `@types/react` are peer dependencies the package declares optional.
GitHub Packages serves the package without that flag (gco-devkit#651), so pnpm, which installs peers by default
(`autoInstallPeers: true`), installs all nine with it. Under `autoInstallPeers: false` it warns of each one the
project does not install there, and `strictPeerDependencies: true` refuses the install.

The entry points that use them:

- `./workers`, and `./build`'s `loadFormatData` and `writeFormatData`: `@formatjs/intl-datetimeformat`,
  `intl-listformat`, `intl-numberformat` and `intl-relativetimeformat`, which format the data a runtime lacks
  (see "Format data a runtime lacks").
- `./react-native`: all seven (see "React Native").
- `./react`: `react`, and `@types/react` for its types.

Where the flag holds (another registry, or the package installed from its workspace or a `file:` tarball), only the
ones a project's entry points use need installing, and a web page that formats only what its browser already has, with
no generated module, needs none.

**FormatJS versions tested:** intl-datetimeformat 8.2.3, intl-numberformat 10.2.1, intl-relativetimeformat 13.0.6,
intl-listformat 9.1.3, intl-pluralrules 7.2.1, intl-locale 5.5.3 and intl-getcanonicallocales 4.0.0, the package's
devDependencies, all on CLDR 49. The five majors on CLDR 49 start their peer ranges at the first release tested
(`^8.2.0`, `^10.1.0`, `^13.0.3`, `^9.1.0`, `^7.1.0`): no earlier release of those majors was measured, and the data this
package carries for gn, pap, ts and tpi (see "Languages FormatJS no longer ships") was measured loading only into these.
intl-getcanonicallocales and intl-locale, which only `./react-native` uses, keep `^3.0.0 || ^4.0.0` and `^5.0.0`. Each
range refuses the major after the highest one it admits, which no release here was measured on.

**Hermes verdicts probed on:** iOS intl-datetimeformat 8.2.3, intl-numberformat 10.2.1, intl-relativetimeformat
13.0.6, intl-listformat 9.1.3, intl-pluralrules 7.2.1, intl-locale 5.5.3 and intl-getcanonicallocales 4.0.0; Android
intl-datetimeformat 8.2.2, intl-numberformat 10.1.2, intl-relativetimeformat 13.0.5, intl-listformat 9.1.2,
intl-pluralrules 7.1.2, intl-locale 5.5.2 and intl-getcanonicallocales 3.4.2.
The Hermes verdicts stand for the releases named here, which can be older than the ones tested (see "Re-probing the
engines").

**Below intl-datetimeformat 7.8.0.** Measured at 7.5.2:

- Date data takes 14.1 bytes of heap per byte of JSON once registered, against 1.03 at 7.8.0 (Node v26.5.0):
  about 14 times the heap, which a Worker's `maxBytes` does not see, since it counts the JSON's bytes.
- Registering `haw`'s or `ps`'s date data throws, so loading either language fails, not only its dates: in a
  Worker `catalogFor` throws for that language, and in a browser the language's generated data module throws when
  it is imported. `haw`'s throws FormatJS's `TypeError` inside `__addLocaleData`. `ps`'s names the Persian calendar
  as its default but carries only Gregorian patterns, and is refused with `I18nError`.
- Its zone data predates IANA 2026d, so `America/Bogota` on 1992-05-02 and `Asia/Tehran` on 1979-05-26 format as
  engines on older data do, an hour apart from 7.8.0 (see "Time zones on the FormatJS date path").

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

Alias tags are **not** rewritten: `iw` stays `iw` and `deu` stays `deu`. That keeps this module free of any `Intl`
dependency, since it has to answer on the runtime whose `Intl` the capability probe is about to test.

The registry matcher (`match` from `./registry`, which `./routing` and the scaffolded Worker and mobile app negotiate
through) rewrites aliases before it compares: the deprecated two-letter codes (`iw` is `he`, `tl` is `fil`, `sh` is
`sr-Latn`) and the three-letter codes with a two-letter equivalent (`deu` is `de`). A request for `deu` resolves to a
declared `de`. An alias may also carry a region (`prs`, Dari, is `fa-AF`; `cnr` is `sr-ME`), which a region on the tag
itself overrides: `prs` and `prs-IR` both resolve to a declared `fa`.

## Messages

Messages are ICU MessageFormat in `i18n/en.json`, compiled by `./build` to one JSON catalog per language
(`{ key: compiledMessage }`, icu-minify's form, metadata dropped) and formatted by `createT`.

```ts
import { createT, formattersFor, toLocaleTag } from '@galanov-and-co/i18n';
import catalog from './i18n/compiled/ar.json';

const locale = toLocaleTag('ar');
const t = createT(catalog, { locale, formatters: formattersFor(locale), timeZone: 'UTC' });

t('greeting', { name: 'Ada' }); // 'مرحبًا، ⁨Ada⁩!'
t.html('terms', { name }, { link: (inner) => `<a href="/terms">${inner}</a>` }); // escaped HTML
t.locale; // 'ar'
```

| Call | Returns | Tags |
|---|---|---|
| `t(key, params?)` | Plain text | A tag's words, without the tag |
| `t.html(key, params, tags)` | HTML: every text node and value escaped (`&<>"'`); each mapping gets the escaped inner HTML, its return is trusted | One mapping per tag, required |
| `t.jsx(key, params, tags)` (`./react`, after `withJsx(t)`) | A React element; React escapes the text; each mapping gets the child nodes | One mapping per tag, required |

```tsx
import { withJsx } from '@galanov-and-co/i18n/react';

const tj = withJsx(t); // the same function, with jsx attached
<Text>{tj.jsx('terms', { name }, { link: (children) => <Text style={styles.link}>{children}</Text> })}</Text>
```

**Isolation.** Every interpolated value — a string, a number, a date, a plural's `#` — comes back between
FSI (U+2068) and PDI (U+2069), so a Latin name inside Arabic text, or an Arabic name inside English, keeps
its own direction and does not reorder the punctuation around it. The isolates draw no glyph. A message
without an argument is its catalog text, byte for byte. Keep them in attributes (`alt`, `aria-label`) too;
remove them only where the value leaves the UI:

```ts
import { stripIsolates, toAsciiDigits } from '@galanov-and-co/i18n';

stripIsolates(t('greeting', { name: 'Ada' })); // removes U+2068 and U+2069 and nothing else
toAsciiDigits('۱۲۳٤٥٦'); // '123456': every \p{Nd} digit to ASCII, for input typed in fa or ar
```

**Types.** `generateTypes(en)` (`./build`) writes a declaration file that registers English's messages in
`Register`: an unknown key, a missing or extra parameter, and a missing or extra tag mapping are compile
errors at the call site. `params` may be left out only for a message without arguments.

**Errors.** Each names what failed and how to fix it; all extend `I18nError`.

| Error | When |
|---|---|
| `MissingMessageError` | The catalog has no such key (`key`, `locale`) |
| `MissingParamError` | A message argument is missing, `null` or `undefined`, in any branch (`key`, `locale`, `param`) |
| `UnmappedTagError` | `t.html` or `t.jsx` got no mapping for one of the message's tags (`key`, `locale`, `tag`) |
| `CatalogNotFoundError` | `catalogFor`: a pseudo-locale in `production`, or `ASSETS` did not serve the file (`failure`) |
| `CatalogTooLargeError` | `catalogFor`: the file does not fit `maxBytes` beside what the cache cannot drop (`path`, `bytes`, `pinnedBytes`, `maxBytes`) |

**In a Worker.** `catalogFor(env, locale, { mode, refuseUnkeptDates?, maxBytes?, timeZone? })` (`./workers`) reads
`/_i18n/<locale>.json` through the `ASSETS` binding and returns a new `t`:

```ts
import { catalogFor } from '@galanov-and-co/i18n/workers';

const t = await catalogFor(env, toLocaleTag('fr'), { mode: 'production' });
```

- `mode` is required: `production`, `staging` or `development`; anything else throws before any read.
  In `production` a pseudo-locale (`en-XA`, `ar-XB`) throws `CatalogNotFoundError` before any read.
- The isolate holds each language it loaded, its catalog with its format data (see "Format data a runtime lacks"),
  in one of two buckets:
  - A Tier 0 language (registry `tier: 0`) stays once loaded.
  - Every other language is in the second bucket. A call that finds it over 16 languages
    (`SECOND_BUCKET_LANGUAGES`) drops the least recently used, but never a language `catalogFor` returned in the last
    30 seconds (`IN_USE_MS`): while those are in use the bucket holds more, and the next call after brings it back
    down, a hit as well as a load.
  - A hit reads nothing and makes the language the most recently used. Dropping a language frees its catalog, its
    cached formatters and its FormatJS data together, inside `catalogFor`: a product calls nothing.
  - A `t` is valid only while its language is held: within `IN_USE_MS` of the language's last `catalogFor`. Once a
    language with FormatJS data is dropped, its `t`s' formatters throw `I18nError` naming it; a plain message still
    resolves. A request, Durable Object or memoised `t` that outlives `IN_USE_MS` calls `catalogFor` again.
  - Every language used in the last 30 seconds stays held, so more distinct languages in that window hold more of the
    isolate's heap.
- `refuseUnkeptDates`, default `true` in every mode but `production`, makes date options outside
  `KEPT_DATE_OPTIONS` throw in the language, whichever engine formats its dates: a behaviour change in 3.2.0 for every
  language (see "Unkept date options throw outside production"). Each call sets it for its language, a hit as well as
  a load. A test run in `production` mode passes `true`; the scaffold's `makeTestEnv` does, and its SSR `serverT` does
  under `astro dev`.
- `maxBytes`, default 44 MiB, bounds the **UTF-8 bytes** of the files held; a call that finds the cache over it drops
  more of the second bucket's languages not in use. A file that does not fit beside the bytes the cache cannot drop,
  the Tier 0 languages' and, for a catalog, its own format data's (`CatalogTooLargeError`'s `pinnedBytes`), throws
  `CatalogTooLargeError` after the read and leaves the cache as it was: a call's files are all checked before any is
  registered or drops anything.
- Two concurrent misses on one language each read the file; its bytes are counted once.
- Cloudflare serves many requests from one isolate. Its module-level state holds public language data only: the two
  buckets and the bytes they hold, the FormatJS sets registered, the formatters cached by language and options (the
  zone among them), and the languages the root-pattern assert checked.
- **One entry.** `./workers` carries the four FormatJS classes that format the data workerd lacks. `gco-i18n sync`
  writes a `src/i18n/catalog.ts` re-exporting its `catalogFor` into a Worker and a frontend, and the server code
  imports `catalogFor` from there. A frontend's server is a Worker script in SSR mode only; a static frontend carries the
  file and imports it nowhere.

**Compiling.** `compileSource(en)` compiles English and returns its catalog, its problems and the shapes every
translation is checked against; `compileTranslation(catalog, { locale, source })` compiles one language against
them. A catalog compiles whole or not at all: write nothing while `problems` is non-empty. The compiler refuses:

- a message that does not parse (unbalanced tags included), or a named style it does not know;
- an argument and a tag sharing a name, and an argument used as two kinds no value satisfies (`select`
  and `number`, say);
- in a `plurals: other` language, any plural or ordinal category but `other`; elsewhere, a category the language
  never selects. An exact `=N` variant is kept in every language: the formatter matches it before the plural rule;
- a translation key not in English, an English key with no translation, and a translation whose arguments or
  tags differ from English's.

**Pseudo-locales.** `pseudoLocalize(message, tag, { keep })` (`./build`) writes an English message as `en-XA` (every
literal letter accented, the message bracketed and padded by about 30%) or `ar-XB` (each literal run forced right to
left, bracket pairs mirrored, the message wrapped in RLM marks, and the plural variants Arabic never selects
dropped). Only literal text changes: placeholders, tags and ICU structure stay byte for byte, and `keep` terms stay
as they are. Every result opens with `PSEUDO_SENTINEL`, two U+2063 INVISIBLE SEPARATOR characters no real text
contains; assert on it, not on accents or bidi marks, which real languages carry too. `gco-i18n translate` writes the
pseudo catalogs with it.

**Transliterated locales.** `transliterate(message, tag, { keep })` (`./build`) writes a message of the language
`TRANSLITERATED[tag]` names in `tag`'s script: `sr-Latn` from `sr` (Serbian Cyrillic to Gaj's Latin, letter for
letter, `љ`, `њ`, `џ` as `lj`, `nj`, `dž`) and `uz-Cyrl` from `uz` (Uzbek Latin to Cyrillic with context rules for
`oʻ`, `gʻ`, `sh`, `ch`, `yo`, `yu`, `ya`, `ye`, `ts`, `e` and the apostrophe). Placeholders, tags, ICU structure, URLs,
email addresses and `keep` terms stay as they are. `transliterationId(tag)` is a digest of the table and its rules;
`gco-i18n translate` records it with each value, so a table change writes the values again.

## Formatting

Every call takes the locale as its second argument, and every constructor is cached per
(locale, options). Registering format data drops only the cached formatters of the locales whose sets it routes
through FormatJS: the registered tag, its resolved format locale, and every tag resolving there.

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
see it. A language the runtime has no collation for (`ny`, `ba`) sorts with `en`, whose order is CLDR
root's: `new Intl.Collator('ny')` resolves to the runtime's default locale, which follows the host.

`maximizeLocale(tag)` gives a tag's language, script and region after CLDR's likely-subtags fill (`ar` →
`ar`, `Arab`, `EG`), or `undefined` when the runtime cannot parse it. Use it to ask which script a tag writes in or
which territory it most likely means (an `og:locale`, a font subset) instead of constructing `Intl.Locale` inline.
On a runtime with no `Intl.Locale` it throws `IntlCapabilityError` rather than answer `undefined`.

**Format resolution.** Each formatter formats with the locale `resolveFormatLocale(locale, set)` gives its
data set (`number`, `date`, `relativeTime`, `list`): the language's own tag where CLDR has its data, else the
registry's `format_locale` for that set only. `formatDate(d, 'ace')` formats as `id`, and `ny`'s dates, whose
CLDR month names are root's `M01` placeholders, as `en`, while `ny`'s numbers and lists stay `ny`'s. A tag
the registry does not proxy (`de-CH`, `pt-BR`) formats as itself. A tag without a script reads as the one
scripted code the registry holds its language as, as the matcher resolves it: `kaa-UZ` formats as `kaa-Latn`,
`kaa-Cyrl` as itself. Collation uses the language's own tag where the runtime claims it
(`Intl.Collator.supportedLocalesOf`), and `en` where it does not. A runtime that lacks a set's data formats it through FormatJS once the data is registered, as the next section
describes.

## Format data a runtime lacks

`formatDataSets(tag, engine)` (`./registry`) names the sets an engine lacks for `tag`, by the registry's per-engine
`capabilities`. A set registered with `registerFormatData` formats through the FormatJS class it was registered
with, in every engine; every other set keeps the engine's own `Intl`. Each runtime gets its data one way.

**Opt-ins that add bytes are off by default.** Use one only when a product has an explicit requirement for it: the
browser's zone names (`timeZones: true`, see "Time zones on the FormatJS date path") and an island that formats at
runtime ("The island rule" below).

| Runtime | How the data arrives |
|---|---|
| Worker | `writeFormatData(tags, 'workerd', 'public/_i18n/intl')` (`./build`) writes `<tag>.json` exactly for the languages whose `formatDataSets(tag, 'workerd')` is non-empty, its date data kept to the patterns a Worker keeps (see "Dates in a Worker's add-on languages"). `catalogFor` reads it through `ASSETS` with the catalog and registers it. |
| Node, at build | `await loadFormatData(tag)` (`./build`) before the build formats in `tag`. |
| Browser | `writeFormatData(tags, 'browser', outDir, { sets })` writes `<tag>.js`, a module the page's island imports. It registers the page's sets that are off the browser allowlist, `browserFormatDataSets(tag)` (`./build`), and is empty when none is. The allowlist holds, per Tier 0 language, the sets every browser engine the registry probed printed CLDR's data and the pinned FormatJS's output for (a calendar-exception date set: CLDR's data alone). |
| React Native | The `./react-native` entry, then the active language's data, registered by the `loadIntlData` that `gco-i18n sync` writes (see "React Native"). |

- **Pseudo-locales.** A pseudo page formats by its own tag, so its data follows that tag's language, not its English
  source: `formatDataLanguage(tag)` (`./registry`) reads `ar-XB` as `ar` and `en-XA` as `en`, on every runtime. An
  `ar-XB` page bundles `ar`'s date and list data.
- **Whose FormatJS the data comes from.** `writeFormatData` reads FormatJS from this package's own install by
  default. With `{ from: dir }` it takes each FormatJS package from its nearest install from `dir` up, never
  through `NODE_PATH`, so a component's data comes from its own install, the release its own classes load. A FormatJS package a set needs that does
  not resolve from `dir` is refused, naming the package and `dir`. `WRITE_FORMAT_DATA_TAKES_FROM` (`./build`) is `true` on every release that takes `from` (3.3.0 on).
- **A Worker's FormatJS versions.** `formatDataSets(tag, 'workerd')` lists `number` for 105 languages, every
  one with CLDR number data that workerd does not claim for `Intl.NumberFormat` among them. `gco-i18n`'s
  preflight Versions row checks a Worker that ships one of them for an `@formatjs/intl-numberformat` no older
  than the release the data was written with.
- **Which data file a locale reads.** `localeChain(locale)` (`./build`) is the order `writeFormatData`,
  `loadFormatData` and `gco-i18n sync`'s mobile app data look for a FormatJS `locale-data` file in: the locale, its
  truncations, then its canonical alias and the alias's. `kmr` has no file of its own and reads `ku.js`.
  `mobileLocaleData(tag, resolve)` (`./build`) lists every file a React Native app registers for a language, from
  the FormatJS install `resolve` answers for; `gco-i18n sync` writes that list into the app's loader.

- **The island rule.** Formatted values passed to an island as props are the default: the page formats them at
  build, where `loadFormatData` has registered the data, and the island imports nothing. An island that formats at
  runtime imports its page's generated modules and the `.` entry, never `./workers` or `./build`: each language's
  module is 10.3 to 28.0 kB gzip for the date set and up to 43.7 kB for every set, with the FormatJS classes it
  imports on top.
- **The root-pattern assert.** In a Worker and in Node, a date printed as the ICU root pattern (`2026 M01 15`), an
  engine claiming a language without its month names, throws `I18nError` naming the language. The browser
  formatter never imports it, so a visitor's older browser never throws. On the FormatJS path it reads the
  registered data's month names and prints the probe only when one is a root placeholder, since constructing a
  FormatJS date formatter parses the language's whole pattern table; registering date data checks the locale the
  same way, without constructing one.
- **The compiled number formatter.** `writeCompiledNumber(tags, types, outDir)` (`./build`) writes `<tag>.js`, a
  page module registering a number formatter generated from the language's CLDR data. It prints what FormatJS
  prints, without the polyfill, for the declared pattern types only: `COMPILED_PATTERN_TYPES`, the integer count
  with grouping (`{ maximumFractionDigits: 0 }`). A formatter built with other options throws
  `RangeError: <tag>: no compiled formatter for <options>`. So a page whose islands format other number types
  imports `writeFormatData`'s module for the set instead. That includes `t`: a plural's `#` and `{n, number}` build a
  formatter with no options, and throw on a compiled page; `{n, number, integer}` is the declared type.
- **Where the compiled module registers.** It registers only in a browser (`typeof document !== 'undefined'`).
  Astro renders a `client:load` island in Node at build, and a page formatting other number types as props keeps
  Node's own data. `writeFormatData`'s browser module registers wherever it is imported.

### Languages FormatJS no longer ships

The FormatJS majors on CLDR 49 ship no number, date, relative-time or list data for 16 registry languages. Each is
handled one of two ways:

- **Formatted as its `format_locale`.** ht as `fr`; ny, dv and iu as `en`; ss, ve and nr as `en-ZA`; mni-Mtei as
  `en-u-nu-mtei`, so its numbers keep Meetei digits; kaa-Latn as `uz`; ltg as `lv`; myv as `ru`; skr as `ur`. Their
  plural rules stay their own. `registry:build` derives which sets a language lacks from CLDR and from the installed
  FormatJS packages, so a FormatJS release that drops or restores a language's file shows as `registry:check` drift.
- **Carried.** gn, pap, ts and tpi keep their own data: `vendor/formatjs-data/<package>/<code>.js` holds the files of
  intl-datetimeformat 7.9.0, intl-numberformat 9.5.0, intl-listformat 8.4.0 and intl-relativetimeformat 12.4.0, byte
  for byte but for the date files' day-period-only skeletons, listed last as 8.2.2's own data lists them
  (`vendor/formatjs-data/SOURCE`). `writeFormatData`, `loadFormatData` and `mobileLocaleData` read one only
  where the install has no file on the language's chain. A React Native app requires one through the package's export,
  `@galanov-and-co/i18n/formatjs-data/<package>/<code>.js`, after the polyfill. `carriedPayload(set, locale, from)`
  (`./build`) returns a carried payload where one is read; `gco-i18n`'s preflight registers each one a component gets
  into the component's own FormatJS classes and formats a sample with it, and refuses on any error. The carried
  9.5.0 number files still hold `currency.short` compact patterns, which intl-numberformat 10.1 does not read: their
  compact currency prints from the decimal patterns, as every other language's does.

A `format_locale` outside the registry, such as `en-ZA` or `en-u-nu-mtei`, is a formatting target, not a market tag:
the registry build accepts it only when the pinned FormatJS resolves it exactly in every format class, and it may carry
no Unicode extension key but `nu`. No engine was probed for it, so `formatDataSets` lists its sets in every engine.

### Unkept date options throw outside production

**A behaviour change in 3.2.0, in every language.** Date options outside `KEPT_DATE_OPTIONS` (below) throw `I18nError`
naming the language and the options, in each language whose last `catalogFor` call asked (`refuseUnkeptDates`, by
default in every mode but `production`). That covers `en`, Tier 0 and native languages as well as add-on ones, since
the shape decides, not the language:

- `development` and `staging`, deployed or under `wrangler dev`;
- tests: a suite on `I18N_MODE: 'development'`, or on the scaffold's `makeTestEnv`;
- SSR under `astro dev` (the scaffold's `serverT`).

Below 3.2.0 these options printed. In `production` nothing throws: a language whose dates are the engine's own formats
the options as given, and an add-on language prints a kept set in their place (below). To keep printing them outside
`production`, pass `refuseUnkeptDates: false` to `catalogFor`. Static SSR (`createT` with `formattersFor`), Node,
browsers and React Native never refuse.

### Dates in a Worker's add-on languages

In a Worker, 105 languages format dates through FormatJS: those whose `formatDataSets(tag, 'workerd')` lists `date`.
Each keeps the patterns of a fixed list of option sets, `KEPT_DATE_OPTIONS` (`src/shared/format/kept-dates.ts`): no
options; every date and time style, alone and paired, each with every hour cycle; weekday alone (long, short); in
every month width, year and month, month and day, a full date alone and with a weekday or an era, and a weekday, month
and day with the time; and hour and minute alone, with seconds, with fractions of a second, with a day period, with
each zone name and with each hour cycle. `writeFormatData(tags, 'workerd', …)`, which `gco-i18n sync` runs, writes
only those patterns, 55 to 67 per language, by asking FormatJS which it chooses: it runs
`src/build/kept-date-keys.ts` in a child Node process with its input in a file, and throws `I18nError` naming it if
the child fails or runs over 5 minutes.

Since 3.2.0 the list also holds the shapes products write by hand: a date with the time and month and day with the
time in every month width, each in the language's clock and a 24-hour one; a numeric date alone, and with a
two-digit time with and without seconds, in both clocks; a date with a 12-hour time (short and numeric month); a
short-month date with seconds; month alone (long, short), year alone, day alone, a two-digit year with a short month,
weekday with day, weekday with month and day, hour alone and hour with minute; the time with seconds and a long day
period, and a long-month date with the time and a long day period. Then a long date with its weekday and a long day
period; and the widest sets the fallback below chooses from, a long date with its weekday and a time with seconds,
with each combination of era, fractions of a second and zone name, in the language's clock, a 12-hour one and a
24-hour one, those without a zone name on the language's clock and the 24-hour one also with a long day period: 73
sets, 267 in all, 266 distinct shapes. FormatJS parses every kept pattern of a language when its first date formatter
is built, so a held language that formats a date holds them in that formatter: about 110 KiB on average over the 105
languages, measured in Node.

In `production` an add-on language prints other options as a kept set (`keptFallback` in
`src/shared/format/kept-dates.ts`). Of the kept sets holding every field `dateFields` counts in the options (each field
option, each style's fields and `Intl`'s default year, month and day, without a day period asked beside a zone name and
another field, and then with the clock's day period for an hour on a 12-hour clock), and, for a day period asked with
no hour, only those printing one on every clock (asking for no hour, or for an hour on a 12-hour clock), it takes:

1. the one keeping the clock: the same `hour12` or `hourCycle` (any 24-hour one for `hour12: false`, `h23` or `h24`),
   else a 12-hour one for a 12-hour ask; the language's own clock when the options ask for no hour (a 12-hour one for
   a day period with no hour where no kept set without an hour holds the other fields);
2. then the one losing the fewest of the forms asked: a numeric year printed with two digits, a month asked in words
   printed as a number, and a weekday, month, era or day period asked in words printed narrower (`long`, then `short`,
   then `narrow`; a style's fields count as long where it prints them in words: `dateStyle: 'full'`'s weekday and
   month, and `dateStyle: 'long'`'s month);
3. then the one with the fewest fields;
4. then the one sharing most option values (a style sharing its month width or zone name);
5. then the first.

`src/shared/format/kept-dates.unit.test.ts` asserts what the set it takes asks for:

- over 294,911 sets of field options, each field absent or in each width or form for era, weekday, day period, year
  and month and in one value for the others (`numeric` day and hour, `2-digit` minute and second, 3 fractional
  digits, a `short` zone name), on seven clocks where an hour is asked: no era, fraction of a second or zone name not
  asked for, nor a day period not asked for beside an hour on a 24-hour or the language's own clock, and every field
  `dateFields` counts, which `test/format-data/kept-dates.integration.test.ts` checks each kept set prints in every
  add-on language, a day period beside an hour where its clock is 12-hour (the language's own where that is `h11` or
  `h12`), never on a 24-hour one;
- over every combination of fields on every clock, the clock asked for (step 1), but a 12-hour one for `h11` or `h12`
  beside an era or fractions of a second, and for a day period asked with no hour;
- over every combination of fields on every clock, a day period asked with no hour taken to a kept set printing one
  on every clock: `{dayPeriod}` alone prints a long date with its weekday and a long day period;
- over every combination of fields with a `numeric` year and a `short` month, on every clock, neither the four-digit
  year nor the month in words lost (step 2);
- over every combination of fields with each field in words long, and again short, on every clock, none narrower than
  asked (step 2), but a long era, which may be short, and a day period on a 12-hour clock.

Anything else is best effort: a fallback may add fields, may print a field in another width or number of digits than
asked, and may leave out a day period asked beside a zone name and another field. Development, staging and tests
refuse an unkept shape (see "Unkept date options throw outside production"; `refuseUnkeptDates: false` opts out), so
production meets the fallback only for a shape no refusing run exercised. A set mixing a style with a field throws
`TypeError`, as `Intl` does. Node, browsers and React Native keep each language's whole data.

### Time zones on the FormatJS date path

FormatJS's default zone is UTC whatever the engine's is, and it formats a named zone only with its time-zone data.
So a date set that formats through FormatJS never guesses a zone:

- A date given no `timeZone` is formatted in the engine's own zone, passed explicitly.
- UTC, its IANA names in any case (`Etc/UTC`, `Etc/GMT`, `GMT`, `Etc/UCT`, `UCT`, `Etc/Zulu`, `Zulu`,
  `Etc/Universal`, `Universal`) and offsets (`+04:00`) format through FormatJS alone, with no time-zone data.
- Any other zone FormatJS's time-zone data does not hold, every zone where none is loaded (the `Etc/GMT±N` zones
  FormatJS holds before any is added among them), formats **split**: the
  engine's own `Intl` gives the wall-clock time in the zone and FormatJS writes it out as UTC. Where FormatJS would
  print the zone's name (`timeZoneName`, `timeStyle` `full` or `long`), the zone's offset at that time stands in its
  place, labelled as the engine's `shortOffset` labels it (`GMT+7`, `GMT-3:30`, `GMT+0`). The wall time and the
  offset follow the engine's zone rules.
- A zone neither FormatJS nor the engine knows throws `I18nError` naming the language, the `date` set and the zone,
  never FormatJS's bare `RangeError` and never UTC's wall time under another zone's name.
- A browser page gets FormatJS's golden set (`add-golden-tz`: 226,215 B of JSON, 44,405 B gzip), 247 zones, only
  through `timeZones: true`, which is off by default: pass it only when a product has an explicit requirement for
  translated zone names in add-on languages. Without it a named zone prints the engine's offset label (`GMT+7`) for
  its name. Node gets its full set (`add-all-tz`: 361,297 B of JSON), 457 zones. FormatJS formats a zone in its set
  itself, with its own names. A zone the set lacks, such as golden's `Europe/Kiev` (resolved as `Europe/Kyiv`),
  formats split.
- FormatJS resolves `Africa/Accra`, `Atlantic/Reykjavik`, `Africa/Dakar` and ten more to `Africa/Abidjan`. Both sets
  hold it from intl-datetimeformat 7.9.0; before that neither does, and `readTimeZoneData` adds it with
  `Africa/Accra`'s rules. They match ICU's from 1890 to 2037, labelled `GMT`, for all of them.
- The pinned release's zone data follows IANA 2026f, which can be newer than an engine's own. On Node 26.9.0
  (tz 2026c), `America/Winnipeg` at 2026-12-01T12:00Z formats an hour apart from FormatJS; `Africa/Casablanca` at
  2026-10-01T12:00Z and `America/Edmonton` at 2026-12-01T12:00Z agree with it. There, where FormatJS formats the zone itself, a language on the FormatJS path and
  one on the engine's own print different wall times for one instant; the engine is the stale side. Under 2026f
  `America/Havana` stays on −04:00 from 2026-11-01 to 2027-11-07, so an engine on older data, which returns it to
  −05:00 from 2026-11-01 to 2027-03-14, is an hour apart from FormatJS in that span; Node 26.9.0 is, on 2026-12-01.
- The same holds for two past days that 2026d corrected: FormatJS moves `America/Bogota` to −04:00 at
  1992-05-02T05:00Z and `Asia/Tehran` to +04:30 at 1979-05-25T20:30Z, a day before engines on older data do. An
  instant inside either day formats an hour apart on the two paths, with no error.
- 2026e corrected a past fortnight the same way: FormatJS ends `Europe/Dublin`'s 1925 summer time at
  1925-09-20T02:00Z, where engines on older data end it at 1925-10-04T02:00Z. An instant between the two formats an
  hour apart on the two paths.
- 2026f corrected Brazil's 1965 and 1966 summer time: FormatJS ends it in `America/Sao_Paulo` and the other Brazilian
  zones a day later in 1965 and an hour later in 1966 than engines on older data do (1965-04-01T02:00Z against
  1965-03-31T02:00Z, and 1966-03-01T03:00Z against 1966-03-01T02:00Z in `America/Sao_Paulo`). An instant inside
  either span formats an hour apart on the two paths.

Each runtime gets the data one way:

| Runtime | Time-zone data |
|---|---|
| Worker | None: every zone but UTC and offsets formats split. Pass the zone to `catalogFor`; a Worker's own zone is UTC. |
| Node, at build | `loadFormatData` adds the full set with the first date set it loads. |
| Browser | None by default: an island whose date set formats through FormatJS formats every named zone split, the engine's offset label (`GMT+7`) standing for its name. Only on an explicit requirement for translated zone names in add-on languages, `writeFormatData(tags, 'browser', outDir, { sets, timeZones: true })` also writes `_tz.js` (44,545 B gzip), which each module with a date set imports; count it in the page's budget entry. Formatted props need neither. |
| React Native | Import `add-golden-tz.js`, as "React Native" shows. |

## Build: language names and the match table

A language picker lists each shipped language under its own name and its name in the page's language, and offers
a visitor the language their browser asks for. A build writes both with these two functions.

- **Names.** `languageNames(page, shipped)` returns `{ names, fallback }`: every shipped tag's name in the page's
  language, and the tags named in English. A name comes from CLDR, through the build's `Intl.DisplayNames`, only when
  the page language resolves to itself (language and script, region ignored) and CLDR names the target; otherwise it
  is the registry's English `name` (CLDR's English name for a pseudo-locale), and the tag joins `fallback`, which a
  picker marks `lang="en"`. A locale without data resolves to the host's default, so the check is what keeps English
  names from being labelled as the page's. Nothing is recorded: an ICU that gains a language's data names it from
  CLDR, and one that loses it falls back to English, listed. On ICU 78.3 (CLDR 48.0), six page languages
  of tiers 0–2 have no data (`ht`, `ny`, `pap`, `ss`, `ts`, `ve`); `kmr` is read through CLDR's `ku`, which is
  Kurmanji, as `Intl` canonicalizes it. A pseudo-locale page gets the English names pseudo-localized, and no fallback.

  ```ts
  languageNames('de', ['en', 'de', 'kmr']); // { names: { en: 'Englisch', de: 'Deutsch', kmr: 'Kurdisch' }, fallback: [] }
  languageNames('ht', ['en', 'de']); // { names: { en: 'English', de: 'German' }, fallback: ['en', 'de'] }
  ```

- **The match table.** `writeMatchTable(declared)` writes, for a production shipped set, the compact string the lean
  matcher (`src/picker/match.ts`, `leanMatch(requested, table)`) reads in a browser instead of bundling `match` and
  its data, and that `offerTag` (`./routing`) reads on a server for a suggestion line it renders. `leanMatch` returns
  the declared tag `match` would, or `undefined` where `match` falls back to `en`, so an offer never fires on a
  fallback. The table holds every request the data can tell apart: each language as written,
  aliases and ISO 639-2/3 synonyms included, with the scripts and regions the registry, alias, likely-subtags and
  parent data name for it, and one script and one region standing for every script and region the data does not name.
  `src/build/picker-table.ts` documents the format. A pseudo-locale or a tag outside the registry throws.

## Build gates

`./build` checks what a build produced, so a production upload carries no catalog in its script and no
pseudo-locale. `gco-i18n bundle-inputs` and `gco-i18n pseudo-scan` (`@galanov-and-co/i18n-cli`) run them from the
command line.

- **Bundle inputs.** `bundleInputProblems(inputs, { productRoot, baseDir })` names every input a Worker script may
  not be built from: anything under the product's `i18n/`, a built catalog (`_i18n/`), Astro's content data store,
  and FormatJS locale data, which a Worker reads through `ASSETS`. `assertBundleInputs` throws on any, and on an
  empty list. The inputs come from an esbuild metafile
  (`inputsFromMetafile`, a Worker's `wrangler deploy
  --dry-run --metafile`), or, for an Astro server build, which wrangler does not bundle, from the record
  `bundleInputsPlugin({ outFile })` writes as a Vite plugin (`inputsFromRecord`).
- **Script size.** `scriptSize(outDir)` sums the gzip size of a dry run's script files, source maps left out.
  `SCRIPT_GZIP_BUDGETS` holds the defaults: 171,269 bytes for a bundled Worker, 1,234,967 for an Astro server build.
- **Pseudo-locales.** `scanFiles(dir, files)` finds a path segment named for a pseudo-locale (`en-XA/`,
  `ar-XB.json`, in any case), such a path written in a file, or `PSEUDO_SENTINEL` in any encoding a build leaves it in
  (`SENTINEL_FORMS`: UTF-8, Hermes's UTF-16, and the JavaScript and HTML escapes). It never matches accents,
  brackets or bidi marks, so real French, Vietnamese, Arabic and Hebrew pass. `uploadListFromWranglerLog` reads the
  files a `WRANGLER_LOG=debug` dry run would upload and those it ignored; `listFiles(dir)` lists a directory. Pass the
  ignored files as `scanFiles(dir, files, ignored)`: a path written in a file whose whole quoted string names one of
  them, read from the assets root with one leading `/` dropped, is not a finding (an Astro server manifest lists every
  `public/` file). For a Vite-built website, whose Build Output `cf deploy --prebuilt` uploads, `buildOutputUpload(root)`
  lists the entry Worker's assets, the ones its `.assetsignore` keeps back (`assetsIgnoreMatcher`, gitignore patterns;
  a negation is refused) and the bundle without its source maps: a cf dry run prints only a count of the assets.
- **Lean matcher parity.** `test/picker-match-parity.integration.test.ts` holds `leanMatch(requested,
  writeMatchTable(set)) ?? 'en'` equal to `match(requested, set, { mode: 'production' })` for tiers 0, 0–1, 0–2 and
  0–3, over every registry tag, a list of browser tags, preference lists, the table's whole grid and seeded random
  lists, and fails on any mismatch. The grid runs twice, the second time with its sentinels spelled as a script and
  region the data never names. It also fails when the lean matcher imports any module. It is held under 10 seconds
  in CI by trimming the random lists, never the grid.
- **Font coverage.** `readCmap(face)` reads the characters an uncompressed `.ttf` or `.otf` face maps, from the
  Unicode subtables of formats 4 and 12; a collection, a WOFF or WOFF2 file, a face with no such subtable and a
  truncated file throw `FontCmapError`, so a face it cannot read never passes as covering anything.
  `uncoveredCharacters(face, texts)` lists, as ascending code points, the characters of `texts` the face lacks,
  controls and default-ignorable characters (bidi isolates, joiners) left out. A character a face lacks is drawn by
  the platform's fallback face with its own metrics: French's U+202F, which `Intl` prints in every French number,
  comes out as a wide gap on iOS when the app's Latin face has none. create-gco-app's mobile template checks each
  bundled face against every character its languages print (`tests/font-coverage.unit.test.ts`).

## Language picker

`./picker` is the browser module behind a page's language picker. The product writes the markup and the module
binds it through data attributes, the lean attribute contract below. Beyond those hooks it reads
`navigator.languages`, the `locale` cookie, which orders the list and, with the `lang-offer` cookie, decides the
offer, and `<html lang>`, which the offer compares with. It never reads or writes a class. The match table comes from
the product's build (`writeMatchTable`, above); the module carries the matcher but not the table.

```ts
import { initLanguagePicker } from '@galanov-and-co/i18n/picker';
import { table } from './i18n/picker-table.js';

initLanguagePicker({ table });
```

Importing the entry touches no browser global; only `initLanguagePicker` does. React Native imports
`searchLanguages` from it.

### The contract

| Hook | Where | Required | What the module does with it |
|---|---|---|---|
| `data-lang-picker` | the `[popover][id]` root | yes | Binds one picker per root |
| `[popovertarget="<root id>"]` | every trigger | at least one | Sets `aria-expanded="false"` at init, syncs it on the root's `toggle` |
| `data-lang-search` | an `input`, labelled | no | Filters and ranks rows on `input`; emptied at load, on close and as the picker opens |
| `data-lang-list` | the rows' parent | yes | Its direct children are rows; each holds one `a[href][hreflang]` |
| The first `[lang][dir]` inside the row's link | the own-name element | yes | Read for the offer's `lang` and `dir` |
| `aria-current="true"` | the current row's link | yes, but no current on a pseudo-locale page | Left alone |
| `data-lang-empty` | a `role="status"` element shipped `hidden` | yes | Shown when no row matches |
| `data-lang-offer="<url prefix>"` | the suggestion line, shipped `hidden` | no | Decides and shows the offer |
| `data-lang-offer-line`, `-link`, `-close` | inside the offer; the link is an `<a>`, close a `<button>` | with the offer | Filled from the fetched strings |
| `data-lang-suggestion` | a suggestion line the server rendered whole, shown, with its `lang` and `dir` | no | Nothing: the product's script binds its close and link |

The module writes `hidden` on rows, the empty element and the offer; the order of rows, by moving them in the DOM;
`data-lang-suggested` on the rows it moves up, the chosen row among them; `aria-expanded` on triggers; focus; the
search field's value, emptied at load, on close and as the picker opens; the offer's slot text, its link's `href` and
`hreflang`, its `lang` and `dir`, `aria-busy` while it fetches, and the close button's `aria-label`; and the `locale`
and `lang-offer` cookies. Everything else is the product's markup. Without JavaScript the rows are links and the popover
is native, so the picker opens and every link works; search, ordering and the offer need the module. The module hides
with the `hidden` attribute, so a product style that sets `display` on rows, the empty element or the offer must leave
`[hidden]` hidden.

### Behaviour

- **The chosen language, then the browser languages, first.** The row whose `hreflang` equals the `locale` cookie's
  value leads. Then each of the first four `navigator.languages` is matched alone through `leanMatch`, and the
  distinct hits follow, in that order, less the chosen row; then the rest, in markup order. Every row moved up is
  marked `data-lang-suggested`, the chosen row whether or not it is a browser language. The cookie is read when the
  picker opens, so a choice stored since load, in another tab or before a Back that restored the page, leads at the
  next open. A cookie that names no row exactly (`pt-BR` with only `pt` shipped, a pseudo-locale, a percent-encoded
  value) leaves the browser languages first. Reading, focus and visual order stay the same, after a search too, and
  search ranks rows in this order. Clearing the search restores it.
- **Search.** A row's text is its link's text (own name and page-language name) and its `hreflang`. Both sides are
  lower-cased, NFD-normalized and stripped of U+0300–U+036F only, so Latin accents fold while Indic and other marks
  stay. Rows with a word starting with the query come first, then rows containing it, each group in list order; the
  rest are hidden, and with none left the empty element shows. `searchLanguages(rows, query)` is the same ranking
  over `{ tag, own, name }` rows. Keep whitespace between the two names inside the link: without it they read as one
  word, and a query for the second ranks as a substring match.
- **Keyboard.** ArrowDown and ArrowUp move through the visible links, in their on-screen order; ArrowDown from
  search reaches the first link, and ArrowUp on the first link returns to search. Home and End act on links only. A
  printable key on a link moves to search and lands in it. Escape closes the picker in one press (`preventDefault()`,
  then `hidePopover()`, since a search field would otherwise only clear).
- **Closing returns focus.** However the picker closes (Escape, a click outside, a close button), focus goes back to
  the trigger that opened it, unless the person went to another control or selected text; only Escape may scroll the
  page to the trigger. A close button needs no script: `<button popovertarget="<root id>"
  popovertargetaction="hide">` inside the root. A picker opened by script alone has no trigger to return to. A product
  that makes the page `inert` while the picker is open lifts it on `beforetoggle`, since an inert trigger takes no
  focus.
- **Closing resets the search.** However the picker closes (Escape, a click outside or a trigger), the module
  empties the search and restores every row in its first order, the chosen and browser languages first, so it
  reopens unfiltered.
  It does the same at load, over a value the browser restored into the field, and so also over text typed into a
  picker opened before the module ran, and again as the picker opens, before it shows, to read the `locale` cookie.
  No reset fires an `input` event.
- **The stored choice.** A click on a row link or the offer link writes the `locale` cookie through `localeCookie`
  (`./routing`), which a root redirect reads and which orders the list at the next open.
- **The offer.** At init, with neither a `locale` nor a `lang-offer` cookie, `leanMatch(navigator.languages,
  table)` is computed. When it names a tag whose language subtag differs from `<html lang>`'s and a row links it,
  the module fetches `<prefix>/<tag>.json` (`{ line, link, close }`, written by `gco-i18n sync`), fills the slots,
  gives the link the row's `href` and `hreflang`, copies the row's own-name `lang` and `dir` onto the offer and sets
  the close button's `aria-label`, then shows it. Variants of one language (`pt` and `pt-PT`) share one offer line,
  so none is offered between them. Close writes `lang-offer=1` for a year and hides the line. A failed fetch shows
  nothing, and most visits fetch nothing.
- **Size.** `test/picker-size.integration.test.ts` bundles the entry with esbuild (minified ESM, ES2020, browser)
  and holds it at 3,072 B gzip -9 or less, the matcher included and the table excluded.

### The suggestion line on a server

A page the server renders per request can render the suggestion line whole, so it arrives with the page and moves
nothing. `offerTag(request, { page, table, served })` from `./routing` decides it as the module does in the browser,
over the same match table, from the request: with neither a `locale` nor a `lang-offer` cookie on it, whatever their
value, it returns `leanMatch` of the `Accept-Language` tags by quality (`acceptLanguageTags`), where that tag's
language subtag differs from `page`'s and `served` holds it; otherwise `undefined`. The product reads that language's
strings (`<prefix>/<tag>.json`) and renders the line with `data-lang-suggestion` in place of `data-lang-offer`, so the
module neither decides nor fetches it again. The line's close writes `OFFER_DISMISSED_COOKIE` (`lang-offer=1` for a
year, as the module writes it) and its link `localeCookie(tag)`.

### The markup check

`checkPickerMarkup(document, { shipped, current })` in `./build` returns one problem per missing hook or attribute,
naming it, and an empty list when the markup is complete. A product's build test runs it over each built page:

- one picker root with `popover` and `id`;
- a trigger with an accessible name (`aria-label`, `aria-labelledby` or text; the check accepts no other naming)
  and no static `aria-expanded`;
- a labelled search, when present;
- rows whose `hreflang` set equals the shipped set without the pseudo-locales;
- each row's own-name element, the first `[lang][dir]` inside its link, with the row's `lang` and the registry's `dir`;
- exactly one `aria-current="true"` row, on `current`, or none on a pseudo-locale page;
- the empty element with `role="status"` and `hidden`;
- when present, the offer's URL prefix, its slots, its link `<a>`, its close `<button>`, and `hidden`;
- when present, a server-rendered `[data-lang-suggestion]`: shown, with no `data-lang-offer`, its `lang` a shipped
  language and its `dir` the registry's, its line and `<a>` link written, the link's `href` set and its `hreflang`
  the line's `lang`, and its close `<button>` with an `aria-label`.

Its `document` is typed by the members it reads (`MarkupDocument`), so any parser's document works and `./build`
needs no DOM library.

## The capability probe

React Native's Hermes engine implements `Intl` in part: `Collator` is complete, `DateTimeFormat` and
`NumberFormat` delegate to the platform's own ICU (so iOS and Android disagree), and `PluralRules`,
`RelativeTimeFormat` and `ListFormat` are absent entirely.

Call the probe on React Native only. A web page or a Worker formats a set its engine lacks through the
FormatJS classes `registerFormatData` holds (see "Format data a runtime lacks"), which the probe cannot
see.

```ts
import { assertIntlCapabilities, detectIntlCapabilities } from '@galanov-and-co/i18n';

assertIntlCapabilities([locale]); // throws IntlCapabilityError, naming what is missing
detectIntlCapabilities([locale]); // the same information, without throwing
```

Passing a locale checks its **locale data** as well as the constructors — the
polyfill-installed-but-locale-data-forgotten case, which a `typeof Intl.ListFormat` check misses
entirely. It never degrades silently: a wrong date in a locale nobody on the team reads is invisible
until a user reports it.

`PluralRules` is checked at the language's own tag and at the locale its numbers and relative times format
as (`ru` for `kbd`), whose rules FormatJS selects the plural form by inside both. An `intl-data.ts` that
names only the language's own plural file is refused with `PluralRules:ru`; `gco-i18n sync` rewrites it.

`DateTimeFormat`, `NumberFormat`, `RelativeTimeFormat` and `ListFormat` are each checked at the locale
that formats their set, `resolveFormatLocale(locale, set)`. For example, `ace`'s dates format as `id`, so
`id`'s date data is what `ace` needs, and a miss is named `DateTimeFormat:id`.

Two checks are constructor-only:

- `Intl.Collator` must exist, but its locale data is never checked. About half the registry has no
  collation of its own (`ba`, `mi`, …), reports none, and `createComparator` sorts it in root order.
- `Intl.PluralRules` data is not checked for a `plurals: other` language (`ba`, `mi`, `zgh`, …). It
  pluralizes through `getPluralRules`'s fixed `other` rule, and FormatJS ships no data for it.

## React Native

The app's root layout imports the `./react-native` entry, through its `./polyfill/react-native` alias, **first**,
before any module that constructs an `Intl` object, then FormatJS's time-zone data:

```ts
// src/app/_layout.tsx
import '@galanov-and-co/i18n/polyfill/react-native';
import '@formatjs/intl-datetimeformat/add-golden-tz.js';
```

The root layout imports no locale data. `gco-i18n sync` writes `src/utils/i18n/intl-data.ts`, whose
`loadIntlData(locale)` registers that one language's FormatJS `locale-data` files, as `mobileLocaleData`
lists them (see "Which data file a locale reads"). The app calls it when a language becomes
active, then asserts that one tag:

```ts
import { assertIntlCapabilities, toLocaleTag } from '@galanov-and-co/i18n';

import { loadIntlData } from './intl-data';
import type { Locale } from './locales';

export function activate(locale: Locale): void {
  loadIntlData(locale);
  assertIntlCapabilities([toLocaleTag(locale)]);
}
```

A language the person switches to later is registered by the same call at the switch. create-gco-app's mobile
component is wired this way (`src/app/_layout.tsx`, `src/utils/i18n/provider.tsx`).

The entry installs the seven `@formatjs` polyfills in dependency order, forcing each one over
Hermes's partial native implementation so iOS and Android agree. The order and the reasoning are
documented in `src/react-native/index.ts`. `./polyfill/react-native` is an alias of `./react-native`: both resolve to
the same module.

Dates are the one exception. FormatJS prints every calendar as the Gregorian, so a language whose date locale
`DATE_CALENDARS` names (th Buddhist, fa and ps Persian; azb's dates are fa's) formats its dates through Hermes's own
`Intl.DateTimeFormat`, which the entry keeps before the force import replaces the global. `formatDate`,
`formatDateToParts` and `getDateTimeFormat` build it with the calendar as a `-u-ca-` key (`th-u-ca-buddhist`): Android
prints the Gregorian calendar whatever the language, and API 24 misreads the `calendar` option. A caller's own
`calendar` takes the key's place, so `calendar: 'gregory'` prints th's dates in the Gregorian calendar. A regional tag
takes its region's first calendar in CLDR (`DATE_CALENDAR_REGIONS`) where CLDR has it as a regional locale
(`DATE_CALENDAR_LOCALES`), and its language's otherwise, as an engine's own `Intl` (web, Node) resolves it: `fa-AF` the
Persian, `th-IR` the Buddhist, and `ps-PK`, whose region prefers the Gregorian, formats through FormatJS. So does a
locale Hermes does not claim, in the Gregorian calendar, as before. Where the kept class has no `formatRange` or
`formatRangeToParts`, a range is built from its two ends' parts, joined by ` – `. A direct `new Intl.DateTimeFormat()`
gets FormatJS's class and the Gregorian calendar.

On that path the strings are the platform's own. iOS and Android each print from their ICU, and Android follows the
device's ICU, so wording differs between platforms and Android versions (th's short time is `22 นาฬิกา 57 นาที` on
iOS and `22:57` on Android). Android's `formatDateToParts` labels fa's and ps's year `yearName`, not `year`, so read
the year as either type. `resolvedOptions().locale` returns the tag the formatter was built for (`th-u-ca-buddhist`).
An option Hermes rejects throws Hermes's `RangeError`; only a zone it rejects falls back (below).

A date formatted without `timeZone` takes the device's zone, in every language; FormatJS's own default is UTC. A
passed zone the golden data lacks formats through FormatJS as UTC, with Hermes's wall-clock time and offset label. A
passed zone Hermes rejects, as a device whose zone data is older than the zone does, formats through FormatJS with the
zone as given, as before, and throws FormatJS's `RangeError` where FormatJS lacks it too. With the golden data
loaded, FormatJS lacks every zone outside it, so such a zone always throws.

The device's zone is read once and cached with the formatters. A zone change while the app runs (travel) takes effect
after `clearFormatterCaches()`; nothing in create-gco-app's mobile component clears it on a return to the
foreground. In jest, where the template's tests import the polyfill, a date without `timeZone` takes the host's
zone, not UTC: a product test that asserts a date passes `timeZone`.

`Intl.PluralRules` resolves a locale by lookup unless a caller passes `localeMatcher`: the minimized tag, then the
tag, each cut back one subtag at a time. FormatJS's default best fit can pick another loaded language's rules
(`uz-Cyrl` beside `ru` took Russian's). A tag therefore needs the plural file on that path: `uz.js` for `uz-Cyrl`,
`sr.js` for `sr-Latn`, `pt-PT.js` for `pt-Latn-PT`. create-gco-app and i18n-cli import exactly that file. V8's ICU
does not minimize first: Node and Chrome resolve `pt-Latn-PT` to `pt`, where 0 selects `one`; on React Native it takes
`pt-PT`'s rules, where 0 selects `other`.

A tag with no plural file on that path takes the rules of the device's default locale where that locale's plural
file is loaded, as ECMA-402's default locale and the engines do, and otherwise CLDR root's rules, `other` for every
count, which the entry registers as FormatJS's default locale. FormatJS has no file for a language without CLDR plural rules (`ba`), and its
`RelativeTimeFormat` and `NumberFormat` select a plural form through `Intl.PluralRules`: without a default they throw
in an app started cold in such a language. They build that `Intl.PluralRules` with the locale they format as, so a
language whose numbers or relative times format as another's (`kbd` as `ru`) needs that locale's plural file too;
i18n-cli's generated loader requires it.

A currency the language's number data lists without a name prints as its ISO code under `currencyDisplay: 'name'`
(`3.00 USD` in `haw`), as ICU prints it; FormatJS alone prints an empty name. `registerFormatData` gives a FormatJS
`NumberFormat` the same fallback in a Worker, a browser page module and a Node build.

A compact pattern without a digit placeholder prints alone, as ICU prints it: CLDR's Italian pattern for one thousand
in long compact notation is the word `mille`, so
`formatNumber(1000, 'it', { notation: 'compact', compactDisplay: 'long' })` prints `mille`, `-mille` for -1000, and
with `style: 'unit', unit: 'kilometer'` `mille km` (`mille chilometri` under `unitDisplay: 'long'`). The entry (and
`registerFormatData`, for a language whose numbers a web engine routes through FormatJS) gives each such pattern of
any language a placeholder and marks its word, and `formatNumber`, `formatCurrency` and the formatter
`getNumberFormat` returns (`format`, `formatToParts`, `formatRange`, `formatRangeToParts`) drop the number before a
marked word. A direct `Intl.NumberFormat` call on React Native prints the number, a space, an invisible word joiner
(U+2060) and the word, which reads `1 mille`. Compact percent keeps its percent sign, `mille%`, as ICU prints it
([#797](https://github.com/galanov-and-co/gco-devkit/issues/797)). Long compact currency with a symbol or code
prints the short pattern, as ICU does: `getNumberFormat` builds a FormatJS formatter asked for
`compactDisplay: 'long'` with `'short'`, and its `resolvedOptions()` still reports `long`. In other options and
languages, compact currency on the FormatJS path can still print otherwise than ICU. No call throws in any registry language loaded alone, over the option shapes
`test/format-data/option-sweep.ts` lists (`option-sweep.engines.test.ts`, in `pnpm test:engines`).

The same entry repairs FormatJS's plural operand. FormatJS rounds the count in standard notation whatever the
instance's (measured at 7.1.0), so without the repair `en` ordinal selects `one` for 1000.5 in compact notation (ICU
reads 1K as 1000) and `es` `other` for 0.0015 in scientific notation, where ICU selects `many` (1.5E-3). Every
locale's rule, imported before or after the entry, gets the count as FormatJS's `NumberFormat` rounds it in that tag's
language, under the instance's digit options and notation, with the compact or scientific exponent beside it. Until
that language's number data is loaded, the rule gets FormatJS's string as before. intl-pluralrules 7.1.0 follows CLDR
49, so it selects otherwise than Node's ICU (CLDR 48 on Node 26.9.0) where the rules changed: `es` ordinal selects `one`
where n mod 10 is 1 or 3 but n mod 100 is not 11, `af` ordinal `few` where n mod 100 is 2 to 19, `bg` ordinal `one`,
`two` and `few` where n mod 10 is 1 to 4 but n mod 100 is not 11 to 14, and `vi` cardinal `one` from 0 to 1, where ICU
selects `other`. One upstream defect remains: FormatJS's `fr` and `pt` rules test `one` (an integer part of 0 or 1)
before `many` (an exponent outside 0 to 5), so a count under 1 in scientific or engineering notation selects `one` where
ICU selects `many` (`fr`'s 0.5 is 5E-1). The samples are listed in
`test/format-data/react-native-plural-fractions.integration.test.ts`. Tracked as galanov-and-co/gco-devkit#1371.

Locale data is **not** imported by that entry, and cannot be: which locales exist is a property of the
consuming project, and a static list here would either ship every locale's data in every bundle or
silently ship the wrong one. The assertion above is what turns that split into a failure when that
language becomes active, instead of a wrong number on a screen.

## Routing

`./routing` answers a frontend's root: the redirect from `/` (or a component root such as `/marketing/`) to the
reader's language, as `portfolio/rules/i18n.md` §8 sets it. A frontend imports it rather than keeping a copy, so a
fix here reaches each one at its next dependency update. It imports neither Node nor React and reads no `document` or
`window`: the same module runs as a static frontend's Worker entry and inside an SSR middleware.

```ts
// src/locale-router.ts, the static frontend's Worker entry: a default export only, since workerd refuses a
// named export that is not a handler on an entry module.
import { createLocaleRouter } from '@galanov-and-co/i18n/routing';

export default createLocaleRouter({ locales: USER_FACING_LOCALES, componentRoot: '/marketing/' });
```

```ts
// An SSR middleware: undefined for any path but the root.
import { localeRedirect } from '@galanov-and-co/i18n/routing';

const redirect = localeRedirect(request, { locales: USER_FACING_LOCALES, componentRoot: '/' });
```

- **The order.** The stored choice, the cookie `LOCALE_COOKIE_NAME` (`locale`, read by `cookieValue`), comes
  first; then `Accept-Language`, by quality and then position (`acceptLanguageTags`). Wildcards and `q=0` are
  dropped, and so is a range whose weight is not an RFC 9110 `qvalue` (`q=0x1`, `q=1.5`, `q = 0.5`); `Q=`
  counts as `q=`. Both parsers take a header that is `null` (`Headers.get`) or `undefined` (Hono's
  `c.req.header()`). The tags go through the registry matcher over `locales` in `production` mode; nothing
  matched is `en`.
- **Pseudo-locales.** A tag whose region is a pseudo-locale's (`XA`, `XB`) is dropped from the cookie and the
  header before matching, so `ar-XB` never reaches `ar`, however it is spelt: `isPseudoRequest` (`./registry`)
  reads the tag as the matcher does. Pass `locales` as the user-facing languages only.
- **The root.** `componentRoot` is leading- and trailing-slashed; `isComponentRoot` also matches a request
  pathname without the trailing slash (`/marketing` for `/marketing/`). A deep link such as
  `/marketing/de/about/` is not redirected: `localeRedirect` returns `undefined` and `createLocaleRouter`'s
  handler serves it from `env.ASSETS`.
- **The response.** A `302` to `<componentRoot><locale>/` with the request's query string kept,
  `Cache-Control: no-store` and `Vary: Accept-Language, Cookie`.
- **The cookie.** A language switcher stores the reader's choice with
  `document.cookie = localeCookie(locale)`: the value percent-encoded under `LOCALE_COOKIE_NAME`, `Path=/`
  (the root is where it is read, above every frontend's base), `Max-Age` of `LOCALE_COOKIE_MAX_AGE_SECONDS`
  (a year) and `SameSite=Lax`. The writer and `localeRedirect` take the name from one module, so they cannot
  drift. It is a module of its own: a browser island importing the writer carries neither the router nor the
  registry (145 B minified).

## The language registry

`registry/languages.yaml` is the source: the 191 languages (code, names, tier, script, direction, `plurals`,
`format_locale`, `cldr`, per-engine `capabilities`, GlotLID seed label, the GlotLID labels its own text carries
(`glotlid_accepted`, read as `glotlidAccepted`; the seed alone when absent; written only where `lid` is on), `lid`),
the pseudo-locales `en-XA` and `ar-XB`, the `excluded` codes with their reasons, and the engine builds the
capabilities were `probed` on. A code is a language or excluded, never both. `excluded` holds three kinds of entry,
each with its `reason`, its `evidence` and when it was `ruled` (a date, or `pre-2026-09-27` on an entry ruled
before that day): the research's holds (a language that failed one
of its gates, such as machine-translation coverage, CLDR data, online writing or a single orthography), the
languages a redundancy review found to have readers who already read another language at native level, and the
languages that failed language qualification in the drill (`tools/i18n-cli/drill/README.md`). A qualification
entry's `reason` gives its Tier, the drill's cause and the figures of a Claude-only sample of 40 units; for a
language the drill's re-review on Claude failed, the re-review's cause beside the full drill's figures and the
sample's; for kbp, which passed the drill and failed in the scaffold template's translation run, that run's cause
beside the drill's figures. `lid` is the language-ID switch: `off` where under 80% of the language's native passages
were labelled as itself or a drift language led. `translate` labels the translations of a Tier 2–3 language whose
`lid` is `on`, and of no other: never a Tier 0–1 language's, and never an `off` language's.
Runtime code never parses it: `pnpm registry:build` compiles it to `src/registry/data.generated.ts` (everything,
for `./registry`) and `src/registry/format.generated.ts` (the proxies and `plurals: other` set the `.`
formatters read). `pnpm registry:check` fails when either is stale, and so does `pnpm test`.
Both carry data derived from Unicode CLDR through the `cldr-core` devDependency, so the package ships
Unicode's licence as `LICENSE-UNICODE`.

```ts
import { LANGUAGES, match, resolveSets } from '@galanov-and-co/i18n/registry';

match(['zh-TW', 'en'], ['en', 'zh-Hans', 'zh-Hant'], { mode: 'production' }); // 'zh-Hant'
resolveSets(spec, { mode: 'staging' }).components['web']?.shipped; // the component's languages, en-XA and ar-XB included
```

**The matcher.** `match(requested, declared, { mode })` returns one of the declared tags, or `en`, by the
four steps below, in order. Maximizing uses a generated likely-subtags table, the same in every runtime.

0. **Normalize.** Every tag, requested, declared or chain entry, goes through the same alias tables (`no → nb`,
   the `ku ↔ kmr` reversal, and so on) and is maximized. Compare **locales**, never spellings: language, script,
   region after maximization. So zh-HK is zh-Hant-HK, pt-BR is pt as default content, and nn's parent `no`
   becomes `nb`.
1. **Pass 1, same language, in the user's order.** For each requested tag in order, consider only declared locales
   with the same language **and** the same script. A script-less request takes the registry's one script for its
   language; there is no any-script fallback. Among those, pick by: exact region; else the nearest
   on CLDR's parent chain, walked as locales (explicit `parentLocales` entry first, then truncation, `root`
   excluded); else declared order. The first requested tag with any candidate wins.
2. **Pass 2, cross-language, only when pass 1 found nothing for every requested tag.** Go through the requests
   again in order, following each one's CLDR parent chain into another language (hi-Latn → en-IN, ht → fr),
   declared-order ties. A stated preference always beats an inferred parent.
3. **Default:** `en`.

Three details complete those steps:

- Step 1's registry script is given in step 0 to every script-less tag, declared and chain entries too, not to
  requests alone: otherwise a request for `kk-CN` (read as `kk-Cyrl-CN`) would miss a declared `kk-CN` (likely
  `kk-Arab-CN`).
- Step 2 takes only chain entries in another language, so `ku-Arab` (`kmr-Arab`) does not cut to `kmr`, which
  step 1 refused for its script.
- A parentLocales entry is looked up as a locale: a chain entry `pt-Latn-AO` finds CLDR's `pt-AO`.

Step 0 maximizes with the generated likely-subtags table. Where the registry reverses a CLDR alias, the table
carries CLDR's entries under the registry's code: CLDR's `ku` = `ku-Latn-TR` becomes `kmr` = `kmr-Latn-TR`, so
`kmr` against `['kmr-DE', 'kmr-TR']` takes `kmr-TR`.

So `zh-TW` takes `zh-Hant`, `pa-PK` takes `pa` (the registry holds Punjabi in Gurmukhi alone), `sr` never takes
`sr-Latn`, a device's bare `mni` takes `mni-Mtei`, `pt-AO` takes `pt-PT` then `pt`, `zh-MO` takes `zh-HK`, `pt-US`
takes `pt-BR` over `pt-PT`, and `['hi-Latn', 'fr']` takes `fr` before `hi-Latn`'s parent `en-IN`. Pseudo-locales match only their exact tag,
in pass 1, and only outside `production`.

In `production` the matcher reads a request for a pseudo-locale as its language: `ar-XB` takes `ar`. A caller that
resolves what a person sent (a cookie, `Accept-Language`, a deep link) drops such a request first.
`isPseudoRequest(tag)` is that test: the tag's region, as the matcher parses it, is `XA` or `XB`. So it holds for
`AR-xb`, ` ar-XB `, `ar-Arab-XB`, `ar-XB-u-nu-latn` and `fr-XA`, and not for `ar-EG`, `ar-x-xb`, or a tag the
matcher skips as malformed (`ar_XB`).

**Picker rows.** `pickerRows({ page, shipped, t, hrefFor? })` returns the rows a language picker draws on one page,
from the page's `t` over a built catalog that holds `language.<tag>` for each shipped tag, and `language.fallback`,
the space-separated tags named in English. Pseudo-locales are dropped. Each row is
`{ tag, own, name, nameLang?, dir, href?, current }`: `own` is the registry's `nativeName`, `name` the page-language
name, `nameLang` is `'en'` where that name is the English fallback, `dir` the language's direction, `href` is
`hrefFor(tag)` when `hrefFor` is given, and `current` marks the page's language, so no row on a pseudo-locale page.
Rows are ordered by `own` under the root collation, the same on every page. A tag outside the registry throws, and
a name the catalog lacks throws as `t` does.

**The spec.** `resolveSets(spec, { mode })` validates `.gco.spec.json`'s `i18n` (`defaultLocale` must be
`en`; `maxTier`; `omit`, each a registry language inside the tier set and never `en`; `index.maxTier`;
`keep`) and each component's `i18n` (`maxTier`, `add` from inside the product set), refuses unknown
fields and excluded codes with every problem at once (`I18nSpecError`), and returns per component the
shipped, indexed and product sets. A worker always gets the product set; its `i18n` is `true`, which opts
it in to i18n (`gco-i18n` skips a worker without it), or absent, and any other value is refused. Outside `production` the
pseudo-locales are added to every shipped set, never to an indexed or product set.

**Re-probing the engines.** A capability is `true` where the engine claims the language for that API
(`supportedLocalesOf`, `lookup`), prints CLDR's data for it, and prints the same under a second default
locale, judged by `scripts/probe/`. A set the engine does not claim is `false` (verdict `hostDefault`)
whatever it printed: the engine formats it with its default locale, which follows the host. A claimed set
whose output differs between the two runs is `hostDefault` too: Node, workerd and each browser are probed
under the host's default and under `ar-EG` (WebKit reports it as `ar`), with a currency, percent, compact,
unit, short date, long time-zone name, relative day and list sample compared between the two runs only. `formatDataSets` lists
a `false` set, so it formats through FormatJS. A claimed number, date, relative-time or list set must also print
what the pinned FormatJS prints on the same samples (`U+202F` folded as for CLDR), else it is `mismatch`: FormatJS
carries CLDR 49 and the engines CLDR 48, so a set where the two differ formats through FormatJS in that engine, and a
page's server render, its static twin and its islands print one CLDR release.
FormatJS prints every calendar as the Gregorian, so a date set whose date locale `DATE_CALENDARS` names is judged
against CLDR alone and keeps the engine's own dates: `registry:build` writes it into `src/registry/format.generated.ts`
from cldr-core's `calendarPreferenceData`, each language's date locale (its `format_locale` where its date set is
missing, else its code) mapped to the `-u-ca-` value of its region's first calendar where that is not `gregorian` (fa
and ps `persian`, th `buddhist`; azb's dates are fa's).
The region is the tag's own, else its likely-subtags entry's (the full tag's, then its language's), else none. The
build stops when the cldr-core releases it reads disagree. ps's dates differ by surface: its static pages print the
Persian calendar, while workerd, which has no ps dates, and the browsers print FormatJS's Gregorian.
`test/format-data/formatjs-sets.json` pins, per registry language, the sets the browser module, the Worker's file
and the Node build load FormatJS data for; `formatjs-sets.integration.test.ts` fails on any change, naming the
language, the runtime and the set. `registry/probe/<engine>.json` holds the verdicts, the
claims, both default locales and the sets that moved; `registry/probe/cldr.json` the CLDR it judged
against, so the tests need no cldr-json.

Plural rules are not a format-data set. Where the engine does not claim a `plurals: cldr` language,
`pluralRuleFor` selects with the language's plural locale (`PLURAL_LOCALES`: `ha` for `ny`, `sat` for
`iu`, `id` for `tpi`): a registry language whose CLDR plural rules are the language's own, cardinal,
ordinal and range, in the pinned CLDR 48 and in CLDR 49, which macOS WebKit ships, and are usable, by the
committed verdicts, in every probed engine; of several, the one of the lowest registry tier, then the first by
code. `registry:build` derives it from `cldr-core` and `cldr-core-49` and `registry/probe/`; an engine that claims the language selects with its own tag. A language with no such locale
fails the registry tests unless `test/registry/plural-exceptions.ts` pins it with its tracking issue: it pins
none today.

Message plurals select through `pluralRuleFor`, so in every probed engine they do not follow the engine's
default locale; an engine outside the probe that claims neither the language nor its plural locale selects
with its default locale's rule. Two things inside FormatJS follow the default in a probed engine too, for a
language it does not claim: FormatJS's `RelativeTimeFormat` and
`NumberFormat` build their inner `Intl.PluralRules` and `Intl.NumberFormat` from the engine's own `Intl`
with the language's tag. So the plural form inside a relative time or a spelled-out currency name, and the grouping
and decimal separators of the number inside a relative time, are the default locale's there. Tracked as galanov-and-co/gco-devkit#786.

The Hermes columns are measured in an app. `scripts/probe/hermes-app.ts` drives a development build of an app
scaffolded from create-gco-app's mobile component with every registry language, on an iOS simulator and an Android
emulator, through Metro's inspector. For each language it keeps the language as the person's choice and reloads
the app: a new JavaScript runtime in the running process, not a process started cold. That runtime holds what the
`./react-native` entry and the generated loader register for that language alone, and the probe for that language
runs there; each platform is run under two device languages, the second `ar-EG`. A run appends each language's
answer to `<out>.part` and a run started again with that file present continues from it, so one run file may hold
answers from more than one start of the driver. FormatJS is forced for every set but `Intl.Collator`, which is Hermes's own and the one set that
can follow the device. Dates are the exception the `./react-native` entry makes after the probe: the probe judges
FormatJS's date set, and a language in `DATE_CALENDARS` formats its dates through Hermes's class, recorded below. A FormatJS class claims the locales whose data is registered. So a set the language formats
as another locale (`format_locale`) is `hostDefault` there, since the data registered is that locale's, and so
are the plural rules of a `plurals: other` language, which has none to register. Hermes is held to its build, as
WebKit is: `test/registry/hermes-records.integration.test.ts` fails while a Hermes record names another Hermes
release than the one create-gco-app's `react-native` ships, so a bump that moves Hermes is red until it is re-probed.
A FormatJS update alone needs no re-probe; one is worth doing when `registry-probe.ts run formatjs` gives different
verdicts for the old and the new releases. The same test holds "Hermes verdicts probed on" above to the records'
`formatjs`.

The driver reads the app's modules by path (`src/utils/i18n/storage.ts`, `resolve.ts`, `provider.tsx`, `mode.ts`
and `intl-data.ts`), so it follows create-gco-app's mobile component: a module moved there moves in the driver.
Each Hermes record's `build` names what it was measured on, the Hermes build and the app id, and `measuredAt` is
when the later of its two device runs ended; `formatjs` holds the releases installed in the app, which `run` reads from
`--formatjs`. The committed records are a QA app scaffolded for the probe, run as
a development build against Metro (`"Debugger Enabled": true`), not a release build of a product: the
`"Build": "Release"` in `build` is how the Hermes VM itself was compiled.

`he`'s list is `own` in both Hermes records. Every engine is judged by what ICU prints, and intl-listformat writes
Hebrew's `ו` as `ו-` before an item that is not Hebrew (`A, B ו-C`), as ICU does, from intl-listformat 8.4.0.

`registry/probe/hermes-calendars.json` holds the package's own dates in the app, per platform: `formatDate` and
`formatDateToParts` of each language whose date locale `DATE_CALENDARS` names, under two option sets at one instant.
`hermes-app.ts calendars <ios|android>` writes that platform's samples, run in the scaffold's development build
against Metro, each language in a runtime the app started in it (stored and reloaded as `run` does), and writes nothing, exiting non-zero, when a sample's year is not the calendar's year as Node prints
it. `test/registry/hermes-records.integration.test.ts` fails when a language prints another year, when a language in
`DATE_CALENDARS` has no samples, and when any Hermes record names another Hermes release than the
`HERMES_VERSION_NAME` of create-gco-app's `react-native`: an Expo or React Native bump that moves Hermes is red until
both re-probes run.

Off a device, `test/registry/probe.integration.test.ts` covers the driver's argument reading, the reading of a
`.part` file, the assembly of a run from its answers, the judging of two runs and the judging of a calendars run.
It also runs the calendars expression in a `node:vm` realm with a stand-in for Metro's module table: the date
module's lookup and the started-language check. Only a device run exercises the inspector connection, the reload and
its wait, and the other expressions evaluated in the app.

The engine builds are pinned in `probe-engines/` (Playwright and workerd), a workspace of its own so
gco-devkit's install never downloads them. Renovate moves them in a pull request of their own, `i18n probe engines`,
which stays red until the engines are re-probed on its branch. CI's `i18n registry engines` workflow runs `pnpm test:engines`
when `packages/i18n/` changes:

- workerd, Chromium and Gecko are re-probed, started under their default locale, a German one and a Czech
  one, each judged against a run under `ar-EG`, and fail when one prints other than its committed
  verdicts.
- WebKit is held to its build: the test fails when Playwright's WebKit is no longer the build
  `registry/probe/webkit.json` names, version and Playwright browser revision both
  (`webkit 27.2 (playwright webkit v2405)`); Playwright ships new WebKit builds under an unchanged
  version. WebKit's verdicts come from macOS, the WebKit Safari users run.
  Playwright's Linux WebKit is another port that prints differently, so re-probe WebKit on macOS only.
- In WebKit and Firefox, every `plurals: cldr` language the engine does not claim selects, under Russian,
  French and Japanese browser default locales, the category Node selects for the language itself.

When a pin moves or an engine build changes, re-probe the engines that moved and give `write` their results; every other
engine keeps its committed record:

```bash
pnpm -C probe-engines install --frozen-lockfile
pnpm -C probe-engines exec playwright install chromium webkit firefox
E="$PWD/probe-engines/node_modules"
# cldr-json 48.0.0 (cldr-core, cldr-numbers-full, cldr-dates-full, cldr-misc-full), unpacked into $CLDR
node scripts/registry-probe.ts run node --cldr "$CLDR" --out node.json
node scripts/registry-probe.ts run workerd --cldr "$CLDR" --out workerd.json --workerd "$E/.bin/workerd" --compat <date>
node scripts/registry-probe.ts run chromium --cldr "$CLDR" --out chromium.json --playwright "$E"
node scripts/registry-probe.ts run webkit --cldr "$CLDR" --out webkit.json --playwright "$E"   # on macOS only
# … gecko
# Hermes, when the app's Hermes moves, on a simulator and an emulator, the app running against Metro, once per device language:
node scripts/probe/hermes-app.ts run ios --app <app id> --cldr "$CLDR" --formatjs <app's node_modules> --out ios-1.json   # … ios-2, android-1, android-2
node scripts/probe/hermes-app.ts judge --cldr "$CLDR" --out hermes-ios.json ios-1.json ios-2.json   # … hermes-android
node scripts/registry-probe.ts write --cldr "$CLDR" workerd.json chromium.json webkit.json gecko.json   # the engines re-probed
node scripts/probe/hermes-app.ts calendars ios --app <app id>   # … android, on the API 24 emulator
# A Debug build on the default API 24 AVD dies with OutOfMemoryError (heap growth limit 48m). Emulator only:
# AVD hw.ramSize=4096 and vm.heapSize=576, then
adb root && adb shell 'setprop dalvik.vm.heapgrowthlimit 256m; setprop dalvik.vm.heapsize 576m; stop; start'
pnpm registry:build
pnpm test:engines   # the live check CI runs
```

## Development

```bash
pnpm quality:local   # lint:tsc, build, test
```

Unit tests live beside their sources as `*.unit.test.ts`. `tsconfig.json` covers them so the
`@ts-expect-error` assertions in `src/shared/explicit-locale.unit.test.ts` are type-checked;
`tsconfig.build.json` excludes them from `dist/`. `tsconfig.json` names no ambient types, but `./build`
references Node's, so they reach the whole compile and a Node global in runtime code type-checks. The
import-boundary test is what refuses one outside `./build` (see [Entry points](#entry-points)).

The package-level tests live in `test/`, type-checked by `test/tsconfig.json` with Node's types:

- `import-boundary.integration.test.ts` holds each entry point to its runtime (see
  [Entry points](#entry-points)), with a self-check over `test/fixtures/boundary/`.
- `registry/` holds the registry to its sources: the generated modules to the YAML, `capabilities` to
  the committed verdicts both ways and the `node` column to this Node probed live, under its default
  locale and under `LC_ALL=de_DE.UTF-8` and `cs_CZ.UTF-8`, `cldr` and `plurals`
  to CLDR, and every data set of every language resolving in every engine (an engine gap for a set CLDR
  has is printed, not refused). `probe.integration.test.ts` holds the probe's controls: a fake engine
  claiming every language while printing root's or English data is never judged usable.
- `registry/registry.engines.test.ts`, run by `pnpm test:engines` and not by `pnpm test`, re-probes
  workerd, Chromium and Gecko from `probe-engines/` against their committed verdicts, under their default
  locale, a German one and a Czech one, checks that
  Playwright's WebKit is the build `webkit.json` names, and formats `ny`'s and `iu`'s dates inside
  workerd.
- `correctness/` holds the message runtime's correctness suite (`suite.ts`), which imports only the runtime
  and returns each case's actual and expected output, with the expected output from the engine's own `Intl`
  at the locale the registry resolves each data set to. `plan.ts` builds its plan per engine from the
  registry and lists the languages it skips where the engine lacks the data. It runs in Node
  (`correctness.integration.test.ts`) and in workerd (`correctness.workers.test.ts`, @cloudflare/vitest-plugin),
  both in `pnpm test`, and in Chromium, and the probed workerd build, with an `alt` and an `aria-label`
  read back from the DOM in Chromium, WebKit and Gecko (`correctness.engines.test.ts`, `pnpm test:engines`).
  On Hermes it runs in a scratch React Native app, bundled with esbuild.
- `workers/catalog-for.workers.test.ts` runs `catalogFor` inside workerd against a real `ASSETS` binding
  (`workers/wrangler.jsonc`, `workers/assets/`) and counts the reads that reach it.
- `workers/bundle.integration.test.ts` bundles a fixture Worker on `./workers` with `wrangler deploy --dry-run` and
  reads the metafile: the four FormatJS classes are among its inputs, and no FormatJS locale data.
- `consumer-smoke.integration.test.ts` packs the package, installs the tarball into a throwaway
  project, and imports every entry point in the table above under Node ESM, through esbuild and
  through the TypeScript resolver (`nodenext` and `bundler`). It packs with scripts off and first
  checks that `dist/` is what the current sources compile to, so run `pnpm build` before a bare
  `vitest run`; `quality:local` does.

`src/picker/` is its own TypeScript project (`src/picker/tsconfig.json`, with the DOM library), excluded from the
root one, so no other entry point, the Worker code included, can reach a DOM global. `build` compiles it after the
root build, from `src/picker/tsconfig.build.json`. Its unit tests run under jsdom.

`lint:tsc` type-checks every project.

`test` runs `lint:tsc` itself — `pnpm lint:tsc && vitest run` — rather than relying on a `pretest`
hook, and that is deliberate twice over.

The type-check has to be inside `test` at all because devkit CI runs only each package's `build`
(through `prepare` at install) and `test` scripts (`.github/workflows/devkit-ci.yml`), never `lint:tsc`, and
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
