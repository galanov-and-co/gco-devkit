import { describe, expect, it } from 'vitest';

import { negotiateLocale } from './negotiate-locale.ts';

const locales = ['en', 'de', 'pt-BR'] as const;

describe('negotiateLocale', () => {
  it.each([
    ['uses the default when neither preference is supplied', {}, 'en'],
    [
      'lets a valid cookie outrank a contradictory header',
      { cookie: 'de', header: 'en;q=1' },
      'de',
    ],
    ['canonicalizes a cookie alias before matching it', { cookie: 'deu', header: 'en' }, 'de'],
    ['orders header ranges by q value', { header: 'de;q=0.4, en;q=0.8' }, 'en'],
    ['keeps header order when q values tie', { header: 'de;q=0.8, en;q=0.8' }, 'de'],
    ['matches a regional header to a declared language', { header: 'de-CH;q=0.9, en;q=0.8' }, 'de'],
    ['matches a regional declared locale from its language', { header: 'pt;q=1' }, 'pt-BR'],
    ['skips an unsupported cookie and uses the header', { cookie: 'fr', header: 'de' }, 'de'],
    ['falls back after unsupported header values', { header: 'fr-CA, es' }, 'en'],
    ['falls back after malformed header values', { header: 'not_a_locale;q=1, de;q=wat' }, 'en'],
    ['ignores a wildcard header range', { header: '*' }, 'en'],
    ['ignores zero-quality ranges', { header: 'de;q=0, en;q=0' }, 'en'],
  ])('%s', (_description, preferences, expected) => {
    expect(negotiateLocale({ ...preferences, locales, defaultLocale: 'en' })).toBe(expected);
  });
});
