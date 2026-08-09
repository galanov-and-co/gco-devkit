/**
 * Unit test for `src/utils/i18n/resolve-locale.ts` — the three resolution paths
 * `portfolio/rules/i18n.md` §1 names: exact match, region fallback (`de-CH` → `de`),
 * and unsupported → `defaultLocale`.
 *
 * The middle path is the one worth a test: skipping it and falling straight to
 * the default is not a crash, it is an app that silently speaks English to a
 * device whose language it actually ships.
 */
import { resolveLocale } from '@/utils/i18n/resolve-locale';

const SUPPORTED = ['en', 'de', 'pt-BR'];

describe('resolveLocale', () => {
  it('takes an exact match', () => {
    expect(resolveLocale(['de'], SUPPORTED, 'en')).toBe('de');
    expect(resolveLocale(['pt-BR'], SUPPORTED, 'en')).toBe('pt-BR');
  });

  it('falls back by region: de-CH → de', () => {
    expect(resolveLocale(['de-CH'], SUPPORTED, 'en')).toBe('de');
  });

  it('truncates every subtag level, most specific first', () => {
    expect(resolveLocale(['de-Latn-CH-1996'], SUPPORTED, 'en')).toBe('de');
  });

  it('falls back to defaultLocale when nothing is supported', () => {
    expect(resolveLocale(['ja-JP', 'ko'], SUPPORTED, 'en')).toBe('en');
  });

  it('falls back to defaultLocale when the device reports nothing', () => {
    expect(resolveLocale([], SUPPORTED, 'en')).toBe('en');
  });

  it('honours device preference order over specificity', () => {
    // `fr` is unsupported at every level, so the SECOND preference wins — not
    // the default. A resolver that only inspects `preferred[0]` returns 'en'.
    expect(resolveLocale(['fr-CA', 'de-AT'], SUPPORTED, 'en')).toBe('de');
  });

  it('matches case-insensitively and returns the manifest spelling', () => {
    // BCP 47 is case-insensitive and a device may report any casing, but the
    // catalog filename is the canonical one — returning the device's spelling
    // would look up `messages/pt-br.json`, which does not exist.
    expect(resolveLocale(['pt-br'], SUPPORTED, 'en')).toBe('pt-BR');
    expect(resolveLocale(['DE-ch'], SUPPORTED, 'en')).toBe('de');
  });
});
