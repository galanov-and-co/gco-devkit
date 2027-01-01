# @galanov-and-co/i18n-cli

`gco-i18n` keeps a product's locale files in step with `.gco.spec.json`, translates them, and checks the
translations. It reads the `i18n` block of the `maxTier` shape (`@galanov-and-co/i18n`'s registry) and the product
catalog in `i18n/`.

```
gco-i18n sync [--component <name>]…
                                 write every locale surface and the copies of the "translate": false texts;
                                 a second run writes nothing.
                                 --component: the named components' surfaces only
gco-i18n check [--json] [--base <ref> [--message-file <f>]] [--class <name>]
                                 every check class (scope shrink only with --base), or one;
                                 never calls a model
gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>
                   [--only <tag,…>] [--retry-disputed] [--keys <key,…> [--note <text>]] | [--redo <tag,…>]
                   [--category <row>] [--issues-dry-run]
                                 fill every catalog with model translations, reviewed
gco-i18n translate --max-calls 0 [--only <tag,…>] …
                                 the same without a model: what a copy or a transform writes
gco-i18n preflight [--json]      the shared preflight alone (gco-doctor runs it)
gco-i18n lock import --from <lock> [--into <lock>]
                                 merge one lock's translations into another
gco-i18n bundle-inputs (--metafile <f> | --record <f>) [--base-dir <dir>] [--outdir <dir> [--max-gzip <bytes>]]
                                 what a Worker script was built from, and its gzip size
gco-i18n pseudo-scan [--wrangler-log <f> [--no-assets]] [--upload-form <f>] [--dir <dir>]…
gco-i18n pseudo-scan --build-output <dir> [--dir <dir>]…
                                 (--no-assets requires --wrangler-log and --upload-form)
                                 a pseudo-locale path or text in an upload or an export
        --root <dir>             the product root (default: the current directory)
gco-i18n [<command>] --help      the usage, the command's own where it has one (also -h); runs nothing
gco-i18n --version               the installed version
```

Exit 0: nothing to report. Exit 1: problems, printed to stderr (or as `{ "problems": [...] }` on stdout with
`--json`). Exit 2: a usage error, a lock `lock import` cannot find, a [build gate](#build-gates) that could not
check anything, or scope shrink refusing to judge: a `--base` that is not a commit, or a shallow history
([Scope shrink in CI](#scope-shrink-in-ci)). `translate`'s codes are under [`translate`](#translate). A flag the
command does not take is a usage error: stderr names it, then prints the usage. `--version` stands alone: after
`translate`, `bundle-inputs` or `pseudo-scan` it is such a flag, and after any other command stderr holds the usage
alone.

Install it as a root devDependency: `pnpm add -D -w @galanov-and-co/i18n-cli`.

## The product's files

| Path | Written by | Committed |
|---|---|---|
| `i18n/en.json` | you: each key's `message` and `context`, with `maxLength`, `placeholders`, `tone`, `translate: false`, `identicalAllowed` | yes |
| `i18n/brief.md` | you: who the product is for and how it speaks ([what to write](#the-brief-i18nbriefmd)) | yes |
| `i18n/<tag>.json` | `sync` creates it and [copies the `translate: false` texts](#texts-that-are-copied); `translate` fills it | yes |
| `i18n/translate.lock` | `sync` and `translate` | yes |
| `i18n/resolved-sets.json` | `sync`: every component's languages in production, a Worker without `"i18n": true` included | yes |
| website and Worker `src/i18n/locales.ts`, `src/i18n/messages.d.ts`, `src/i18n/catalog.ts`, `public/.assetsignore`; website `src/i18n/astro-i18n.ts` | `sync` | yes |
| mobile `src/utils/i18n/{locales.ts,messages.d.ts,catalogs.ts,intl-data.ts}`, `expo-locales.json` | `sync` | yes |
| website and Worker `public/_i18n/`, website `src/i18n/intl/`, mobile `src/utils/i18n/catalogs/`, `native-strings/` | `sync`, built from the catalogs | no: the template's `.gitignore` lists them |
| website `src/i18n/picker-table.ts`, when English holds `web.picker.label` | `sync`: [the language picker's outputs](#the-language-pickers-outputs) | yes |
| website `public/_i18n/offer/<tag>.json`, when English holds `web.picker.label` | `sync`, built from the catalogs | no: under `public/_i18n/` |

A Worker in `.gco.spec.json` opts in to i18n with `"i18n": true`. The tool skips a Worker without it: no file in
its directory, no FormatJS check, and `check` does not read it. It is still listed in `i18n/resolved-sets.json`
with the product set, so `check --base` reads a base an older release synced.

`src/i18n/catalog.ts` is one line, the `catalogFor` the component's server code imports:

```ts
export { catalogFor } from '@galanov-and-co/i18n/workers';
```

Every component names the same entry, whatever languages it ships. A module naming the removed entry without the
FormatJS classes is out of date for `check`, and `sync` rewrites it.

A website gets the same file. Its server is a Worker script in SSR mode
(Astro's Cloudflare adapter), where `src/i18n/server-t/ssr-workers.ts` imports `catalogFor` from it; a static
website carries the file and imports it nowhere, and its build is the same with it.

`public/.assetsignore` keeps the pseudo-locales' pages and catalogs out of the upload. Its patterns are anchored with
`**/`, one pair per pseudo-locale the registry knows:

```
**/en-XA/
**/ar-XB/
**/_i18n/en-XA.json
**/_i18n/ar-XB.json
```

wrangler reads `.assetsignore` at the root of the assets directory only, and its matcher (the `ignore` package)
applies the patterns there and under any directory. A website built under `base: '/<name>'` keeps `<name>/en-XA/`
and `<name>/_i18n/en-XA.json` back as well when the file sits at that root, as in an SSR build's `dist/<name>/client/`.
A static build under a base copies it to `dist/<name>/.assetsignore` instead, where wrangler does not read it; the
scaffold's website moves it to `dist/.assetsignore` once the build is done. Releases up to 2.3.0
anchored them at the root (`/en-XA/`), which a based website's files never match. The next `sync` rewrites the file:
the old one still matches its recorded hash, so it is `sync`'s output, not a hand edit.

### Texts that are copied

A key English marks `"translate": false` holds the English text in every language, so no model writes it. `sync`
copies it into each shipped language's catalog, pseudo-locales included, and records it in the lock as kind `copy`;
when the English changes, the next `sync` copies it again. `translate` writes the same copies.

- Marking a key `translate: false` replaces the translation or `manual` value each language holds for it. Taking the
  mark away leaves the copies in place, `stale`, for `translate` to replace.
- To change the text, change the English. The preflight refuses a catalog's value that is not the English when the lock
  does not record it; delete it, and `sync` writes the English. A deleted copy is written again and is no hand edit.
- A run cut short after a catalog and before the lock leaves copies the lock does not list. The next `sync` records them.

### The language picker's outputs

The picker's label keys in `i18n/en.json` switch these outputs on, as `native.*` keys switch on the OS strings; a
product without them gets none of them.

- `web.picker.label` or `app.picker.label`: every built catalog of a website or mobile component (`public/_i18n/<tag>.json`,
  `src/utils/i18n/catalogs/<tag>.json`) gains `language.<L>` for each language L the component ships, pseudo-locales
  included: L's name in the catalog's language, from the CLDR of the Node that runs `sync`, or L's English name where
  that CLDR has none in it. `language.fallback` lists the tags named in English, space-separated, empty when none. A
  pseudo-locale's catalog names each language in its pseudo form. The component's `messages.d.ts` types
  `language.<L>` for each L it ships and `language.fallback`, so `t('language.de')` typechecks where `de` ships and
  nowhere else. A Worker's catalogs and types take no names. While either key is in English, a `language.*` key there is
  refused, naming it.
- `web.picker.label`: each website gets `src/i18n/picker-table.ts`, committed, exporting `MATCH_TABLE`, the match
  table of its production languages that the picker's lean matcher reads; `check` reports it out of date when the set
  changes. It also gets `public/_i18n/offer/<tag>.json`, built, `{"line", "link", "close"}` from `web.offer.line`,
  `web.offer.link` and `web.offer.close`, for each shipped language whose catalog has all three, pseudo-locales aside.
  A language missing one gets no file, and `check` reports the missing translation. The three are plain text: an
  English one with an argument or a tag is refused, naming the key.

### One component: `--component`

A component's image builds from a context that holds that component alone: the root manifests, `.gco.spec.json`,
`i18n/` and the component's directory. It still runs `sync`, because the compiled catalogs and the format data are
built, not committed. A plain `sync` there refuses each absent website or Worker sibling that gets FormatJS locale
data: the Versions row finds no `package.json` declaring the packages. An absent mobile app or server is not refused.
So the image runs

```sh
gco-i18n sync --root ../.. --component <name>
```

`--component` (repeatable) scopes the run to the named components and the product-level files:

- the Versions row checks the named components only; the Spec, Owned files and Catalogs rows judge the whole
  product, as a plain `sync` does;
- `sync` writes and prunes the named components' files, creates any missing `i18n/<tag>.json`, writes the
  [copied texts](#texts-that-are-copied) of every language and writes `i18n/resolved-sets.json`;
- the lock records the named components' hashes and keeps every other recorded hash.

A name the spec does not list, or a Worker without `"i18n": true`, exits 2. Without the flag `sync` is unchanged.

Scoped runs may go at the same time: lefthook's parallel hooks run each component's `i18n:sync`, and so does
`pnpm -r`. Each writes every file by rename, so a reader never sees a part, and two runs that both write
`i18n/resolved-sets.json` write the same bytes. Each re-reads the lock while it holds it and gives that copy its own
hashes, so once every component has run, the lock is what one unscoped `sync` writes. See
[Concurrent writers](#concurrent-writers).

`check` and `preflight` take no `--component` (exit 2): they judge the whole checkout, and a check that skipped a
component could pass a stale one.

The mobile `intl-data.ts` is built from the app's own FormatJS install, the one Metro bundles: the nearest install of
each package from the app's directory up, as a bundler resolves it (an install Node reaches only through `NODE_PATH`,
which pnpm sets for the bins it runs, is not the app's). It names, for each language, the first `locale-data` file
along the language's chain that this install has. The app then `require`s those files from it. An app that resolves
no install of some FormatJS package (before its first install, or under a filtered one) is built from the tool's own
install instead, and `sync` prints one line naming it. Beside the language's own plural file it names the plural file of the locale the language's
numbers and relative times format as (`ru.js` for `kbd`): FormatJS selects the plural form inside either by that
locale's rules.

The tool's FormatJS ranges have the same majors as `@galanov-and-co/i18n`'s peer ranges, so both installs are
releases of the same major. Keep them there.

- The preflight refuses a language for which that install has no file in a package the app needs it from, unless
  `@galanov-and-co/i18n` carries that language's file.
- Built from the tool's install, a file the app's later install lacks fails the Metro build on its `require`, not
  silently at runtime; and a closer file in the app's install is not used until the next `sync`. That is a parent
  locale's data, which is correct, just less specific.
- Below `@formatjs/intl-datetimeformat` 7.8.0 two languages fail at runtime even though every `require` resolves
  (832 of 832 at 7.5.2). `haw`'s date data throws `TypeError: skeleton.replace is not a function` when
  `loadIntlData('haw')` requires it. `ps`'s registers, but every `new Intl.DateTimeFormat('ps', …)` throws
  `RangeError: Calendar "persian" is not supported`. So the preflight's Versions row refuses an app that ships
  either language while it resolves an older `intl-datetimeformat`. See `@galanov-and-co/i18n`'s README, "Below
  intl-datetimeformat 7.8.0".
- The tool finds a language's file along `@galanov-and-co/i18n`'s `localeChain`, the lookup the web page and the
  Worker take: the registry's format locale, its truncations and its canonical alias, then the tag's. `kmr` has no
  file of its own and reads `ku`'s, on every platform; in the app, the `./react-native` polyfill canonicalizes `kmr`
  to `ku`, so that data formats it. A pseudo-locale goes by its own tag: `ar-XB` reads `ar`'s.
- The plural-rules file is the exception: the tool takes the first along the path the `./react-native` entry's
  `Intl.PluralRules` looks the tag up by, the canonical tag minimized and then as given, each cut back one subtag at
  a time. `pt-Latn-PT` reads `pt-PT`'s, as create-gco-app's import does. An alias's own file is never on that path:
  `sh` reads `sr`'s, `mo` `ro`'s and `tl` `fil`'s, because FormatJS canonicalizes every request for them.

A web page and a Worker load the FormatJS data `sync` writes, with their own install's classes. `sync` writes that data
from the component's own install: the nearest install of each package it gets data for, from its directory up, as a
bundler resolves it. Data and classes are then one release. That install's `intl-datetimeformat` must be 7.8.0 or
later when the component gets date data: below it, sync cannot write every language's date data (`ps`'s defaults to
the Persian calendar, which those releases cannot format), so the Versions row refuses it. A component that resolves no
install of some package it gets data for (before its first install, or under a filtered install such as the template
Dockerfile's) gets the data of the FormatJS release `@galanov-and-co/i18n` resolves beside the tool, and `sync` prints
one line naming it:

```text
i18n sync: web resolves no FormatJS install of its own; the data came from gco-i18n's.
```

That release's data may be newer than the component's install, and an older runtime may reject it. Measured on the
data the tool wrote when it resolved `intl-datetimeformat` 7.8.0 and `intl-numberformat` 9.4.3, for all 218 tags:

- `@formatjs/intl-datetimeformat` 7.5.2, 7.6.0 and 7.6.1 reject every date file 7.8.0 writes; 7.6.2 reads them;
- `@formatjs/intl-numberformat` 9.3.14 and 9.4.0 reject 9.4.3's number data for languages with their own digits
  (`as`, `bho`, `mni-Mtei`, `mr`, `nqo`, `sat`); 9.4.1 reads it.

So for a component that gets the tool's data, the Versions row refuses an installed `intl-datetimeformat` or
`intl-numberformat` older than the release that wrote it. A component that gets its own install's data is held
to `intl-datetimeformat` 7.8.0 when it gets date data. It also refuses one that gets a package's data and neither declares that package in
its own `dependencies` or `devDependencies` nor installs it, naming it. A declared package passes while it is not
installed: before the first install, as `create-gco-app` syncs a product before installing it, or under a filtered
install such as the template Dockerfile's. Once installed, `intl-datetimeformat` and `intl-numberformat` are held to the
release that wrote the data; the other packages are held to no release. A declaration counts only in the component's
own package.json. When a package it gets data for is not installed, a package.json that cannot be read as a JSON object
is refused, naming the file; a dangling symlink counts as no package.json. Every web page outside production gets date
and list data, through `ar-XB`, which formats as `ar`; so it declares `intl-datetimeformat` and `intl-listformat`
whatever its languages. A component that gets none of a package's data is not checked for it.

A committed file `sync` writes is refused by the preflight when edited by hand: change `.gco.spec.json` and run
`sync`. One equal to what `sync` writes now passes whatever hash the lock records, as a merge leaves it, and the next
`sync` records its hash. In a catalog the lock's `files` lists, or a shipped language's holding a key `entries` has, a
value that differs from its lock entry or has none is refused, naming the key, unless it carries `"manual": true`; so
is a key with an entry that is not `manual`, deleted outside a pseudo-locale while English still has it, which
restoring the file brings back. A pseudo-locale's catalog (`en-XA`, `ar-XB`) takes no `"manual"` value and no hand
edit: delete the keys the preflight names, and `translate --max-calls 0` writes them again from English. A value with no
lock entry takes the same fix in any language, with a go-ahead where a model writes it. A `translate: false` key follows
[its own rule](#texts-that-are-copied): `sync` writes it.

A formatter's rewrite counts as a hand edit, so each component's `.prettierignore` lists the committed files `sync`
writes there. Prettier also reads the `.gitignore`, which covers the built paths. The website's list:

```
/src/i18n/locales.ts
/src/i18n/messages.d.ts
/src/i18n/astro-i18n.ts
/src/i18n/catalog.ts
/src/i18n/picker-table.ts
```

The Worker's is the same without `astro-i18n.ts` and `picker-table.ts`. The mobile app's is `/src/utils/i18n/{locales.ts,messages.d.ts,catalogs.ts,intl-data.ts}`,
one per line, and `/expo-locales.json`.

## The preflight

Every command runs it first and acts only when it finds nothing. It reports every problem at once, each with its
file, key or language, the problem and the fix. The rows run in this order:

1. Installed versions. The product must run the gco-i18n it installed. Each installed `@galanov-and-co/i18n` must have
   the same major as the one the tool compiles with, and no older a minor. A web page or a Worker that resolves no
   FormatJS install of its own gets the tool's data, and must then resolve an `intl-datetimeformat` and an
   `intl-numberformat` no older than the release that wrote it, and declare or install every FormatJS package whose
   data it gets; one on its own install must resolve `intl-datetimeformat` 7.8.0 or later when it gets date data.
   A mobile app that ships `haw` or `ps` must resolve `intl-datetimeformat` 7.8.0 or later, and its own
   FormatJS (the tool's, while it has none) must have a `locale-data` file for each language it ships, in every
   package but `intl-pluralrules` for a `plurals: other` language, unless `@galanov-and-co/i18n` carries that
   language's file. For each set of a carried language (gn, pap, ts, tpi) a component gets, the component's installed
   FormatJS class formats one fixed sample, and any throw is refused. Every version, the tool's and each
   component's i18n included, is read from the nearest install up to the filesystem root, as Node and Metro resolve it,
   so a product nested in a workspace takes the workspace's hoisted install. An i18n at the product root is read there
   only; one above it is read only through a component that loads it.
2. The spec.
3. Hand-edited owned files, and any `"manual": true` value in a pseudo-locale's catalog.
4. The catalogs:
   - English messages and contexts;
   - the fields of `en.json`: only `message`, `context`, `maxLength` (a positive whole number), `placeholders`
     (names to descriptions), `tone` (a string), `translate` (true or false) and `identicalAllowed` (true or false),
     never `identicalAllowed` beside `translate: false`;
   - the brief;
   - unparsable catalogs, and any catalog value that is neither a string nor an object with a `message` string;
   - the lock.
5. The language files, for `check` and `translate` only, because `sync` writes them.

## `check`

Missing, stale (the English, its context or its limits changed since the value was written, the value was never
recorded, or a transliterated value's source language value changed since it was derived), orphan (a key not in
`en.json`, or a catalog no component ships), empty, context-less, invalid (the compiler's placeholder, plural and tag
checks; `maxLength` in code points; the language's script; identical to the English unless `manual` or, under a key that
sets `identicalAllowed`, a reviewed model value whose review did not end disputed or a value transliterated from the
language it derives from; a dropped `keep` term; `translate: false` not equal to the English), unreviewed (a `model`
value with no review record), out-of-date `sync` output, and a shipped language over the qualification threshold. The
pseudo-locales skip the script, identical and `keep` checks.

Each finding names its fix:

| The value | The fix |
|---|---|
| of a `translate: false` key | `gco-i18n sync` |
| missing, empty or stale in a pseudo-locale, or in a transliterated language whose source value is current | `gco-i18n translate --max-calls 0` |
| missing, empty or stale in any other case | `gco-i18n translate` with the three go-ahead flags |
| invalid in a pseudo-locale | delete it, then `gco-i18n translate --max-calls 0` |
| invalid in any other language | correct it as `manual`, or run `gco-i18n translate` with the three go-ahead flags |
| identical to the English | allow it in `en.json` where that is right; else correct it as `manual`, or translate it again with `--only`, `--keys` and `--note`. In a transliterated language, correct the source language's value and run `gco-i18n translate --max-calls 0` |
| an empty `manual` value | write its message, as `translate` keeps it; where the lock records it for an earlier English, the row for a stale value applies |

At 216 languages x 1,000 keys `check` takes 0.74 s on an Apple M4 (`pnpm -C tools/i18n-cli bench`; the budget is 3 s).

`--class <name>` runs one class: `preflight`, `missing`, `stale`, `orphan`, `empty`, `invalid`, `unreviewed`,
`stale-sync`, `qualification`, `budget` or `scope-shrink`. Two classes read git as well as the files:

- **`budget`**, the repository budget. The files git tracks under `i18n/` may total at most 300,000,000 bytes and
  30,000 files, no directory there may hold more than 2,500 entries, and no one file may exceed 52,428,800 bytes
  (`fileBytes`, GitHub's 50 MiB warning). Outside a git checkout every file there counts. Raise a limit in the spec,
  with the reason:

  ```json
  "i18n": { "budget": { "entries": 4000, "reason": "one directory per article until the content split" } }
  ```

  `fileBytes` is never raised to 104,857,600 (100 MiB) or more: GitHub refuses a push that carries such a file, and
  `check` refuses the spec. At 216 languages x 1,000 keys `i18n/translate.lock` is one file of 54,395,188 bytes, so
  such a product raises `fileBytes` with its reason until the lock is split per language (gco-devkit#669).
- **`scope-shrink`**, only with `--base <ref>`. It compares `i18n/resolved-sets.json` with the base's and names every
  language that left a component's shipped or indexed set. A removal passes when the registry excludes the
  language, or when a commit in `<base>..HEAD` or the message in `--message-file` carries a non-empty
  `i18n-scope: <reason>` trailer. `check` without `--base` runs every class but this one. A base on a remote with
  nothing to compare with passes with a notice ([Pre-commit](#pre-commit)); one that cannot be fetched is refused.

At 216 languages x 1,000 keys, `--class scope-shrink --base main --message-file <f>` takes 0.16 s, `--class budget`
0.09 s and the full `check --base main` 1.3 s on an Apple M4 (medians of five runs, before the per-file limit). With
the limit and the lock's `fileBytes` raise, `--class budget` took 0.14 s on the same machine under a load average
of 9.

### Scope shrink in CI

A CI checkout is shallow, and the class needs the base and every commit of the pull request. Fetch the full history
of the merge ref, then the base, before the check:

```yaml
- uses: actions/checkout@v7
  with:
    fetch-depth: 1
- name: Scope shrink
  env:
    BASE: ${{ github.base_ref }}
    PR: ${{ github.event.pull_request.number }}
  run: |
    git fetch --no-tags --unshallow origin "+refs/pull/$PR/merge:refs/remotes/pull/$PR/merge"
    git fetch --no-tags origin "+refs/heads/$BASE:refs/remotes/origin/$BASE"
    pnpm exec gco-i18n check --class scope-shrink --base "origin/$BASE"
```

The base is the pull request's own, `github.base_ref`, so a PR into a branch other than `main` is compared with that
branch. With the full history, `origin/$BASE..HEAD` holds the merge commit and the pull request's own commits, and
nothing the base already has. A partial deepen cannot promise that: git treats the commit where shallow history ends
as parentless, so when the base has moved further than the deepen reached, the range runs on into the branch point,
and that base commit's trailer would count. The same happens when the base alone is shallow (a complete clone, then
the base fetched at depth 1). So when a language left a set and the message being written carries no trailer, the
check refuses (exit 2) any history in which a shallow checkout's edge is reachable from the base or from HEAD, and asks
for `git fetch --unshallow`. When no language left a set, no trailer is read and the check passes.

## `translate`

```sh
pnpm exec gco-i18n translate --go-ahead owner-2026-10-01.a --max-calls 40 --max-output-tokens 100000
```

It writes every value `check` would report `missing`, `stale` or `unreviewed`. A run that calls a model
(any but [`--max-calls 0`](#without-a-model---max-calls-0)) needs:

- `@galanov-and-co/agent` installed in the project, with the harness package of each provider the run is on:
  `@galanov-and-co/agent-claude` for `claude`, `@galanov-and-co/agent-codex` for `codex`
  ([The model layer](#the-model-layer));
- `claude` or `codex` logged in on a subscription (`claude auth status`, `codex login status`); both, for review on
  the other provider;
- for a Tier 2–3 language with work to do, the GlotLID model and `uv` (see [Language-ID](#language-id)).

| Flag | Meaning |
|---|---|
| `--go-ahead <id>` | the owner's go-ahead for this spend: letters, digits, `.`, `_`, `-`. Optional with `--max-calls 0` |
| `--max-calls <n>`, `--max-output-tokens <n>` | the go-ahead's caps, counted over every run under that id. `--max-calls 0` [calls no model](#without-a-model---max-calls-0), and then the token cap is optional |
| `--only <tag,…>` | only these languages, and the languages transliterated from them ([Derived languages](#derived-languages)) |
| `--retry-disputed` | translate again the keys whose review ended `disputed`, in the languages the run covers; without it a run spends on a disputed key only when `--keys` or `--redo` names it |
| `--keys <key,…>` | translate these keys again in every language of the run a model writes, whatever the lock records of them: see [A translation someone faulted](#a-translation-someone-faulted). One list, given once; spaces around a key are ignored |
| `--note <text>` | with `--keys`: one line of at most 500 characters saying what was wrong, given to the translator and the reviewer with each value being replaced; stored nowhere |
| `--redo <tag,…>` | translate again every key a model writes in these languages, and only these (with the languages transliterated from them), so the run's verdict replaces the one on record when it writes every key and has no batch verdict unread ([Qualification](#qualification)). `manual` values and `translate: false` copies stay. It takes no `--only`, `--keys` or `--retry-disputed`: each narrows a run to part of a language. A tag the product does not ship, English, a pseudo-locale or a transliterated language is a usage error |
| `--category <row>` | every call on this row of `@galanov-and-co/agent`'s routing table (`high`, `max`, `medium`, …), with no retry |
| `--issues-dry-run` | print the exclusion issue request instead of sending it |
| `--root <dir>` | the product root (default: the current directory) |

Every `gco-i18n translate` command the tool prints for you to run (a `check` fix, the merge recovery, a summary line)
either says `--max-calls 0`, where no model is needed, or carries the three go-ahead flags as placeholders: fill in the
owner's go-ahead id and its caps.

Exit 0: every language written and within the qualification threshold. Exit 1: the run stopped at a cap, refused
(nothing changed: no provider is logged in, or the agent is absent, in the setups
[The model layer](#the-model-layer) names), left a key unwritten or a language over the threshold, or, with `--max-calls 0`, left a text that needs a model. Exit 2: a usage error, a `--category` row the agent does not have or
one with no `claude` or `codex` model, a call that failed, or an agent that is installed and does not load.

A call with no result after 20 minutes fails and stops the run, which saves what it finished. The call's run is
then killed, and the next run redoes the batch. A call the agent ends with an error stops the run the same way,
with `<provider> <model>: <kind> error: <message>`. Either exits 2 with its message after `gco-i18n: `.

### Without a model: `--max-calls 0`

```sh
pnpm exec gco-i18n translate --max-calls 0
```

The run calls no model, so it spends nothing: it needs no go-ahead, agent, login or language identifier, and leaves the
lock's `ledger` as it is. It writes the copies, the pseudo-locales, the transliterations of source values that are
current, and the records of `manual` values, and drops the keys English dropped. Every value that needs a model stays as
it is, and so does a transliteration of one: the run names them by language with the command that writes them, and exits
1. `--only`, `--keys`, `--redo` and `--retry-disputed` choose the work as in any run, so the texts they ask a model
for are named too.

### What a run does

1. Plans each language's work from the lock: a model translation, a copy of a `translate: false` key, a
   transliteration or a pseudo-locale transform. A key English dropped is removed from the catalog and the lock.
2. Batches each model language's keys: one call when the estimated output fits 8,000 tokens, else split along
   feature namespaces (`home.*`), a feature split by key order only when it alone is over.
3. Translates each batch with the brief: the fixed instructions, `i18n/brief.md`, the language as the registry
   describes it (script, direction, plural categories; every exact `=N` branch is kept), the `keep` terms, the
   language's current catalog, the English of the batch's features, and each key's English, `context`,
   `maxLength`, `placeholders` and `tone`.
4. Validates every translation with `check`'s validators. A value that fails one is never written. In Ossetian
   (`os`), the one language listed in `src/translate/lookalikes.ts`, a model's Latin æ or Æ is first written as the
   alphabet's Cyrillic ӕ or Ӕ, in a translation and in a reviewer's correction, and the summary counts the letters
   in the values the run wrote. Only literal text is rewritten: placeholders, tags, ICU structure, `keep` terms,
   URLs and the ASCII part of an email address stay as written. Two cases are rewritten all the same: a letter
   before an email address's ASCII part (`æme@example.invalid`), and the tail of a URL a placeholder splits
   (`https://example.invalid/{id}/æ`). No other language is touched, and `check` and a `manual` value still refuse the Latin
   letter.
5. Reviews each batch in a fresh session with the same brief. A pass is recorded; a correction is validated and
   reviewed once more; a key still corrected or failing is written with the best valid version, if any, marked
   `disputed` with the reason. A correction that only puts a look-alike letter back is a pass when the text it
   was made to is valid.
6. Checks Tier 2–3 text with language-ID; a mislabelled passage's keys are translated and reviewed once more with
   a note naming the language the identifier read.
7. Retries once on the `max` row a key still disputed, a passage still mislabelled, or a whole batch with a
   `cannot` verdict, unless `--category` is given.
8. Writes each batch's lock entries, then its catalog, by rename, so a kill leaves `check`-valid files, and the next
   run picks up where it stopped.

The summary prints the cells, then per language what was written (values that differ from the one the catalog held,
or where it held none), unchanged (a model's answer, a transliteration or a pseudo transform that is the value the
catalog held; a model's keys are named, a transliterated language's and a pseudo-locale's are counted), disputed, not
written, failing language-ID and retried, and the run's verdict. When a run that judged part of the language
([Qualification](#qualification)) leaves another verdict on record, it prints
`verdict <value> (<reason>) on part of the language: not recorded, the language keeps <value> (gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --redo <tag> judges every key)`.
Paste the `disputed` lines into the PR as review comments. A `doubt` line is the
translator's note that the key's English is ambiguous: clarify the English or its `context`.

### Who translates and who reviews

A row's cells come from the routing table of `@galanov-and-co/agent` (`models()`): the row `high` by default, one
retry on `max`. Of a row's cells the tool keeps those of the `claude` and `codex` harnesses, in the table's order,
which is its priority order. The first cell of a logged-in provider translates; the first cell of the other provider
in the same row reviews, on both rows. With one provider logged in, review runs on the translator's cell in a new
session: the lock marks each such review `"single-provider": true`, and the summary says so.

`--providers <claude,codex>` runs on the providers named, as if only they were logged in. With one named, each
row is reviewed by that provider's cell on the other row when that cell's model differs, so no model reviews its own
first-pass translation (round 2 re-reviews the reviewer's own correction on the same cell); when it names the same
model, review runs on the translator's cell as with one provider logged in. `--providers codex` has gpt-6.2-sol
translate and gpt-6.2-astra review on `high`, the reverse on `max`. Claude's two cells both name claude-opus-5-5, at
`high` and `xhigh`, so `--providers claude` reviews each row on its translator's cell. Those
reviews are marked `"single-provider": true` too. Only those two rows partner each other, so one provider with any
other `--category` is a usage error.

### The model layer

`translate` makes its calls through `@galanov-and-co/agent`, and reaches each provider through that provider's
harness package, which brings the vendor's SDK: `@galanov-and-co/agent-claude` for `claude` and
`@galanov-and-co/agent-codex` for `codex`. The three are peers of this package, each declared optional. `sync`,
`check` and the preflight never load one.

| Provider | Harness package | What it brings |
| -------- | --------------- | -------------- |
| `claude` | `@galanov-and-co/agent-claude` | `@anthropic-ai/claude-agent-sdk` |
| `codex` | `@galanov-and-co/agent-codex` | `@openai/codex` |

A project installs the harness package of each provider it runs `translate` on, and may leave the other out.
`translate` hands the agent `claude({ auth: 'subscription' })` and `codex({ auth: 'subscription' })` for the
providers that are logged in and that the run is on (`--providers` narrows them).

GitHub Packages serves this package without a peer's `optional` flag (gco-devkit#651), so pnpm, which installs
peers by default (`autoInstallPeers: true`), installs the agent, both harness packages and their trees with this
tool, in a project that translates or not, and with them `react`, `@types/react` and the `@formatjs/*` peers of
`@galanov-and-co/i18n`, which that package's README lists. A peer is absent only where the flag holds (another
registry, or the tool installed from its workspace or a `file:` tarball), or under `autoInstallPeers: false`, where
pnpm warns of the missing peer and `strictPeerDependencies: true` refuses the install.

Where the agent is absent, a `translate` run whose flags are in order prints the install command on one line,
changes nothing and exits 1; `--help` and a usage error found before the row is read keep their exit codes. The
command names the agent and both harness packages, each on this package's peer range. Where the agent is installed
and the harness package of a logged-in provider the run is on is not, the run prints that package's install command
on one line, changes nothing and exits 1. The line also names `--providers` with the logged-in providers whose
harness package is installed, which run without it, unless there are none, or there is one and the row has no partner
row (`--category` other than `high` or `max`), where one provider cannot run alone:

```text
gco-i18n: translate runs on codex through @galanov-and-co/agent-codex, which this project does not install. Run `pnpm add -D -w '@galanov-and-co/agent-codex@^1.0.0'` at the workspace root, or run on claude alone with `--providers claude`; nothing was changed
```

A project installs this tool, or bumps it to 6.x, in two steps, in this order.

1. The install or bump of `@galanov-and-co/i18n-cli`, which brings the agent and the harness packages.

2. At the workspace root, declare the agent and the harness package of each provider the project runs on, which
   keeps them installed where the flag holds:

   ```sh
   pnpm add -D -w '@galanov-and-co/agent@^1.0.0' '@galanov-and-co/agent-claude@^1.0.0' '@galanov-and-co/agent-codex@^1.0.0'
   ```

   A project that runs on one provider leaves the other's harness package out of the command. The ranges are this
   package's peer ranges, and each refusal prints its command with the ranges of the installed tool. Without a
   range pnpm installs the newest version of all, one outside the range included, and only warns.

The agent 1.x and the two harness packages bring no package with an install script, so neither step needs an
`allowBuilds` line.

- **No override, no gate exemption.** Add no `overrides` entry for the agent or its packages. When pnpm refuses the
  agent or one of the versions it pins as too new for the project's `minimumReleaseAge`
  (`ERR_PNPM_NO_MATURE_MATCHING_VERSION`), wait until the version is old enough; do not add the
  `minimumReleaseAgeExclude` row pnpm's message suggests.
- **Licences.** With any 6.x install of this tool from GitHub Packages (where the flag holds, with the agent's
  declaration), the project's licence scan (`scan:osv`) reports the packages it holds no ruling for:
  `@galanov-and-co/agent`, each harness package installed, `@anthropic-ai/claude-agent-sdk` and that SDK's eight
  platform packages. Each takes an entry in the project's `osv-scanner.toml`, a decision its owner records.
- **Node.** The agent needs Node 22.19.0 or later.
- **Subscription logins only.** `translate` builds the `claude` and `codex` harnesses, each on its CLI's
  subscription login, and no other access: no API key, and no harness billed by key. A key or token in the
  environment (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and the like) or in the CLI's login is not used; where it is the
  only credential, the call ends with an `auth` error and the run stops. Usage a vendor bills past a subscription's
  allowance (extra usage, purchased credits) is a setting of the account, which the tool neither reads nor stops.
  With Codex, check that no `model_provider` is set in the `config.toml` of the Codex home (`CODEX_HOME`, else
  `~/.codex`) or a profile of it, or in a `.codex` folder in the directory `translate` is run from or any directory
  above it, up to the project or repository root; a system or managed layer is its administrator's to check. The
  agent forces the ChatGPT login and checks the account's type, and does not pin the provider.
- **On disk.** `translate` asks the agent for no event log, and none is written. A vendor CLI keeps a session's
  transcript while its call runs, Claude under `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/` and Codex under
  `<CODEX_HOME>/sessions/`, and the agent removes it when the call ends. A `translate` process killed during a call
  leaves that call's transcript behind, and a Claude call with no result after 20 minutes can leave one too.
- **Row labels in a lock.** A lock's `row`, `provider` and `model` are labels, and `check` decides nothing by them.
  A record that carries `high-intelligence` or `max-intelligence`, the labels of this package before 5.0.0, is not
  stale and costs no call; `translate` writes `high` and `max`.

For maintainers: the peer ranges are `peerDependencies` in this package's `package.json`, `workspace:^1.0.0` for the
agent and for each harness package, which `pnpm pack` publishes as `^1.0.0`, and each refusal reads its range from
there when it is printed. A test fails when the workspace version of one of the three is outside its range. A release
of one outside its range merges last: first widen the range to hold both (`workspace:^1.0.0 || ^2.0.0`, packed as
`^1.0.0 || ^2.0.0`) and release this package, then merge that release.

### Spend

Every call is recorded in the lock's `ledger` under the go-ahead id before it is made (its estimate standing in)
and settled with the reply's tokens after, with its kind, language, row, provider and model. A run under an id
spends only what the id has left, across runs and kills. At either cap it stops before the next call, keeps what is
complete, prints `stopped: go-ahead <id> is spent: …` and exits 1. A further run needs a new go-ahead id.

### Values you keep

| In `i18n/en.json` or the catalog | What `translate` does |
|---|---|
| `"translate": false` | copies the English, kind `copy`; never sent to a model |
| `"identicalAllowed": true` | translates and reviews it as any key, and writes a value equal to the English, kind `model`. `check` accepts such a value when it is a reviewed model value whose review did not end disputed, or a value transliterated from the language it derives from. For a name a Latin-script language writes as English and another script writes its own way. The preflight refuses it beside `"translate": false` |
| a `keep` term in `.gco.spec.json` | tells the model to keep it; a translation that drops it is not written |
| `{ "message": …, "manual": true }` | keeps it, kind `manual`; not translated or reviewed. In a pseudo-locale the preflight refuses it |
| a `manual` value whose English changed | translates it again with the manual text as reference; the result is a plain value. A transliterated language replaces it with the transliteration of its source language's value once that value has a text and the lock records the key there for the new English, in the run that records it or a later one; while the source language has no value for the key or an empty one, or the lock does not record it for the new English, the manual value stays and `check` reports it `stale` |
| a `manual` value the validators reject | keeps it and lists it under `manual` in the summary |
| a `manual` value whose key English dropped | removes it from the catalog and the lock, like any key English dropped |

The lock records what `translate` wrote; it is no tamper seal. A value edited together with its lock entry passes the
preflight, so keep a value of your own with `"manual": true`.

### A translation someone faulted

A reader, a review or a user faults a value the lock records as reviewed. Where the fault lies decides what to do:

| The fault is in | Do this |
|---|---|
| one language's wording of a key | `gco-i18n translate … --only <tag,…> --keys <key,…> --note "<what was wrong>"` |
| the English, or what its `context` leaves unsaid | edit the message or the `context` in `i18n/en.json`; the next run translates the key again in every language |
| a value a person should write | write it in the catalog as `{ "message": …, "manual": true }` ([Values you keep](#values-you-keep)) |

`--keys` plans the named keys as new work in every language of the run that a model writes, whatever the lock records
of them. `--only` narrows the languages; everything else in the run is planned as without the flag. A named key takes
the course of any key ([What a run does](#what-a-run-does)): translated, validated, reviewed on the other cell,
read by language-ID on Tiers 2–3 when its batch makes a passage, retried on the `max` row when its review ends
disputed, its passage is still mislabelled or its batch's verdict is `cannot`, and counted in the go-ahead's ledger
and caps.

The new value's lock entry and review record replace the old ones, so a later run without the flag spends nothing on
it. When the answer is the value the catalog already holds, the summary counts the key as `unchanged`, apart from
`written`, and names it; its lock entry and review record are replaced all the same.

A batch holding only keys the run translates again because `--keys` names them leaves the language's verdict on
record, higher or lower: a few named keys are no basis for a verdict on a language. Their results are recorded and
counted against the threshold as any key's are, and when the verdict on the latest such batch is not the language's
the summary prints `verdict <value> (<reason>) on the named keys alone: not recorded, the language keeps <value>`.
A named key that a run without the flag would translate too is ordinary work: one with no value yet, one that is
stale or unreviewed, and a disputed one under `--retry-disputed`. A batch holding any ordinary work counts toward the
run's verdict ([Qualification](#qualification)).

`--note` is one line saying what was wrong. For each named key the translator and the reviewer get it beside the value
being replaced, labelled as a remark on that earlier translation. Nothing stores it. Without it the prompts are those
of any run that translates the key: neither model is told that a value was faulted, or what the value was.

Language-ID reads passages of at least 60 characters, pooled from one batch's values ([Language-ID](#language-id)). One
or two short named keys make no passage, so language-ID does not check their new values. A key whose value in the
catalog it failed before then keeps its failure: the summary lists it under `language-ID` and the lock still counts
it. To have named keys checked, name enough of them together that their values hold 60 characters.

| Case | What the run does | Why |
|---|---|---|
| a named key `i18n/en.json` does not have | usage error, exit 2, before any call | there is nothing to translate |
| a named key marked `translate: false` | usage error, exit 2, before any call | every language holds a copy of the English, so no model writes it in any language |
| `--keys` naming no key, or given more than once | usage error, exit 2, before any call | a list with no key names nothing to translate, and of two lists the run would take one and say nothing of the other |
| `--redo` given more than once | usage error, exit 2, before any call | of two lists the run would take one and say nothing of the other |
| `--note` without `--keys`, empty, over 500 characters, holding a line break (U+0085, U+2028 and U+2029 included), or given more than once | usage error, exit 2, before any call | the note is one short line of remark on the named keys' values, sent with each of them in both prompts |
| a named key whose value is `manual` in a covered language | leaves that value and prints `not translated again, "manual": <tag> <keys>`; the key is translated in the other languages | the value is a person's, and theirs to change: edit it in the catalog |
| a covered language whose verdict is `cannot` | leaves its named keys whose values are current and prints `not retried, verdict "cannot": <tags>`, as `--retry-disputed` does | a run of part of a language never raises its verdict, so the language stays over the threshold whatever their new values are; `--redo` translates it whole |
| a named key with no value yet in a covered language | translates it as new work, without the note | there is no earlier translation for the remark to be about |
| a pseudo-locale, or a language transliterated from another of the product | not translated again; `sr-Latn` and `uz-Cyrl` are written again from the new `sr` and `uz` values in the same run | no model writes them ([Derived languages](#derived-languages)), so the fault is in the English or in the source language's value |
| a run that covers no language a model writes | calls nothing and prints `not translated again, no language of this run is written by a model: <tags>` | the same: name a language a model writes in `--only` |

### Derived languages

- `en-XA` and `ar-XB` are written from English by `@galanov-and-co/i18n`'s pseudo transforms, kind `pseudo`, no
  model. Both open with an invisible sentinel (U+2063 U+2063) that `check` refuses in any real language.
- `sr-Latn` and `uz-Cyrl` are transliterated from the product's `sr` and `uz` values by fixed tables, kind
  `transliterated`, no model and no review. A run that covers `sr` or `uz` writes the derived language too, whether
  or not `--only` names it. The lock records the source value each one was derived from, and `check` reports as
  `stale` a derived value whose source value is another one. Without `sr` or `uz` in the product, a model writes them.

### Language-ID

Tier 2–3 values of languages with `lid: on` are pooled, batch by batch, into passages of at least 60 characters and
labelled by the GlotLID V3 model through `uv run`. A passage is mislabelled when its label is not among the registry's
accepted labels for the language (`glotlidAccepted`), apart from a passage of short values, below. A batch whose values
hold fewer than 60 characters in all makes no passage and is not labelled.

Language-ID reads each value without the product's `keep` terms, names written the same in every language. It does
not read a value equal to the English under a key that sets `identicalAllowed`, such as a city's name. A value
under 30 characters is short: a button label or a title of a few words (30 is the drill's shortest native sentence). A
passage pooled only from short values fails only when its label is English (`eng_*`), the source language; any other
label outside the accepted ones passes it. A passage holding any value of 30 characters or more fails on any label
outside them.

GlotLID's label on a passage of short values is often a close sibling's. Over one product's 98 catalogs, the short
passages that failed on any label outside the accepted ones (9 of about 640) were all a sibling's or a neighbour's,
such as `hin_Deva` for Bhojpuri and Maithili, `tsn_Latn` for Sesotho and `ind_Latn` for Javanese. English pooled
into short passages read as `eng_*` under every language's tag, 13 times of 13, so a short value left untranslated
is still caught. Every other check applies to short values as to any.

A key's failure is cleared only by a passage that holds its value and passes: written again in a batch that makes
none, the key keeps `lid: failed`. There are three exceptions, where the key written again keeps no failure. In two,
language-ID has nothing to read: a new value with no literal text once the keep terms are out, a lone placeholder or
the product's name for one; and any value of a language that is not labelled (outside Tiers 2–3, or `lid: off`),
whose lock holds a failure only after a registry change or a hand edit. The third is a key whose value the catalog
did not hold, as in a language shipped again without its catalog: the failure was that value's.

The model is 1.7 GB, free, and not shipped. Download it once; `translate` refuses without it and prints this command
with the path:

```sh
curl -L --fail --create-dirs -o ~/Library/Caches/gco-i18n/glotlid/model_v3.bin \
  'https://huggingface.co/cis-lmu/glotlid/resolve/85cd6716494360367b75f642b5bc78667605d0b4/model_v3.bin'
shasum -a 256 ~/Library/Caches/gco-i18n/glotlid/model_v3.bin
# a818b6bd42a628ab47d3dfc1578c7ea615c45381f3494c42535e31e8c4cafc9e
```

The path is `$XDG_CACHE_HOME/gco-i18n/glotlid/model_v3.bin`, else `~/Library/Caches/…` on macOS and `~/.cache/…`
elsewhere; `GCO_I18N_GLOTLID_MODEL` names another file.

### Qualification

After every batch the lock's `languages` record is recomputed from the language's model entries: the keys failing
language-ID, the keys disputed, and the verdict (`native`, `usable`, `cannot`). A batch's verdict is the lower of
translator's and reviewer's, and a run's the lowest of its batches'. An answer with no readable verdict counts as
`usable`, "no verdict in the answer", kept over a readable `usable`: a batch's verdict is unread when one of its
answers is and none says `cannot`. A batch retried whole for its `cannot` takes the retry's verdict when that is
read, else keeps the `cannot`. A batch holding only keys that are translated again because `--keys` names them, their
values current and reviewed, is left out, and the run prints its verdict when it is not the one on record
([A translation someone faulted](#a-translation-someone-faulted)).

A run that translates every key a model writes in the language as its own work, writes every one of them and has no
batch verdict unread records its verdict in place of the one on record: a language's first run, and
`gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --redo <tag,…>`. Any other run judged part of the language and records the lower of its verdict
and the one on record (with none on record, its own): it can lower the verdict and never raises it. Such a run
translates part of the language (a changed key, or `--retry-disputed`'s keys), is stopped by a cap before its last
batch, leaves a key unwritten, or has a batch verdict unread. A language is over the threshold with at least 5
failing keys and either 5% failing language-ID or 10% disputed, or with a `cannot` verdict. `check` reads the same
threshold, so it fails the product until the language is back under it or omitted. For a `cannot` verdict its fix is
to omit the language, or to reword the English it could not translate and run `gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --redo <tag>`. A
routine run leaves disputed keys as they are: `gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --only <tag> --retry-disputed` plans them as new
work, on the default row with its retry, and a key that then passes is disputed no more. It skips a language whose
verdict is `cannot` and prints `not retried, verdict "cannot": <tags>` with the fix. Keys failing language-ID are not
translated again for that failure: a run translates one when it names it with `--keys`, or when the key is work for
another reason, such as an edit to its English. A failure is cleared by a passage that passes, with three exceptions
([Language-ID](#language-id)); `check`'s fix for that share is to omit the language. With both shares over, the fix
names the retry and says the keys failing language-ID can keep the language over.

For each language a run leaves over the threshold, `translate` opens an issue in gco-devkit through `gh api` with
your credentials, titled "`<tag>` fails language qualification", labelled `language-qualification`,
`needs-triage` and `from-agent` and typed `Task`, as a capture is, with the product's evidence; an open issue for the
language gets a comment instead, and no label. Either way the issue is then added to the GCO Portfolio project by
`@galanov-and-co/issues`' `add`, at `Status=Inbox` when it has none. If that add fails, the run names the issue and
its URL; add it with `pnpm exec issues add --issue galanov-and-co/gco-devkit#<n>`. `--issues-dry-run` prints the
request.

The labels and the type are declared in `@galanov-and-co/issues`' `issue-schema.yaml`, which the run reads their
names from; `pnpm exec issues schema apply --apply` makes the labels. GitHub would create a missing label on
the POST, so while gco-devkit lacks one the run opens no issue, says so and exits 1.

## The brief: `i18n/brief.md`

Every translate and review call carries the whole file, so every word of it is paid for on every call. Write what a
translator could not infer from the keys:

- who reads the product, and what they do with it;
- the voice: formal or familiar, playful or plain, and the form of address (for example `vous`, `Sie`);
- terms with a fixed meaning in this product, and what each means;
- what to avoid: idioms, regional variants, words the product never uses.

Leave out what the tool already sends: the language's script, plural categories and typography, the `keep` terms,
and each key's `context`, `maxLength`, `placeholders` and `tone`. Say per key what applies to one key, in its
`context` or `tone`. Keep it to a few short paragraphs. The preflight refuses a missing or empty brief.

## `translate.lock`

JSON, keys sorted, one record per line, so two branches' changes conflict only where their lines are neighbours. A
conflict in `files` lines alone resolves by taking either side's conflicting lines (`git merge -X ours|theirs`): a
`sync` output equal to what `sync` writes now passes under either side's hash. Taking the whole lock from one side
(`git checkout --ours|--theirs i18n/translate.lock`) leaves the other side's values under this side's entries, which
needs the recovery below.
Branches that translate neighbouring keys conflict on their entry lines too, and either side's lines leave values that
differ from their entries. Then take the lock and every file it records from one side, keep the merged
`i18n/en.json`, and run `sync` and `translate`; an `i18n/en.json` with conflict markers is resolved by hand first,
keeping both sides' keys. Each refusal a merge may have caused ends "see the merge recovery below", and the report's
last entry, once, is the command with your lock's paths; `<side>` is `HEAD^1` for yours or `HEAD^2` for theirs once
the merge is committed, `HEAD` or `MERGE_HEAD` before. In `--json` that entry carries `"kind": "merge-recovery"`, and
the report's count leaves it out:

```sh
git add -- <each path below that git lists as unmerged>   # only when there is one
git restore --source=<side> --staged --worktree -- i18n/translate.lock <every file the preflight checks against the lock that git tracks>
pnpm exec gco-i18n sync
pnpm exec gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>
```

`git restore` removes a staged file the side does not have, where `git checkout <side> --` refuses the whole command.
It refuses the whole command for a path in neither the side nor the index, so of the files the preflight checks
against the lock (those `files` records, and a shipped catalog with no hash there that holds a key `entries` has) the
command names only the ones git tracks, and `sync` stops recording a catalog no component ships. It also refuses an unmerged path the side does
not have, such as the catalog of a language one branch dropped while the other translated it, taken from the side
that dropped it, so the printed command stages those first. Taking the side that still has such a catalog brings it back where no component ships it, and `check` then
says to delete it. The lock:

```json
{
  "entries": {
    "fr": {
      "home.title": {"kind":"model","review":{"model":"…","provider":"…","result":"pass","row":"balanced"},"source":"…","translator":{"model":"…","provider":"…","row":"balanced"},"value":"…"}
    }
  },
  "files": {
    "website/src/i18n/locales.ts": "…"
  },
  "languages": {
    "fr": {"failing":0,"keys":6,"verdict":{"model":"…","provider":"…","row":"balanced","value":"native"}}
  },
  "ledger": {
    "<go-ahead id>": {"calls":2,"outputTokens":1800}
  },
  "version": 1
}
```

- `entries`: per language and key, the source hash (message, context, placeholders, `maxLength`, tone), the value
  hash, the kind (`model`, `manual`, `copy`, `transliterated`, `pseudo`), and for `model` values the translator's and
  reviewer's row, provider and model.
  `sync` and `translate` drop the entry of a key that neither English nor the language's catalog holds. While the
  catalog still holds the value, `sync` keeps the entry and `check` reports the key as an orphan: `translate` removes
  both, or delete the key from the catalog and run `sync`. `sync` keeps every entry of a language whose catalog file
  is absent when it starts.
- `files`: the hash of each committed `sync` output, which the preflight compares (a differing file passes when it
  equals what `sync` writes now), and of each catalog `translate` wrote. The preflight checks a catalog key by key
  against `entries`, never by this hash. A shipped language's catalog with no hash here is checked the same once it
  holds a key `entries` has, and the merge recovery names it: `sync` drops the hash while no component ships the
  language and keeps the entries, and a `translate` that writes the catalog records the hash again.
- `languages`: each language's qualification signals and verdict, each naming the row that produced it. `sync`
  recomputes the signals of a language whose `keys` is not its count of `model` entries, and keeps the verdict. Fewer
  keys raise the share of those that fail, so `check` can then report a language over the threshold.
- `ledger`: calls and output tokens spent under each owner go-ahead id, with each call's record.

Records are open: a reader keeps a field it does not know. Later versions add fields that way and never change a
field named here.

`lock import` merges the `entries` and `languages` of every language in the tool's registry, and the source's hash
of each imported `i18n/<tag>.json`, whose catalog the caller copies beside the lock. It drops the source's ledger and
its other file hashes, prints each changed `<language> <key>`, and writes nothing on a re-import. A language the
source holds that the registry does not ship, whether it excludes the language or does not know the tag, is not
imported, and the target is left as it was for it; it prints `skipped <tag>: not in the registry`.

### A language the registry excluded

A release of the tool may exclude a language a product already translated. After upgrading:

```sh
gco-i18n sync             # drops the language's entries, signals and catalog hash from the lock, and says so
git rm i18n/<tag>.json    # sync never deletes a catalog; until then check reports it as an orphan
gco-i18n check
```

`sync` drops those records only for a language its registry lists as excluded. A language the spec omits, one above
`maxTier`, and a tag the registry does not know (a language a newer release admitted, in a checkout whose installed
tool is older) keep their entries, so shipping them costs no translation while the catalog file is kept, or restored
before a `translate` writes it, which a `translate` can do without writing one value into it. The ledger keeps what the
language cost. `translate` writes again every key the catalog lacks, and its write drops the entry of each key the
catalog still lacks, but for the `manual` entry of a key English still has. A catalog restored after it is held to the
entries left. An older tool still drops a language its own registry excludes and a newer release admitted again.

### Concurrent writers

Every command that writes the lock (`sync`, `translate`, `lock import`) takes its hold first: the file
`.i18n.translate.lock.held` at the product root, created whole by a hard link, so exactly one process has it. While
holding it, the command re-reads the lock, applies its own changes to what it finds there, and writes the lock by
rename. A hold lasts one read-change-write. `translate` keeps its changes in memory for a whole run, so at each write
it takes, record by record, every entry, file hash, language and ledger record another process changed since it last
wrote, and keeps its own where both changed one. One `translate` runs at a time on a product: a second refuses at
once on `.i18n.translate.run.held`, since both would spend on the same keys and write the same ledger record.

Where a hold lives depends on the lock's path alone. For a lock in a folder named `i18n`, as a product's is, the hold
is `.i18n.<name>.held` in that folder's parent, the product root, never in `i18n/`: a build copies `i18n/` and a dev
stack rebuilds its images on any change there, so a run that changes nothing leaves `i18n/` untouched. For a lock in
any other folder (`lock import --into` takes any path) it is `.<name>.held` beside the lock.

A command killed while holding leaves the file. A later command on the same host finds that the process named in it
is gone and removes it. The check is keyed on the hostname and the pid, so it cannot judge a holder whose host was
renamed since, or one in another PID namespace with the same hostname (containers sharing a hostname and a checkout).
Those, a holder on another host and an unreadable file are waited on: after 60 s the command refuses and names the
file; remove it only when no `gco-i18n` command runs. A `sync` refused there has written its outputs but not the
lock, and says to run it again.

A `translate` killed between its writes is completed by the next run. Each batch writes the lock before the catalog,
so a lock temporary left behind was never committed, and the next run discards it; a catalog temporary is renamed
into place only when the lock on disk records its hash, and discarded otherwise.

A killed command can also leave a temporary (`.<name>.tmp`, or `.<name>.<pid>.<id>.tmp`) beside a file it was
writing. `sync` removes a dead writer's from its built directories and leaves a live one's, and each command that
takes a hold first removes the staged holders (`<hold>.<pid>.<id>.tmp`) of waiters on this host killed or
interrupted before it. A hold's steal guard is its name with `.steal.held` for `.held`, in the same folder.
Unanchored lines match them wherever the lock is. Keep both out of git:

```gitignore
.*.tmp
.*.held
```

Products scaffolded before these lines need them added to the root `.gitignore`: the create-gco-app template's root
`gitignore` (gco-devkit#715), gco-iam and nightale.

## Pre-commit

Wire `check` into lefthook, so a commit that leaves the catalogs or a `sync` output stale is refused with the fix:

```yaml
pre-commit:
  commands:
    i18n-check:
      run: pnpm exec gco-i18n check
```

It runs on every commit, with no `glob`: an edit to `.gco.spec.json`, `i18n/` or any `sync` output can make it
fail, and the command is fast enough to need no filter.

Scope shrink runs at `commit-msg`, where the message being written is readable, so a narrowing commit passes on its
own trailer:

```yaml
commit-msg:
  commands:
    i18n-scope:
      run: pnpm exec gco-i18n check --class scope-shrink --base origin/main --message-file {1}
```

A missing `origin/main` is fetched once. `--message-file` needs `--base`; alone it is a usage error (exit 2). Only scope
shrink reads either, so with another `--class` each is a usage error too.

When the base names a remote's branch that is not here, there may be nothing to compare with:

| The repository | Result |
|---|---|
| has no remote at all (a scaffold not pushed yet) | passes, with a notice on stderr |
| has the remote, which answers that it has no such branch (added, nothing pushed yet) | passes, with a notice on stderr |
| has the remote, which cannot be fetched (offline, no access) | refused, exit 2: a network failure never passes a pull request |
| has remotes, none of them the one the base names | refused, exit 2 |

A base with no remote part (`main`) that is not a commit is refused, exit 2.

## Build gates

Both gates read what a build left, never the spec, so they run on any component's output. Each exits 2 when it read
nothing, so a gate that checked nothing never passes.

**`bundle-inputs`** refuses a Worker script built from the product's `i18n/`, a built catalog (`_i18n/`), Astro's
content data store, or FormatJS locale data: a Worker reads all of them through `ASSETS`.

The inputs come from the
esbuild metafile of `wrangler deploy --dry-run --metafile=<f>` (a Worker), or from the record
`@galanov-and-co/i18n/build`'s `bundleInputsPlugin` writes (an Astro server build, which wrangler does not bundle).
A scaffolded website's SSR mode has the plugin write `.astro/bundle-inputs.json`, and `pnpm mode:ssr` ends every
build script with `gco-i18n bundle-inputs --record .astro/bundle-inputs.json`; `pnpm mode:static` takes the gate out
again.
With `--outdir`, the dry run's output directory, it also refuses a script over its gzip budget: `--max-gzip`, else
171,269 bytes for a metafile and 1,234,967 for a record.

```sh
pnpm exec wrangler deploy --dry-run --env production --outdir /tmp/out --metafile=/tmp/meta.json
pnpm exec gco-i18n bundle-inputs --metafile /tmp/meta.json --outdir /tmp/out
```

**`pseudo-scan`** refuses an upload or an exported app that carries a pseudo-locale (`en-XA`, `ar-XB`): a path
segment named for one in any case, such a path written in a file (`/en-XA/`, `en-XA.json`), or the pseudo transform's
sentinel in any file. `--wrangler-log` reads the asset upload list from a `WRANGLER_LOG=debug` dry run's log and scans
the files wrangler would upload, not those `.assetsignore` keeps back. A Worker whose config declares no assets
leaves no upload list, so its log is read with `--no-assets`: the log must be at debug level and show no assets
directory read, the script is read from `--upload-form` alone (which must hold the part `metadata` names as its main
module), and the upload counts 0 files. `--upload-form` reads the script wrangler would
upload from the form the dry run writes to `--outfile`, the body a deploy sends: each part is scanned under its name,
the `metadata` part included. Each `--dir` scans every file under it. `--build-output` scans what
`cf deploy --prebuilt` uploads from a Vite-built website's Build Output root (`.cloudflare/output/v1/`, or a release's
`dist/<env>/`): the entry Worker's assets minus what its `.assetsignore` keeps back, and its bundle, source maps left
out. A cf dry run prints only a count of the assets, so the tree is walked; the files `.assetsignore` keeps back are
the ignored ones below. It takes no `--wrangler-log` or `--upload-form`.

A source-map part of the form (`application/source-map`, uploaded under `upload_source_maps`) is not read. A map's
`sourcesContent` is source text, comments included, that is never executed and never served to a person; every string
of the script it describes is in the script's own part, which is read. What is and is not a source map is its content
type: a Text module named `tiles.map` is a `text/plain` part and is read. The dry run's `--outdir` is not what a
deploy sends: wrangler adds a `README.md` to it and, when it bundles, each source map, uploaded or not, while a
`no_bundle` Worker's uploaded map is in the form alone. A `--dir` over it reads every file there, source maps included.

A path written in a file is not a finding when the whole quoted string holding it names a file the same dry run
ignored. An Astro SSR build lists every `public/` file in its server manifest, the pseudo
catalogs among them, and a request for one is a 404. The string is read from the assets root, with one leading `/`
dropped; a base is not stripped, because Astro writes it into the manifest (`"/main/_i18n/en-XA.json"`) and wrangler
into the ignored path (`main/_i18n/en-XA.json`) alike. A link to `/en-XA/`, a path inside a longer string, and a path
to a catalog that was uploaded stay findings, and so does every upload path and sentinel. This holds for the upload,
the form's parts and each `--dir` alike. Without `--wrangler-log` nothing is known to be ignored, so every path
written in a file is a finding.

```sh
WRANGLER_LOG=debug pnpm exec wrangler deploy --dry-run --env production --outdir /tmp/out --outfile /tmp/upload.form > /tmp/wrangler.log 2>&1
pnpm exec gco-i18n pseudo-scan --wrangler-log /tmp/wrangler.log --upload-form /tmp/upload.form
EXPO_PUBLIC_APP_ENV=production EXPO_OFFLINE=1 pnpm exec expo export --clear --no-bytecode --platform ios --output-dir /tmp/ios
pnpm exec gco-i18n pseudo-scan --dir /tmp/ios
```

In CI, set `enable-pseudo-scan: true` on gco-devkit's `gco-website-ci`, `gco-workers-ci` and `gco-mobile-ci`
reusables (the PR scan) and on `gco-website-deploy-production` and `gco-workers-deploy` (the deploy scan, which
fails the deploy; the Worker's only for `environment: production`). They run the `pseudo-scan` composite action, which
needs this package among the product's devDependencies. The action dry-runs `wrangler.toml` for the environment; it
refuses a dist/ holding a Wrangler SSR build (`server/wrangler.json`, from the Astro adapter before version 15). It
passes `--no-assets` only when all three hold: the product's wrangler, through its unstable `unstable_readConfig` and
following the `.wrangler/deploy` redirect as the dry run does, reads the config as declaring neither assets nor a
Workers Sites bucket; the dry run wrote an upload form; and the installed gco-i18n has `--no-assets`. Otherwise the flag is not
passed, and a log without an upload list exits 2.

A website with `cloudflare.config.ts`, built by the Cloudflare Vite plugin, is scanned with `--build-output` and no
wrangler run: in a release, the Build Output for the environment (`dist/<env>/[<name>/]`, which must have been built in
that mode); in a pull-request build, `.cloudflare/output/v1/`. `gco-website-ci` scans it in its build job, after
a production build of its own, and its lint job's scan skips such a website. `--build-output` needs this package at
8.1.0 or later.

The action runs the two commands above. Where it cannot read the form it reads the whole outdir with `--dir`, source
maps included: when the dry run wrote no form, and when the product's `gco-i18n` predates `--upload-form` (the action
moves with gco-devkit's `v1` tag, the tool with the product's lockfile).
