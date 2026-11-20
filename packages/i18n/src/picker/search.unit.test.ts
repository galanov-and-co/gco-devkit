import { describe, expect, it } from 'vitest';

import { fold, searchLanguages } from './search.js';

const ROWS = [
  { tag: 'de', own: 'Deutsch', name: 'German' },
  { tag: 'en', own: 'English', name: 'English' },
  { tag: 'es', own: 'Español', name: 'Spanish' },
  { tag: 'fr', own: 'Français', name: 'French' },
  { tag: 'hi', own: 'हिन्दी', name: 'Hindi' },
  { tag: 'is', own: 'Íslenska', name: 'Icelandic' },
  { tag: 'pt-PT', own: 'Português (Portugal)', name: 'European Portuguese' },
  { tag: 'vi', own: 'Tiếng Việt', name: 'Vietnamese' },
];

const tags = (query: string): string[] => searchLanguages(ROWS, query).map(({ tag }) => tag);

describe('searchLanguages', () => {
  it('ranks word-start matches before substring matches, each group in list order', () => {
    // Íslenska and the `is` tag start a word; English, Spanish and Français only contain "is".
    expect(tags('is')).toEqual(['is', 'en', 'es', 'fr']);
  });

  it('matches the own name, the page-language name and the tag', () => {
    expect(tags('deutsch')).toEqual(['de']);
    expect(tags('german')).toEqual(['de']);
    expect(tags('pt-pt')).toEqual(['pt-PT']);
    expect(tags('portugal')).toEqual(['pt-PT']);
  });

  it('folds case and Latin accents on both sides', () => {
    expect(tags('FRANCAIS')).toEqual(['fr']);
    expect(tags('tieng viet')).toEqual(['vi']);
    expect(tags('Tiếng')).toEqual(['vi']);
  });

  it('keeps Indic marks, so a query without them does not match a name with them', () => {
    expect(fold('हिन्दी')).toBe('हिन्दी');
    expect(tags('हिन्दी')).toEqual(['hi']);
    expect(tags('हनद')).toEqual([]);
  });

  it('counts a match after a mark as inside a word', () => {
    // "न्द" follows the vowel sign ि in हिन्दी: a substring match, not a word start, so it ranks after x though it
    // is given first.
    expect(
      searchLanguages([ROWS[4]!, { tag: 'x', own: 'zz न्द', name: '' }], 'न्द').map(
        ({ tag }) => tag,
      ),
    ).toEqual(['x', 'hi']);
  });

  it('returns nothing for no match and every row, in order, for an empty or blank query', () => {
    expect(tags('zzz')).toEqual([]);
    expect(tags('')).toEqual(ROWS.map(({ tag }) => tag));
    expect(tags('  ')).toEqual(ROWS.map(({ tag }) => tag));
  });

  it('keeps the rows it is given, so a caller gets its own objects back', () => {
    const rows = [{ tag: 'de', own: 'Deutsch', name: 'German', extra: 1 }];
    expect(searchLanguages(rows, 'de')[0]).toBe(rows[0]);
  });
});

describe('the ./picker entry point', () => {
  it('imports in the node environment without touching a browser global', async () => {
    expect(typeof globalThis.document).toBe('undefined');
    const entry = await import('./index.js');
    expect(Object.keys(entry).sort()).toEqual([
      'initLanguagePicker',
      'leanMatch',
      'searchLanguages',
    ]);
  });
});
