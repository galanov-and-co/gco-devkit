import { describe, expect, it } from 'vitest';

import { DEFAULT_LOCALE, LOCALES, USER_FACING_LOCALES } from '@/i18n/locales';
import { languageRanges, negotiate } from '@/i18n/negotiate';

/** A shipped language without a region, other than the default, so the tests hold for any spec `sync` resolves. */
const OTHER = USER_FACING_LOCALES.find((tag) => tag !== DEFAULT_LOCALE && !tag.includes('-'));
/** A pseudo-locale `sync` resolves for the product; the Worker never answers in one. */
const PSEUDO = LOCALES.find((tag) => !(USER_FACING_LOCALES as readonly string[]).includes(tag));

describe('languageRanges', () => {
  it('orders by quality, then by position', () => {
    expect(languageRanges('de;q=0.5, fr-CH, en;q=0.8, it')).toEqual(['fr-CH', 'it', 'en', 'de']);
  });

  it('drops the wildcard, q=0 and a quality that is not a number from 0 to 1', () => {
    expect(languageRanges('*, fr;q=0, de;q=x, es;q=1.5, it; q=0.3')).toEqual(['it']);
  });

  it('reads an absent or empty header as no preference', () => {
    expect(languageRanges(undefined)).toEqual([]);
    expect(languageRanges('')).toEqual([]);
  });
});

describe('negotiate', () => {
  it('answers in a shipped language the request prefers', () => {
    expect(OTHER).toBeDefined();
    expect(negotiate(`xx, ${OTHER};q=0.9, ${DEFAULT_LOCALE};q=0.5`, 'production')).toBe(OTHER);
  });

  it('takes a regional request to its shipped language', () => {
    expect(negotiate(`${OTHER}-CH`, 'production')).toBe(OTHER);
  });

  it('falls back to the default language when nothing matches', () => {
    expect(negotiate('xx', 'production')).toBe(DEFAULT_LOCALE);
    expect(negotiate(undefined, 'production')).toBe(DEFAULT_LOCALE);
  });

  it.each(['production', 'staging', 'development'] as const)(
    'never answers in a pseudo-locale in %s',
    (mode) => {
      expect(PSEUDO).toBeDefined();
      for (const pseudo of LOCALES.filter(
        (tag) => !(USER_FACING_LOCALES as readonly string[]).includes(tag),
      )) {
        expect(negotiate(`${pseudo}, xx;q=0.5`, mode)).toBe(DEFAULT_LOCALE);
      }
    },
  );
});
