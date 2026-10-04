# The language qualification drill

A one-off run of `gco-i18n translate` over every registry language, kept out of the package (`files` ships `dist`
only). It sets the registry's GlotLID labels and `lid`, proposes exclusions, and measures the experimental quality
checks. The plan is the AI-first localization plan's `phase-12-drill.md`, in gco-wiki.

| Path | What |
|---|---|
| `sample/i18n/en.json` | the sample: 60 labels and buttons, 20 errors, 20 plural or select messages, 20 marketing sentences, and an article in 8 paragraphs, each with context |
| `sample/i18n/brief.md` | the brief every drill call carries |
| `plants.json` | the planted-error pool: 20 items, five per change kind (`negation`, `number`, `entity`, `dropped-clause`), each at least 10 words. The build copies it to `dist/quality/plants.json`, which product runs read |
| `sizes.ts` | each unit's English bytes and words, and each plant's, changed and original |
| `native-text.ts` | step 2: 200 sentences of each language's own Wikipedia (article leads through the MediaWiki API), its edition, or `null` where none has text |
| `macrolanguages.json` | the ISO 639-3 macrolanguages registry codes name, with their members (SIL tables, sha256 recorded), which count as the language itself |
| `labels.ts` | step 3: GlotLID over the native text in the registry script, pooled as `translate` pools; the accepted labels and `lid` |
| `product.ts` | a drill product: the sample, the brief and a spec of the named languages |
| `run.ts` | the runner: `translate` under one go-ahead whose caps are cumulative over every lock it spends in |
| `arms.ts` | step 4–5's arms: back-translation, arm 2 (an independent review of planted translations) and its control, and arm 2's qualification effect |
| `metricx.ts` | arm 3's scorer, MetricX-24 Hybrid in QE mode, in a `uv` child process under the user cache directory; its probe skips a variant whose weights exceed physical memory |
| `arm3.ts` | arm 3: scores the sentence-length units and plants, flags those above the real units' 90th percentile, and runs its qualification effect through the option-C retry `arms.ts` shares |

## Accepted labels and `lid`

`pnpm exec tsx drill/labels.ts <native-text.json> <out.json>` keeps the sentences whose letters are mostly in the
registry script, pools them into passages of at least 60 code points and labels each. The language itself is its
seed label or a member of the macrolanguage it names, in its script, unless that member is another registry
language's seed (`ind_Latn` is not `ms`); a drift language is any other Tier 0–1 language. `lid` goes `off` when
under 80% of passages are itself or a drift language leads. The accepted labels are the most frequent until they
cover 90%, less drift languages' labels; labels with equal counts are taken in label order, so a run is
deterministic. The output records the Node version, the commit and whether the tree was dirty, each language's
edition, and `<out>.passages.json` holds each passage with its label. The registry takes the accepted labels only
where `lid` is on (decisions.md PD-125); step 8 judges language-ID against each language's native baseline,
1 − its accepted labels' cover.

## Sizes

```sh
pnpm exec tsx drill/sizes.ts
```

prints every unit's UTF-8 English bytes and English words, every plant's for both its changed form (which the
translator gets) and its original (which the review and the quality report carry), and the totals. Words are counted as the
tool's error reports count them: each ICU argument is one word, and a plural or select message is read on its
`other` branch. A unit of at least 10 words is sentence-length; the drill's arms judge only those.

The pool's order matters: a product run takes `--plants-per-language` plants at a time in pool order, and the drill
compares plants 1–10 with 11–20, so each half holds two or three of every kind. `test/drill/sample.test.ts` holds
the sample and the pool to this shape.
