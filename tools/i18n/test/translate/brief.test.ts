import { describe, expect, it } from 'vitest';

import { preflight } from '../../src/preflight/index.js';
import { readProduct } from '../../src/product.js';
import { batches, outputRatio } from '../../src/translate/batch.js';
import { briefFor, itemOf, pluralCategories, translatePrompt } from '../../src/translate/brief.js';
import { plan } from '../../src/translate/plan.js';
import { copyFixture, runSync } from '../helpers.js';

/** Per fixture, a language: `sr` is Tier 1 and `gn` Tier 3; the others Tier 0. */
export const BRIEF_CASES: readonly (readonly [fixture: string, tag: string])[] = [
  ['web-only', 'fr'],
  ['manual-entry', 'fr'],
  ['plurals-other', 'tt'],
  ['transliterated', 'sr'],
  ['tier3', 'gn'],
];

/** The first translate prompt of `tag` in a freshly synced `fixture`, built as `run` builds it. */
function firstPrompt(fixture: string, tag: string): string {
  const root = copyFixture(fixture);
  runSync(root);
  const product = readProduct(root);
  const { ready } = preflight(product, 'translate');
  if (ready === undefined) throw new Error('preflight refused');
  const language = plan(product, ready, { only: [tag] })[0];
  if (language === undefined) throw new Error(`no ${tag}`);
  const [batch] = batches(language.needed, { ratio: outputRatio(tag) });
  if (batch === undefined) throw new Error('no batch');
  const keep = ((product.spec as { i18n: { keep?: string[] } }).i18n.keep ?? []) as string[];
  const context = { en: ready.en, product: product.brief ?? '', keep, catalog: product.catalogs.get(tag) as Record<string, string> };
  const input = briefFor(context, tag, { keys: batch.units.map((u) => u.key), features: batch.features });
  return translatePrompt(input, batch.units.map((u) => itemOf(u)));
}

describe('brief', () => {
  for (const [fixture, tag] of BRIEF_CASES) {
    it(`${fixture} ${tag}: the translate prompt equals its snapshot`, async () => {
      await expect(firstPrompt(fixture, tag)).toMatchFileSnapshot(`./__snapshots__/brief/${fixture}.${tag}.md`);
    });
  }

  it('gives the current catalog but the asked keys, and the other keys of the batch features only', () => {
    const context = {
      en: {
        'home.a': { message: 'A', context: 'a' },
        'home.b': { message: 'B', context: 'b' },
        'other.c': { message: 'C', context: 'c' },
      },
      product: 'P',
      keep: [],
      catalog: { 'home.a': 'old A', 'other.c': { message: 'Ç', manual: true }, 'gone.d': 'D' },
    };
    const input = briefFor(context, 'fr', { keys: ['home.a'], features: ['home'] });
    expect(input.catalog).toEqual({ 'other.c': 'Ç' });
    expect(input.siblings).toEqual([{ key: 'home.b', english: 'B', context: 'b' }]);
  });

  it('names the plural categories the registry allows', () => {
    expect(pluralCategories('gn')).toEqual(['other']);
    expect(pluralCategories('ru')).toEqual(['one', 'few', 'many', 'other']);
  });
});
