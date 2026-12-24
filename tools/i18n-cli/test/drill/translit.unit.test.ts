/** The transliteration comparison: UDHR elements, words, the word-level alignment and the Serbian inverse table. */
import { describe, expect, it } from 'vitest';

import { align, compare, serbianToCyrillic, udhrElements, words } from '../../drill/translit.js';

describe('transliteration check', () => {
  it('reads title, para and listitem text in document order', () => {
    expect(udhrElements('<udhr><title>T</title><article><para>A <i>b</i> &amp; c</para><orderedlist><listitem><para>d</para></listitem></orderedlist></article></udhr>')).toEqual(['T', 'A b & c', 'd']);
  });

  it('folds case, unifies apostrophes and drops punctuation and digits', () => {
    expect(words('Koʻrsatmasi, ko‘rsatmasi 217 (III) — eʼlon!')).toEqual(['koʼrsatmasi', 'koʼrsatmasi', 'iii', 'eʼlon']);
  });

  it('aligns by word edit distance, listing each substitution, insertion and deletion', () => {
    expect(align(['a', 'b', 'c'], ['a', 'x', 'c', 'd'])).toEqual({ distance: 2, edits: [{ ref: 'b', hyp: 'x' }, { ref: null, hyp: 'd' }] });
    const same = compare('control', ['one two'], ['One, two.']);
    expect([same.distance, same.perThousand]).toEqual([0, 0]);
    expect(compare('one in four', ['a b c d'], ['a b c e']).perThousand).toBe(250);
    expect(() => compare('uneven', ['a'], [])).toThrow(/1 reference elements against 0/);
  });

  it('inverts the Serbian table, digraphs first', () => {
    expect(serbianToCyrillic('Ljubav, njiva i džep')).toBe('Љубав, њива и џеп');
  });
});
