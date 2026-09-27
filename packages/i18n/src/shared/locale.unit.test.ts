import { describe, expect, it } from 'vitest';

import { InvalidLocaleTagError } from './errors.js';
import { canonicalizeLocaleTag, isLocaleTag, toLocaleTag } from './locale.js';

describe('isLocaleTag', () => {
  it.each([
    ['en'],
    ['de'],
    ['fil'],
    ['pt-BR'],
    ['de-CH'],
    ['sr-Latn'],
    ['sr-Latn-RS'],
    ['es-419'],
    ['en-XA'],
    ['de-DE-1996'],
  ])('accepts the canonically-spelled tag %s', (tag) => {
    expect(isLocaleTag(tag)).toBe(true);
  });

  it.each([
    ['pt-br'],
    ['PT-BR'],
    ['EN'],
    ['sr-latn-RS'],
    ['sr-LATN-RS'],
    ['de-ch'],
  ])('rejects the mis-cased tag %s', (tag) => {
    expect(isLocaleTag(tag)).toBe(false);
  });

  it.each([
    ['en_US'],
    ['english'],
    ['e'],
    [''],
    ['en-'],
    ['-en'],
    ['en--US'],
    ['en-US-'],
  ])('rejects the malformed tag %s', (tag) => {
    expect(isLocaleTag(tag)).toBe(false);
  });

  it.each([
    ['en-US-u-ca-buddhist'],
    ['de-DE-u-co-phonebk'],
    ['en-t-de'],
    ['en-x-private'],
  ])('rejects %s: an extension sequence is a preference, not a market', (tag) => {
    expect(isLocaleTag(tag)).toBe(false);
  });
});

describe('toLocaleTag', () => {
  it('returns the tag when it is canonical', () => {
    expect(toLocaleTag('pt-BR')).toBe('pt-BR');
  });

  it('throws InvalidLocaleTagError, naming the tag, when it is not', () => {
    expect(() => toLocaleTag('pt-br')).toThrow(InvalidLocaleTagError);
    try {
      toLocaleTag('pt-br');
      expect.unreachable('toLocaleTag accepted a non-canonical tag');
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidLocaleTagError);
      expect((error as InvalidLocaleTagError).name).toBe('InvalidLocaleTagError');
      expect((error as InvalidLocaleTagError).tag).toBe('pt-br');
    }
  });
});

describe('canonicalizeLocaleTag', () => {
  it.each([
    ['pt-br', 'pt-BR'],
    ['PT-BR', 'pt-BR'],
    ['EN', 'en'],
    ['SR-latn-rs', 'sr-Latn-RS'],
    ['de-ch', 'de-CH'],
    ['es-419', 'es-419'],
    ['de-DE-1996', 'de-DE-1996'],
  ])('repairs the casing of %s to %s', (input, expected) => {
    expect(canonicalizeLocaleTag(input)).toBe(expected);
  });

  it.each([['en_US'], ['english'], ['en-US-u-ca-buddhist'], ['en-x-private'], ['']])(
    'returns null for %s: casing is the only thing it repairs',
    (input) => {
      expect(canonicalizeLocaleTag(input)).toBeNull();
    },
  );
});
