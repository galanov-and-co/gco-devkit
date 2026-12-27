import { describe, expect, it } from 'vitest';

import { briefFor, pluralCategories, translatePrompt } from '../../src/translate/brief.js';
import { PROMPT_CASES, requestsOf } from './prompts.js';

describe('brief', () => {
  for (const [fixture, tag] of PROMPT_CASES) {
    it(`${fixture} ${tag}: the first translate prompt equals its snapshot`, async () => {
      const [first] = await requestsOf(fixture, tag);
      expect(first?.kind).toBe('translate');
      await expect(first?.prompt).toMatchFileSnapshot(`./__snapshots__/brief/${fixture}.${tag}.md`);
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

  it('a catalog that holds only copies gives the same first prompt as an empty one', () => {
    const en = {
      'brand.name': { message: 'Nightale', context: 'The product.', translate: false },
      'home.a': { message: 'A', context: 'a' },
      'home.b': { message: 'B', context: 'b' },
    };
    const items = [{ key: 'home.a', english: 'A', context: 'a' }];
    const prompt = (catalog: Record<string, string>): string =>
      translatePrompt(briefFor({ en, product: 'P', keep: [], catalog }, 'fr', { keys: ['home.a'], features: ['home'] }), items);
    expect(prompt({ 'brand.name': 'Nightale' })).toBe(prompt({}));
    expect(prompt({})).toContain('None yet.');
    // Beside a translation a copy is listed with it.
    expect(prompt({ 'brand.name': 'Nightale', 'home.b': 'Bé' })).toContain('"brand.name": "Nightale"');
  });

  it('names the plural categories the registry allows', () => {
    expect(pluralCategories('gn')).toEqual(['other']);
    expect(pluralCategories('ru')).toEqual(['one', 'few', 'many', 'other']);
  });
});
