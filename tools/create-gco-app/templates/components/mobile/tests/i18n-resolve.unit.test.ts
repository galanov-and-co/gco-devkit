/**
 * Language resolution through the registry's `match`, over a fixed language
 * set so the test does not move with the product's `.gco.spec.json`.
 */
import { I18nError } from '@galanov-and-co/i18n';

import { appMode } from '@/utils/i18n/mode';
import { linkedLanguage, resolveLanguage } from '@/utils/i18n/resolve';

jest.mock('@/utils/i18n/locales', () => ({
  DEFAULT_LOCALE: 'en',
  LOCALES: ['ar', 'de', 'en', 'fr', 'pt', 'pt-PT', 'zh-Hans', 'zh-Hant', 'en-XA', 'ar-XB'],
}));

describe('resolveLanguage', () => {
  it('puts the stored choice before the device', () => {
    expect(resolveLanguage('fr', ['de-DE'], 'production')).toBe('fr');
  });

  it('falls back by region and script', () => {
    expect(resolveLanguage(undefined, ['de-CH'], 'production')).toBe('de');
    expect(resolveLanguage(undefined, ['pt-BR'], 'production')).toBe('pt');
    expect(resolveLanguage(undefined, ['pt-AO'], 'production')).toBe('pt-PT');
    expect(resolveLanguage(undefined, ['zh-TW'], 'production')).toBe('zh-Hant');
  });

  it('walks the device list in order and answers en when nothing ships', () => {
    expect(resolveLanguage(undefined, ['sw-KE', 'fr-CA'], 'production')).toBe('fr');
    expect(resolveLanguage(undefined, ['sw-KE'], 'production')).toBe('en');
    expect(resolveLanguage('xx', [], 'production')).toBe('en');
  });

  it('serves a pseudo-locale only by its exact tag, and never in production', () => {
    expect(resolveLanguage('en-XA', [], 'development')).toBe('en-XA');
    expect(resolveLanguage('ar-XB', [], 'staging')).toBe('ar-XB');
    expect(resolveLanguage('en-XA', ['fr'], 'production')).toBe('fr');
  });

  it('passes over a pseudo-locale in production, stored or from the device, however it is spelt', () => {
    // The matcher reads each of these as `ar` (or `fr`); production goes on to the next signal instead.
    for (const tag of ['ar-XB', 'ar-Arab-XB', 'AR-xb', 'ar-XB-u-nu-latn', ' ar-XB ', 'fr-XA']) {
      expect(resolveLanguage(tag, ['de-DE'], 'production')).toBe('de');
      expect(resolveLanguage(undefined, [tag, 'de-DE'], 'production')).toBe('de');
      expect(resolveLanguage(tag, [], 'production')).toBe('en');
    }
    expect(resolveLanguage('ar-EG', ['de-DE'], 'production')).toBe('ar');
    expect(resolveLanguage(undefined, ['ar-u-nu-latn', 'de-DE'], 'production')).toBe('ar');
  });
});

describe('linkedLanguage', () => {
  it('resolves a link tag like a stored choice', () => {
    expect(linkedLanguage('de-AT', 'production')).toBe('de');
    expect(linkedLanguage('en-XA', 'development')).toBe('en-XA');
  });

  it('does nothing for a pseudo-locale in production', () => {
    expect(linkedLanguage('en-XA', 'production')).toBeUndefined();
    expect(linkedLanguage('ar-XB', 'production')).toBeUndefined();
  });

  it('does nothing for a pseudo-locale in production, however the link spells it', () => {
    // The matcher reads each of these as `ar` (or `fr`), so a check for the exact tag let the link through.
    for (const tag of ['ar-Arab-XB', 'AR-xb', 'ar-XB-u-nu-latn', ' ar-XB ', 'fr-XA']) {
      expect(linkedLanguage(tag, 'production')).toBeUndefined();
    }
    expect(linkedLanguage('ar-EG', 'production')).toBe('ar');
    expect(linkedLanguage('ar-u-nu-latn', 'production')).toBe('ar');
  });

  const MODES = ['production', 'staging', 'development'] as const;
  // `match` answers `en` for each of these: stored, it would be a choice of English nobody made.
  const UNSHIPPED = ['sw', 'sw-KE', 'und', 'iw', 'nb', 'xx', 'en_US', 'not a tag', ''];
  // The control: English itself, however it is spelt, is a language the app ships.
  const ENGLISH = ['en', 'EN', 'en-GB', ' EN-us ', 'en-u-nu-latn', 'en-Latn-US'];

  it.each(MODES.flatMap((mode) => UNSHIPPED.map((tag) => [mode, tag] as const)))(
    'does nothing for a language the app does not ship (%s, %j)',
    (mode, tag) => {
      expect(linkedLanguage(tag, mode)).toBeUndefined();
    },
  );

  it.each(MODES.flatMap((mode) => ENGLISH.map((tag) => [mode, tag] as const)))(
    'answers English for a link to English (%s, %j)',
    (mode, tag) => {
      expect(linkedLanguage(tag, mode)).toBe('en');
    },
  );
});

describe('appMode', () => {
  it('reads EXPO_PUBLIC_APP_ENV, unset meaning development', () => {
    expect(appMode(undefined)).toBe('development');
    expect(appMode('staging')).toBe('staging');
    expect(appMode('production')).toBe('production');
  });

  it('refuses any other value', () => {
    expect(() => appMode('prod')).toThrow(I18nError);
  });
});
