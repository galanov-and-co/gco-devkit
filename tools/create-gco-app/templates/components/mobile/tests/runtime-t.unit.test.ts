/**
 * The message runtime over the app's own catalogs: the default locale's
 * `home.apiCaption` renders with its argument isolated, a key the runtime
 * does not carry throws, and a second call reuses the compiled catalog. A
 * language other than the default compiles against the default's messages,
 * and one that does not compile throws the compiler's problems.
 */
import { MissingMessageError } from '@galanov-and-co/i18n';

import { DEFAULT_LOCALE, SUPPORTED_LOCALES, i18n, runtimeT } from '@/utils/i18n';

const API_BASE_URL = 'http://localhost/api';

describe('runtimeT', () => {
  it('renders a catalog message with its argument between U+2068 and U+2069', () => {
    expect(runtimeT(DEFAULT_LOCALE)('home.apiCaption', { apiBaseUrl: API_BASE_URL })).toBe(
      `API: ⁨${API_BASE_URL}⁩`,
    );
  });

  it('renders every supported locale’s title', () => {
    for (const locale of SUPPORTED_LOCALES) expect(runtimeT(locale)('home.title')).not.toBe('');
  });

  it('throws on a key it does not carry', () => {
    expect(() => runtimeT(DEFAULT_LOCALE)('home.cta')).toThrow(MissingMessageError);
  });

  it('reuses the compiled catalog', () => {
    expect(runtimeT(DEFAULT_LOCALE)).toBe(runtimeT(DEFAULT_LOCALE));
  });

  describe('in a language other than the default', () => {
    beforeAll(() => {
      i18n.addResourceBundle('fr', 'translation', {
        'home.title': 'Accueil',
        'home.apiCaption': 'API : {apiBaseUrl}',
      });
    });

    afterAll(() => {
      i18n.removeResourceBundle('fr', 'translation');
    });

    it('renders its own catalog, argument isolated', () => {
      expect(runtimeT('fr')('home.apiCaption', { apiBaseUrl: API_BASE_URL })).toBe(
        `API : ⁨${API_BASE_URL}⁩`,
      );
    });

    it('throws the compiler’s problems for a language with no catalog loaded', () => {
      expect(() => runtimeT('de')).toThrow(
        'The de messages do not compile: home.title: has no translation',
      );
    });

    it('throws the compiler’s problems for a translation that changes an argument', () => {
      i18n.addResourceBundle('es', 'translation', {
        'home.title': 'Inicio',
        'home.apiCaption': 'API: {url}',
      });
      try {
        expect(() => runtimeT('es')).toThrow(/^The es messages do not compile: home\.apiCaption: /);
      } finally {
        i18n.removeResourceBundle('es', 'translation');
      }
    });
  });
});
