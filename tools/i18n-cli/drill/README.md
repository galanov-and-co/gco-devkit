# The language qualification drill

A one-off run of `gco-i18n translate` over every registry language, kept out of the package (`files` ships `dist`
only). It set the registry's GlotLID labels and `lid`, proposed exclusions, and measured two experimental quality
checks, error reports and planted errors, and two arms that look for what the reviewer missed.

The drill is finished and its recorded results stand. Its locks carry the row labels `translate` wrote when it ran,
`high-intelligence` and `max-intelligence`; `translate` writes `high` and `max`. Three modules read a row label:
`evidence.ts` (a batch counts as `cannot`, and a retry is found, by the retry row's label), `arms.ts` (`retriedOn`,
which `arm3.ts`, `rereview.ts` and its own entry point use) and `rereview.ts` (a verdict's row label). On a drill
directory made with the older labels they find no key retried and count no batch `cannot` by that rule. Where that
drill retried a key this is not its result, and `rereview.ts` would spend calls on such keys as first pass or refuse
before any call, so the three are not run on a directory made with the older labels.

| Path | What |
|---|---|
| `sample/i18n/en.json` | the sample: 60 labels and buttons, 20 errors, 20 plural or select messages, 20 marketing sentences, and an article in 8 paragraphs, each with context |
| `sample/i18n/brief.md` | the brief every drill call carries |
| `plants.json` | the planted-error pool: 20 items, five per change kind (`negation`, `number`, `entity`, `dropped-clause`), each at least 10 words. |
| `plant-pool.ts` | the plant pool's reader and the insertion of plants into a language's batches, in pool order |
| `spans.ts` | an error report's span shape, severities and weights, and the English word count of a unit |
| `batches.ts` | the sample's batches, alone and with 20 plants, with each batch's estimated output tokens |
| `sizes.ts` | each unit's English bytes and words, and each plant's, changed and original |
| `native-text.ts` | 200 sentences of each language's own Wikipedia (article leads through the MediaWiki API), its edition, or `null` where none has text |
| `macrolanguages.json` | the ISO 639-3 macrolanguages registry codes name, with their members (SIL tables, sha256 recorded), which count as the language itself |
| `labels.ts` | GlotLID over the native text in the registry script, pooled per language by `translate`'s `passages()`; the accepted labels and `lid` |
| `product.ts` | a drill product: the sample, the brief and a spec of the named languages |
| `run.ts` | the runner: `translate` under one go-ahead whose caps are cumulative over every lock it spends in; it stops a run whose routing is not cross-provider, or under `--cross-model` (a run on one provider) one where a model reviews its own first-pass translation (round 2 re-reviews the reviewer's own correction on the same cell); after the run it reads the same rule back from the lock |
| `arms.ts` | back-translation, arm 2 (an independent review of planted translations) and its control, and arm 2's qualification effect |
| `metricx.ts` | arm 3's scorer, MetricX-24 Hybrid in QE mode, in a `uv` child process under the user cache directory; its probe skips a variant whose weights exceed physical memory |
| `arm3.ts` | arm 3: scores the sentence-length units and plants, flags those above the real units' 90th percentile, and runs its qualification effect through the retry on the retry row that `arms.ts` shares |
| `arms-sample.ts` | the arms' sample: 36 Tier 2–3 languages drawn by stratum (tier and script group) under the seed, and its extension by 18 |
| `bars.ts` | the quality checks' bars: error reports, plants, M and each arm's limbs (a)–(d), each limb with its figures, and the verdicts |
| `evidence.ts` | the bars' input from the drill's quality reports, locks, the arms' records and arm 3's scores |
| `bar-run.ts` | the bar run: judges and writes the verdicts before any qualification-effect call, and names the arms the effect may run for |
| `lid-rates.ts` | the language-ID failure rate per language in passages, from the final catalogs, the native baseline's unit; `--all` labels Tiers 0–1 for drift |
| `report.ts` | the drill's report: signals with the row behind each, the proposal (the language-ID limb against the native baseline), drift, the threshold distribution and the both-row comparison |
| `rereview.ts` | the re-review: the drill's final translations reviewed again on Claude alone, each key by the cell that translated it, with the corrective language-ID pass and the retry on the retry row; its lock and catalogs are a product root `lid-rates.ts` and `report.ts`'s `judge()` read; a language saves only after its lock reads back free of self-review, so a resume redoes one that stopped there |
| `translit.ts` | `uz-Cyrl` and `sr-Latn` transliteration against the UDHR's parallel editions, per 1,000 words |

## Accepted labels and `lid`

`pnpm exec tsx drill/labels.ts <native-text.json> <out.json>` keeps the sentences whose letters are mostly in the
registry script, pools them into passages of at least 60 code points and labels each. The language itself is its
seed label or a member of the macrolanguage it names, in its script, unless that member is another registry
language's seed (`ind_Latn` is not `ms`), or a label `RULED_ITSELF` in `labels.ts` names (`tet_Latn` for tet,
`tzm_Tfng` for zgh); a drift language is any other Tier 0–1 language. `lid` goes `off` when
under 80% of passages are itself or a drift language leads. The accepted labels are the most frequent until they
cover 90%, less drift languages' labels; labels with equal counts are taken in label order, so a run is
deterministic. The output records the Node version, the commit and whether the tree was dirty, each language's
edition, and `<out>.passages.json` holds each passage with its label. The registry takes the accepted labels only
where `lid` is on, since language-ID never reads an `off` language's labels; `report.ts` judges language-ID against
each language's native baseline,
1 − its accepted labels' cover.

## Sizes

```sh
pnpm exec tsx drill/sizes.ts
```

prints every unit's UTF-8 English bytes and English words, every plant's for both its changed form (which the
translator gets) and its original (which the review and the quality report carry), and the totals. Words are counted
as the tool's error reports counted them (`drill/spans.ts`): each ICU argument is one word, and a plural or select
message is read on its `other` branch. A unit of at least 10 words is sentence-length; the drill's arms judge only
those.

The pool's order matters: the drill's runs took their plants in pool order (`drill/plant-pool.ts`), and the drill
compares plants 1–10 with 11–20, so each half holds two or three of every kind. `test/drill/sample.unit.test.ts` holds
the sample and the pool to this shape.

## Bars and verdicts

The bars are fixed in `bars.ts`, limb by limb with each limb's figures. Two of its rules were changed after the drill
had run: when a plant counts as judged (below), and a language with an empty half, which is left out of the error
reports' split-half score and no longer scored 0 there. `bar-run.ts bars` judges the error-report bar, the plants'
bar, M (the plants the reviewer missed in the arms' sample) and each arm's limbs (a)–(c), writes them to its `--out`
file, and only then may `bar-run.ts effect-arms` name an arm for its qualification effect: one that failed any limb
gets no effect call. The arms draw their sample from the Tier 2–3 languages a model translates, 139 in the drill.
With M under 30 once its top language's share is dropped, the sample extends by 18; at all 139 still under 30, both
arms are left off. An arm's limb (d), its qualification effect, is judged only for an arm that cleared (a)–(c).

The drill kept neither check and left both arms off. Error reports failed limb (c): only fj and os scored at least
C + 5. Plants failed limbs (a), (b) and (c). A plant counts as judged only when its first-pass batch was reviewed and
was not `cannot`, and 111 of 139 languages have at least 18 judged. Only sc missed a judged plant, one of plants
1–10, so the split-half correlation is undefined and 1 language, 0.7% of the 139, ranks below the pooled rate. Both
arms are off because M held 1 plant, none without its top language's, at all 139: neither arm made a call on the
full drill, and no qualification effect ran.

The tool adopted neither check and carries neither: `translate` takes no `--experimental-quality-checks` and writes
no quality report, so this tree cannot write the reports these verdicts read. Releases 3.0.0 and 3.0.1 of
`@galanov-and-co/i18n-cli` write them whole, under
`translate --experimental-quality-checks <list> --quality-report <path>`: the call records, the plant records and the
error reports' item records. `evidence.ts` needs all three; it reads the item records for each plant's batch, and so
its judged state, as well as for the error-report scores. What the drill reads of the two checks lives here: the
plant pool and plant insertion in `plant-pool.ts`, the span shape, weights and word count in `spans.ts`.

A language's language-ID failure rate is counted in passages (`lid-rates.ts`): one failed passage marks all its keys,
so a key count inflates the rate and its Wilson n. A language whose native baseline (1 − its accepted labels' cover
on native text) is under 5% is judged by the limb as written; one at or above it is proposed on language-ID only
when its rate's Wilson 95% lower bound exceeds the baseline; one with no native text in its own variety is never
proposed on language-ID alone.

## Exclusions

The drill moved 20 languages from the registry's `languages` to `excluded`, with no cap on their number: 12 on a
`cannot` verdict (ab, ady, av, bua, ch, din, guc, kg, kl, mos, nhe, nv) and 8 on the language-ID limb (ban, ceb, co,
diq, gl, pa-Arab, pcm, war). Each entry's `reason` names its Tier and the drill's cause, and gives the Claude-only
sample (40 units on `max-intelligence`) beside it; a Codex dispute is noted where the full drill had one, never as
the cause.

The re-review (`rereview.ts`) judged 34 more, the remaining dispute targets and the Claude-only sample's new flags,
with `judge()`, and moved 4: chr on a `cannot` verdict, ay and kv on disputes, and ty on the language-ID limb. Their
reasons give the re-review's figures beside the drill's and the sample's. sat and yue-Hant, proposed on keys an Opus
reply that did not parse left without a judgement, were re-reviewed again in full and stay: every reply parsed, and
no limb fired.

One more is excluded on `translate`'s own threshold and not on `judge()`: kbp passed the drill and the re-review
(0 of 128 keys disputed, verdict usable), and the retry row of the scaffold template's translation run returned
`cannot` for its 19 keys. Its reason names that run and gives the drill's figures beside it. All 25 are entries of
`excluded` in `packages/i18n/registry/languages.yaml`, each with its `reason` and `evidence`.
