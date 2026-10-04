/**
 * The drill's language-ID failure rate per language, counted in passages (decisions.md PD-125 item 1, the S-B
 * ruling): each `lid: on` Tier 2–3 language's final catalog, as literal text in `en.json` order, pooled by
 * `passages()` as `translate` pools it, labelled by GlotLID and compared with the registry's accepted labels. A
 * passage outside them has failed; the rate and its Wilson 95% bounds are over passages, the native baseline's unit.
 *
 * `pnpm exec tsx drill/lid-rates.ts <out.json> <product root>…` writes `{ rates, rows }`: `rates` maps each tag to
 * its rate (the bars' `lidRates`), `rows` carries the counts, bounds and each failed passage's label.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { compileSource, compileTranslation } from '@galanov-and-co/i18n/build';
import type { SourceCatalog } from '@galanov-and-co/i18n/build';
import { getLanguage } from '@galanov-and-co/i18n/registry';

import { textOf } from '../src/check/validate.js';
import { acceptedLabels, labelled, passages } from '../src/translate/lid/index.js';
import type { LanguageId } from '../src/translate/lid/index.js';
import { wilson } from './bars.js';

export interface LidRow {
  readonly tag: string;
  readonly passages: number;
  readonly failed: number;
  /** Failed passages over passages; null with no passage. */
  readonly rate: number | null;
  readonly lower: number | null;
  readonly upper: number | null;
  readonly labels: readonly { readonly keys: readonly string[]; readonly label: string; readonly p: number }[];
}

/** One product's final catalogs for `tags`, as `{ key, text }` literal text in `en.json` order. */
export function literalTexts(root: string, tags: readonly string[]): Record<string, { key: string; text: string }[]> {
  const en = JSON.parse(readFileSync(path.join(root, 'i18n/en.json'), 'utf8')) as SourceCatalog;
  const source = compileSource(en);
  const out: Record<string, { key: string; text: string }[]> = {};
  for (const tag of tags) {
    const catalog = JSON.parse(readFileSync(path.join(root, `i18n/${tag}.json`), 'utf8')) as Record<string, string>;
    out[tag] = Object.keys(en).flatMap((key) => {
      const value = catalog[key];
      if (value === undefined) return [];
      const compiled = compileTranslation({ [key]: value }, { locale: tag, source });
      return [{ key, text: textOf(compiled.catalog[key]) }];
    });
  }
  return out;
}

/** Labels each language's passages; the tags `translate` labels only (Tiers 2–3, `lid: on`). */
export async function lidRates(lid: LanguageId, texts: Readonly<Record<string, readonly { key: string; text: string }[]>>): Promise<LidRow[]> {
  const rows: LidRow[] = [];
  for (const [tag, values] of Object.entries(texts)) {
    if (!labelled(tag)) continue;
    const pooled = passages(values);
    const answers = pooled.length === 0 ? [] : await lid.label(pooled.map((p) => p.text), tag);
    const accepted = acceptedLabels(tag);
    const labels = pooled.map((p, i) => ({ keys: p.keys, label: answers[i]?.label ?? 'none', p: answers[i]?.p ?? 0 }));
    const failed = labels.filter((l) => !accepted.includes(l.label)).length;
    const bounds = pooled.length === 0 ? null : wilson(failed, pooled.length);
    rows.push({
      tag,
      passages: pooled.length,
      failed,
      rate: pooled.length === 0 ? null : failed / pooled.length,
      lower: bounds?.lower ?? null,
      upper: bounds?.upper ?? null,
      labels: labels.filter((l) => !accepted.includes(l.label)),
    });
  }
  return rows;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [out, ...roots] = process.argv.slice(2);
  if (out === undefined || roots.length === 0) throw new Error('usage: tsx drill/lid-rates.ts <out.json> <product root>…');
  const { readLock } = await import('../src/lock/format.js');
  const { glotlid } = await import('../src/translate/lid/runtime.js');
  const { modelPath } = await import('../src/translate/lid/model.js');
  const lid = await glotlid(modelPath());
  const startedAt = new Date().toISOString();
  const rows: LidRow[] = [];
  try {
    for (const root of roots) {
      const tags = Object.keys(readLock(path.join(root, 'i18n/translate.lock')).languages).filter((t) => getLanguage(t) !== undefined && labelled(t));
      rows.push(...(await lidRates(lid, literalTexts(root, tags))));
    }
  } finally {
    await lid.close();
  }
  const rates = Object.fromEntries(rows.flatMap((r) => (r.rate === null ? [] : [[r.tag, r.rate]])));
  writeFileSync(out, `${JSON.stringify({ startedAt, finishedAt: new Date().toISOString(), node: process.version, model: modelPath(), roots, rates, rows }, null, 1)}\n`);
  process.stdout.write(`${rows.length} languages labelled, ${rows.filter((r) => r.failed > 0).length} with a failed passage\n`);
}
