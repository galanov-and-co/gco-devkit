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
    expect(resolveLanguage('en-XA', ['fr'], 'production')).toBe('en');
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
