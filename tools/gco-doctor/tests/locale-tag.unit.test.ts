/**
 * The well-formed locale tag the `i18n` rule checks a `.gco.spec.json`'s declared locales against.
 */

import { describe, expect, it } from 'vitest';
import { canonicalizeLocaleTag } from '../src/i18n/locale-tag.js';

describe('canonicalizeLocaleTag', () => {
  it.each(['en', 'de', 'pt-BR', 'de-CH', 'zh-Hant-TW'])('accepts %s unchanged', (tag) => {
    expect(canonicalizeLocaleTag(tag)).toBe(tag);
  });

  it.each([
    ['pt-br', 'pt-BR'],
    ['ZH-hant-tw', 'zh-Hant-TW'],
  ])('canonicalizes %s to %s', (raw, canonical) => {
    expect(canonicalizeLocaleTag(raw)).toBe(canonical);
  });

  // `Intl.getCanonicalLocales` passes a 4–8 letter primary subtag through
  // unchanged, so a language NAME is the typo it cannot catch on its own.
  it.each(['english', 'German', 'Deutsch'])('rejects the language name %j', (tag) => {
    expect(canonicalizeLocaleTag(tag)).toBeNull();
  });

  it.each(['en_US', 'e', '', 'de--CH', '42'])('rejects the malformed tag %j', (tag) => {
    expect(canonicalizeLocaleTag(tag)).toBeNull();
  });

  // `en-US-u-ca-buddhist` IS canonical BCP 47. A catalog filename is not the
  // place for a calendar preference, so the stricter shape wins.
  it.each(['en-US-u-ca-buddhist', 'de-DE-u-co-phonebk', 'en-t-de'])(
    'rejects the Unicode extension sequence %j',
    (tag) => {
      expect(canonicalizeLocaleTag(tag)).toBeNull();
    },
  );
});
