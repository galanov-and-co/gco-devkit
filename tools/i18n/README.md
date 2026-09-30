# @galanov-and-co/i18n-tool

`gco-i18n` keeps a product's locale files in step with `.gco.spec.json` and checks its translations. It reads the
`i18n` block of the `maxTier` shape (`@galanov-and-co/i18n`'s registry) and the product catalog in `i18n/`.

```
gco-i18n sync                    write every locale surface; a second run writes nothing
gco-i18n check [--json]          every check class; never calls a model
gco-i18n preflight [--json]      the shared preflight alone (gco-doctor runs it)
gco-i18n lock import --from <lock> [--into <lock>]
                                 merge one lock's translations into another
        --root <dir>             the product root (default: the current directory)
```

Exit 0: nothing to report. Exit 1: problems, printed to stderr (or as `{ "problems": [...] }` on stdout with
`--json`). Exit 2: a usage error, or a lock `lock import` cannot find.

Install it as a root devDependency: `pnpm add -D -w @galanov-and-co/i18n-tool`.

## The product's files

| Path | Written by | Committed |
|---|---|---|
| `i18n/en.json` | you: each key's `message` and `context`, with `maxLength`, `placeholders`, `tone`, `translate: false` | yes |
| `i18n/brief.md` | you: who the product is for and how it speaks | yes |
| `i18n/<tag>.json` | `sync` creates it empty; `translate` fills it | yes |
| `i18n/translate.lock` | `sync` and `translate` | yes |
| `i18n/resolved-sets.json` | `sync`: every component's languages in production | yes |
| frontend and Worker `src/i18n/locales.ts`, `src/i18n/messages.d.ts`, `public/.assetsignore`; frontend `src/i18n/astro-i18n.ts` | `sync` | yes |
| mobile `src/utils/i18n/{locales.ts,messages.d.ts,catalogs.ts,intl-data.ts}`, `expo-locales.json` | `sync` | yes |
| frontend and Worker `public/_i18n/`, frontend `src/i18n/intl/`, mobile `src/utils/i18n/catalogs/`, `native-strings/` | `sync`, built from the catalogs | no: the template's `.gitignore` lists them |

The mobile `intl-data.ts` is built from the tool's own FormatJS install. It names, for each language, the first
`locale-data` file along the language's chain that the tool's FormatJS has. The app then `require`s those files
from its own install.

The tool's FormatJS ranges have the same majors as `@galanov-and-co/i18n`'s peer ranges, so both installs are
releases of the same major. Keep them there.

- If the app's install lacks a file the tool named, the Metro build fails on that `require`. It does not fail
  silently at runtime.
- If the app's install has a closer file than the tool's, the app still gets the file the tool named. That is a
  parent locale's data, which is correct, just less specific.
- Below `@formatjs/intl-datetimeformat` 7.8.0 two languages fail at runtime even though every `require` resolves
  (832 of 832 at 7.5.2). `haw`'s date data throws `TypeError: skeleton.replace is not a function` when
  `loadIntlData('haw')` requires it. `ps`'s registers, but every `new Intl.DateTimeFormat('ps', …)` throws
  `RangeError: Calendar "persian" is not supported`. So the preflight's Versions row refuses an app that ships
  either language while it resolves an older `intl-datetimeformat`. See `@galanov-and-co/i18n`'s README, "Use
  intl-datetimeformat 7.8.0 or later".
- The tool finds a language's date file by trimming the registry's format locale, then the tag. It misses the
  canonical alias that `@galanov-and-co/i18n`'s own lookup follows. `kmr` has no date file of its own. The web page
  and the Worker read `ku`'s through i18n, but the tool finds none for the app. Until gco-devkit#652 gives the tool
  i18n's lookup, the preflight refuses an app that ships `kmr` (tier 2). It names the language, the app and the
  ticket, and `sync` writes nothing.

A web page and a Worker load the FormatJS data `sync` writes, not their own install's. The tool writes that data
with the FormatJS release `@galanov-and-co/i18n` resolves, and an older runtime may reject it. Measured on the data
the tool writes today, for all 218 tags:

- `@formatjs/intl-datetimeformat` 7.5.2, 7.6.0 and 7.6.1 reject every date file 7.8.0 writes; 7.6.2 reads them;
- `@formatjs/intl-numberformat` 9.3.14 and 9.4.0 reject 9.4.3's number data for languages with their own digits
  (`as`, `bho`, `mni-Mtei`, `mr`, `nqo`, `sat`); 9.4.1 reads it;
- `relativeTime` and `list` data read on i18n's lowest admitted releases, 12.3.13 and 8.3.13.

So the Versions row refuses a web page or a Worker whose `intl-datetimeformat` or `intl-numberformat` is older than
the release that wrote the data it gets. A component that gets none of that package's data is not checked.

A committed file `sync` writes is refused by the preflight when edited by hand: change `.gco.spec.json` and run
`sync`. A catalog value edited by hand is refused unless it carries `"manual": true`.

A formatter's rewrite counts as a hand edit, so each component's `.prettierignore` lists the committed files `sync`
writes there. Prettier also reads the `.gitignore`, which covers the built paths. The frontend's list:

```
/src/i18n/locales.ts
/src/i18n/messages.d.ts
/src/i18n/astro-i18n.ts
```

The Worker's is the first two. The mobile app's is `/src/utils/i18n/{locales.ts,messages.d.ts,catalogs.ts,intl-data.ts}`,
one per line, and `/expo-locales.json`.

## The preflight

Every command runs it first and acts only when it finds nothing. It reports every problem at once, each with its
file, key or language, the problem and the fix. The rows run in this order:

1. Installed versions. The product must run the gco-i18n it installed. Each installed `@galanov-and-co/i18n` must
   have the same major as the one the tool compiles with, and no older a minor. A web page or a Worker must resolve
   an `intl-datetimeformat` and an `intl-numberformat` no older than the release that wrote the data `sync` gives
   it. A mobile app that ships `haw` or `ps` must resolve `intl-datetimeformat` 7.8.0 or later. Each reads the
   nearest install from the component's directory up to the product root, as Node and Metro resolve it. A mobile
   app must not ship a language the tool finds no date file for: today `kmr` (gco-devkit#652).
2. The spec.
3. Hand-edited owned files.
4. The catalogs:
   - English messages and contexts;
   - the fields of `en.json`: only `message`, `context`, `maxLength` (a positive whole number), `placeholders`
     (names to descriptions), `tone` (a string) and `translate` (true or false);
   - the brief;
   - unparsable catalogs;
   - the lock.
5. The language files, for `check` and `translate` only, because `sync` writes them.

## `check`

Missing, stale (the English, its context or its limits changed since the value was written, or the value was never
recorded), orphan (a key not in `en.json`, or a catalog no component ships), empty, context-less, invalid (the
compiler's placeholder, plural and tag checks; `maxLength` in code points; the language's script; identical to the
English unless `manual`; a dropped `keep` term; `translate: false` not equal to the English), unreviewed (a `model`
value with no review record), out-of-date `sync` output, and a shipped language over the qualification threshold.
The pseudo-locales skip the script, identical and `keep` checks.

At 216 languages x 1,000 keys `check` takes 0.74 s on an Apple M4 (`pnpm -C tools/i18n bench`; the budget is 3 s).

## `translate.lock`

JSON, keys sorted, one record per line, so branches that translate different keys or languages merge cleanly:

```json
{
  "entries": {
    "fr": {
      "home.title": {"kind":"model","review":{"model":"…","provider":"…","result":"pass","row":"balanced"},"source":"…","translator":{"model":"…","provider":"…","row":"balanced"},"value":"…"}
    }
  },
  "files": {
    "frontend/src/i18n/locales.ts": "…"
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
- `files`: the hash of every file the preflight protects: the committed `sync` outputs and the catalogs `translate`
  wrote.
- `languages`: each language's qualification signals and latest verdict, each naming the row that produced it.
- `ledger`: calls and output tokens spent under each owner go-ahead id.

Records are open: a reader keeps a field it does not know. Later versions add fields that way and never change a
field named here.

`lock import` merges the `entries` and `languages` of every non-pseudo language, and the source's hash of each
imported `i18n/<tag>.json`, whose catalog the caller copies beside the lock. It drops the source's ledger and its
other file hashes, prints each changed `<language> <key>`, and writes nothing on a re-import.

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
