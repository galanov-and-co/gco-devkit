/**
 * A drill product (phase-12-drill.md "Sample"): a directory `translate` runs in, holding the sample's `i18n/en.json`
 * and `i18n/brief.md` and a `.gco.spec.json` whose product set is the languages named, at `maxTier: 3` with every
 * other registry language omitted. It has no components, so it keeps a catalog for each language and pseudo-locale.
 * Each row of a run gets its own product, since `translate` skips a unit its lock already holds.
 *
 * `pnpm exec tsx drill/product.ts <dir> <tag,…>` writes it; the directory must not exist. Then `gco-i18n sync` in it
 * creates the catalogs `translate`'s preflight needs.
 */
import { getLanguage, LANGUAGES } from '@galanov-and-co/i18n/registry';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';


const SAMPLE = new URL('./sample/i18n/', import.meta.url);

/** The spec of a product shipping exactly `tags` beside English. */
export function drillSpec(tags: readonly string[]): Record<string, unknown> {
  const unknown = tags.filter((t) => getLanguage(t) === undefined);
  if (unknown.length > 0) throw new Error(`not registry languages: ${unknown.join(', ')}`);
  const kept = new Set(['en', ...tags]);
  return { i18n: { defaultLocale: 'en', maxTier: 3, omit: LANGUAGES.map((l) => l.code).filter((c) => !kept.has(c)) } };
}

/** Writes the drill product at `dir` for `tags`. @throws when `dir` exists. */
export function writeDrillProduct(dir: string, tags: readonly string[]): void {
  if (existsSync(dir)) throw new Error(`${dir} exists; a drill product is written fresh`);
  mkdirSync(path.join(dir, 'i18n'), { recursive: true });
  writeFileSync(path.join(dir, '.gco.spec.json'), `${JSON.stringify(drillSpec(tags), null, 2)}\n`);
  for (const file of ['en.json', 'brief.md']) copyFileSync(new URL(file, SAMPLE), path.join(dir, 'i18n', file));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir, tags] = process.argv.slice(2);
  if (dir === undefined || tags === undefined) throw new Error('usage: tsx drill/product.ts <dir> <tag,…>');
  writeDrillProduct(path.resolve(dir), tags.split(',').filter((t) => t !== ''));
}
