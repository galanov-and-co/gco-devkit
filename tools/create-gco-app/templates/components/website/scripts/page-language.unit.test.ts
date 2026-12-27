import { describe, expect, it } from 'vitest';

import { splitLanguage, withoutLanguage, type SiteLanguages } from './page-language.ts';

const site: SiteLanguages = { root: '/', locales: ['en', 'de', 'pt-PT'] };
const sharedHost: SiteLanguages = { root: '/de/', locales: ['en', 'de', 'pt-PT'] };

describe('splitLanguage', () => {
  it.each([
    ['/de/about/', site, { language: 'de', page: '/<language>/about/' }],
    ['/pt-PT', site, { language: 'pt-PT', page: '/<language>/' }],
    ['/about/', site, { page: '/about/' }],
    ['/', site, { page: '/' }],
    // A website named like a language: its own path prefix is not one.
    ['/de/en/about/', sharedHost, { language: 'en', page: '/de/<language>/about/' }],
    ['/de/', sharedHost, { page: '/de/' }],
  ])('%s', (address, languages, expected) => {
    expect(splitLanguage(address, languages)).toEqual(expected);
  });
});

describe('withoutLanguage', () => {
  it('takes the language out of each URL in a message, and out of nothing else', () => {
    expect(
      withoutLanguage('no de page: https://x.test/de/about/ is not https://x.test/en/', site),
    ).toBe('no de page: https://x.test/<language>/about/ is not https://x.test/<language>/');
  });

  it('keeps the punctuation after a URL', () => {
    expect(withoutLanguage('https://x.test/de/: no x-default alternate', site)).toBe(
      'https://x.test/<language>/: no x-default alternate',
    );
    expect(withoutLanguage('https://x.test/de: no x-default alternate', site)).toBe(
      'https://x.test/<language>/: no x-default alternate',
    );
  });
});
