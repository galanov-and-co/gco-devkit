/**
 * The language picker's outputs, switched on by its keys in English, as native strings are by native keys: a product
 * without them syncs as before.
 *
 * - Every built catalog of a website or mobile component gains `language.<L>`, L's name in the catalog's language, for
 *   each language L the component ships, and `language.fallback`, the tags named in English, space-separated.
 * - A website gains `src/i18n/picker-table.ts`, committed: the match table of its production set.
 * - A website gains `public/_i18n/offer/<tag>.json`, built: the language offer's three strings, per translated,
 *   non-pseudo shipped language.
 */
import { languageNames, writeMatchTable } from '@galanov-and-co/i18n/build';
import type { CompiledMessage, CompiledSource, SourceCatalog } from '@galanov-and-co/i18n/build';
import path from 'node:path';

import type { Problem } from '../problem.js';
import { EN_FILE } from '../product.js';
import { HEADER, isPseudo } from './output.js';
import type { Output } from './output.js';

/** The label keys whose presence in English switches the picker's outputs on: the website's and the mobile app's. */
export const PICKER_KEYS = ['web.picker.label', 'app.picker.label'] as const;

/** The language offer's strings, in the order of the offer file's fields. */
export const OFFER_KEYS = ['web.offer.line', 'web.offer.link', 'web.offer.close'] as const;

const OFFER_FIELDS = ['line', 'link', 'close'] as const;

const NAME_PREFIX = 'language.';
const FALLBACK_KEY = `${NAME_PREFIX}fallback`;

/** Whether English holds either picker's label: the names go into every website and mobile catalog. */
export const hasPicker = (en: SourceCatalog): boolean => PICKER_KEYS.some((key) => key in en);

/** Whether English holds the website picker's label: a website gets the table and the offer files. */
export const hasWebPicker = (en: SourceCatalog): boolean => PICKER_KEYS[0] in en;

/**
 * English's refusals while the picker is on: a `language.*` key, which a name would overwrite, and an offer message
 * with an argument or a tag, which the picker could not show: it sets the text and never formats it.
 */
export function pickerProblems(en: SourceCatalog, source: Pick<CompiledSource, 'shapes'>): Problem[] {
  if (!hasPicker(en)) return [];
  const problems: Problem[] = Object.keys(en)
    .filter((key) => key.startsWith(NAME_PREFIX))
    .map((key) => ({
      file: EN_FILE,
      key,
      problem: "is a language.* key, which sync writes with each shipped language's name while the language picker's keys are in English.",
      fix: `rename the key in ${EN_FILE}.`,
    }));
  if (!hasWebPicker(en)) return problems;
  for (const key of OFFER_KEYS) {
    const shape = source.shapes[key];
    if (shape === undefined || (shape.args.size === 0 && shape.tags.size === 0)) continue;
    problems.push({
      file: EN_FILE,
      key,
      problem: "has an argument or a tag; the language offer's strings are plain text, which the picker sets and never formats.",
      fix: `write it as plain text in ${EN_FILE}.`,
    });
  }
  return problems;
}

/** A copy of `page`'s compiled catalog with every shipped language's name in `page`'s language, and the fallbacks. */
export function namedCatalog(
  catalog: Readonly<Record<string, CompiledMessage>>,
  page: string,
  shipped: readonly string[],
): Record<string, CompiledMessage> {
  const { names, fallback } = languageNames(page, shipped);
  const named: Record<string, CompiledMessage> = { ...catalog };
  for (const tag of shipped) named[`${NAME_PREFIX}${tag}`] = names[tag]!;
  named[FALLBACK_KEY] = fallback.join(' ');
  return named;
}

/**
 * English with a plain message for `language.<tag>` per tag and for `language.fallback`, for `generateTypes`: the
 * names are text, so each key types with no parameters and no tags. The messages are placeholders, never written.
 */
export function namedSource(en: SourceCatalog, tags: Iterable<string>): SourceCatalog {
  const names: Record<string, SourceCatalog[string]> = {};
  for (const key of [...new Set(tags)].map((tag) => `${NAME_PREFIX}${tag}`).concat(FALLBACK_KEY)) {
    names[key] = { message: 'name', context: 'A language name sync writes.' };
  }
  return { ...en, ...names };
}

/** The committed module a website's picker script imports its match table from, over its production set. */
export function pickerTableModule(production: readonly string[]): string {
  const table = writeMatchTable(production).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `${HEADER}\nexport const MATCH_TABLE = '${table}';\n`;
}

/**
 * The offer files under `dir`: for each non-pseudo shipped language whose compiled catalog holds all three offer
 * messages as text, `{line, link, close}`. A language missing one gets no file; `check` reports the missing translation.
 */
export function offerFiles(
  dir: string,
  shipped: readonly string[],
  compiled: (tag: string) => Readonly<Record<string, CompiledMessage>>,
): Output[] {
  return shipped
    .filter((tag) => !isPseudo(tag))
    .flatMap((tag) => {
      const catalog = compiled(tag);
      const texts = OFFER_KEYS.map((key) => catalog[key]);
      if (!texts.every((text): text is string => typeof text === 'string')) return [];
      const offer = Object.fromEntries(OFFER_FIELDS.map((field, i) => [field, texts[i]]));
      return [{ file: path.posix.join(dir, `${tag}.json`), content: JSON.stringify(offer), kind: 'built' as const }];
    });
}
