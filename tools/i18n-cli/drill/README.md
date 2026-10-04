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
