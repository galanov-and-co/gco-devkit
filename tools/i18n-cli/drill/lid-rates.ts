/**
 * The drill's language-ID failure rate per language, counted in passages (decisions.md PD-125 item 1, the S-B
 * ruling): each `lid: on` Tier 2–3 language's final catalog, read as `translate` reads it (`readText`: literal text
 * without the product's `keep` terms) in `en.json` order, pooled by `passages()` over the whole catalog at once,
 * labelled by GlotLID and judged by `fails()` as `translate` judges it. The rate and its Wilson 95% bounds are over
 * passages, the native baseline's unit.
 * One pool per language is the drill's own choice (phase-9-translate.md "Language-ID" asks only for passages of
 * at least 60 characters per language; `translate` pools each batch apart, so its passages differ): `labels.ts` pools
 * the native baselines alike.
 *
 * With `--all`, Tiers 0–1 and `lid: off` languages are labelled too, against the same accepted labels, and marked
 * not `counted`: Tiers 0–1 are the drift measurement (Design "D14 sample and retry", "Signals and proposal").
 *
 * `pnpm exec tsx drill/lid-rates.ts [--all] <out.json> <product root>…` writes `{ rates, rows }`: `rates` maps each
 * counted tag to its rate (the bars' `lidRates`), `rows` carries the counts, bounds and each failed passage's label.
 */

import { compileSource, compileTranslation } from '@galanov-and-co/i18n/build';
import type { SourceCatalog } from '@galanov-and-co/i18n/build';
import { getLanguage } from '@galanov-and-co/i18n/registry';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { textOf } from '../src/check/validate.js';
import { readProduct } from '../src/product.js';
import { acceptedLabels, fails, labelled, passages, readText } from '../src/translate/lid/index.js';
import type { LanguageId } from '../src/translate/lid/index.js';
import { wilson } from './bars.js';

export interface LidRow {
  readonly tag: string;
  /** Labelled by `translate` (Tiers 2–3, `lid: on`): the rate counts toward the threshold. */
  readonly counted: boolean;
  readonly passages: number;
  readonly failed: number;
  /** Failed passages over passages; null with no passage. */
  readonly rate: number | null;
  readonly lower: number | null;
  readonly upper: number | null;
  readonly labels: readonly { readonly keys: readonly string[]; readonly label: string; readonly p: number }[];
}

/** The product's `keep` terms (`.gco.spec.json` `i18n.keep`); none when the spec is missing or holds none. */
function keepOf(root: string): readonly string[] {
  const { spec } = readProduct(root);
  const keep = typeof spec === 'string' ? undefined : (spec['i18n'] as { keep?: unknown } | undefined)?.keep;
  return Array.isArray(keep) ? keep.filter((term): term is string => typeof term === 'string') : [];
}

/** One product's final catalogs for `tags`, as `{ key, text }` in `en.json` order: the text `translate` reads (`readText`). */
export function literalTexts(root: string, tags: readonly string[]): Record<string, { key: string; text: string }[]> {
  const en = JSON.parse(readFileSync(path.join(root, 'i18n/en.json'), 'utf8')) as SourceCatalog;
  const source = compileSource(en);
  const keep = keepOf(root);
  const out: Record<string, { key: string; text: string }[]> = {};
  for (const tag of tags) {
    const catalog = JSON.parse(readFileSync(path.join(root, `i18n/${tag}.json`), 'utf8')) as Record<string, string>;
    out[tag] = Object.keys(en).flatMap((key) => {
      const value = catalog[key];
      if (value === undefined) return [];
      const compiled = compileTranslation({ [key]: value }, { locale: tag, source });
      return [{ key, text: readText(textOf(compiled.catalog[key]), keep) }];
    });
  }
  return out;
}

/** Labels each language's passages: the tags `translate` labels (Tiers 2–3, `lid: on`), or with `all` every one. */
export async function lidRates(lid: LanguageId, texts: Readonly<Record<string, readonly { key: string; text: string }[]>>, options: { readonly all?: boolean } = {}): Promise<LidRow[]> {
  const rows: LidRow[] = [];
  for (const [tag, values] of Object.entries(texts)) {
    const counted = labelled(tag);
    if (!counted && options.all !== true) continue;
    const pooled = passages(values);
    const answers = pooled.length === 0 ? [] : await lid.label(pooled.map((p) => p.text), tag);
    const accepted = acceptedLabels(tag);
    const labels = pooled.map((passage, i) => {
      const label = answers[i]?.label ?? 'none';
      return { keys: passage.keys, label, p: answers[i]?.p ?? 0, failed: fails(passage, label, accepted) };
    });
    const failed = labels.filter((l) => l.failed).length;
    const bounds = pooled.length === 0 ? null : wilson(failed, pooled.length);
    rows.push({
      tag,
      counted,
      passages: pooled.length,
      failed,
      rate: pooled.length === 0 ? null : failed / pooled.length,
      lower: bounds?.lower ?? null,
      upper: bounds?.upper ?? null,
      labels: labels.filter((l) => l.failed).map(({ keys, label, p }) => ({ keys, label, p })),
    });
  }
  return rows;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const all = args[0] === '--all';
  const [out, ...roots] = all ? args.slice(1) : args;
  if (out === undefined || roots.length === 0) throw new Error('usage: tsx drill/lid-rates.ts [--all] <out.json> <product root>…');
  const { readLock } = await import('../src/lock/format.js');
  const { glotlid } = await import('../src/translate/lid/runtime.js');
  const { modelPath } = await import('../src/translate/lid/model.js');
  const lid = await glotlid(modelPath());
  const startedAt = new Date().toISOString();
  const rows: LidRow[] = [];
  try {
    for (const root of roots) {
      const tags = Object.keys(readLock(path.join(root, 'i18n/translate.lock')).languages).filter((t) => getLanguage(t) !== undefined && (all || labelled(t)));
      rows.push(...(await lidRates(lid, literalTexts(root, tags), { all })));
    }
  } finally {
    await lid.close();
  }
  const rates = Object.fromEntries(rows.flatMap((r) => (r.rate === null || !r.counted ? [] : [[r.tag, r.rate]])));
  writeFileSync(out, `${JSON.stringify({ startedAt, all, finishedAt: new Date().toISOString(), node: process.version, model: modelPath(), roots, rates, rows }, null, 1)}\n`);
  process.stdout.write(`${rows.length} languages labelled (${rows.filter((r) => r.counted).length} counted), ${rows.filter((r) => r.failed > 0).length} with a failed passage\n`);
}
