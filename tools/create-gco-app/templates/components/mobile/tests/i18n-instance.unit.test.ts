/**
 * Interpolation contract, asserted against the REAL i18next instance the app
 * mounts — not a fixture instance built inside the test, which would prove only
 * that i18next can be configured, never that THIS app configured it.
 *
 * Two i18next defaults are wrong for this catalog format and BOTH fail silently:
 *
 *  - `interpolation.prefix`/`suffix` default to `{{` / `}}` while the catalogs
 *    are single-brace `{name}`. At the default, `t()` returns the placeholder
 *    VERBATIM — `API: {apiBaseUrl}` rendered as UI copy, no throw, no warning.
 *    It is not a blank string, not a raw key and not `undefined`, so a "nothing
 *    is missing on screen" check walks straight past it.
 *  - `escapeValue` defaults to true and HTML-escapes the substituted value.
 *    React Native has no `innerHTML` to protect, so it only corrupts: every `/`
 *    in a URL becomes `&#x2F;`.
 *
 * Both are asserted on the exact rendered string (mobile/testing.md §5) — a
 * `toContain` check passes on the escaped form as happily as the correct one.
 */
import { SUPPORTED_LOCALES, i18n } from '@/utils/i18n';

const API_BASE_URL = 'http://localhost/api';
const SOURCE_PATH = 'src/app/index.tsx';

describe('the app i18next instance', () => {
  it('substitutes single-brace placeholders', () => {
    expect(i18n.t('home.apiCaption', { apiBaseUrl: API_BASE_URL })).toBe(`API: ${API_BASE_URL}`);
  });

  it('does not HTML-escape the substituted value', () => {
    // Pinned separately from the assertion above so the failure names WHICH
    // default regressed: the escaped form is `http:&#x2F;&#x2F;localhost&#x2F;api`.
    expect(i18n.t('home.apiCaption', { apiBaseUrl: API_BASE_URL })).not.toContain('&#x2F;');
  });

  it('resolves the body message with its non-translated path argument', () => {
    expect(i18n.t('home.body', { path: SOURCE_PATH })).toBe(`Edit ${SOURCE_PATH} to get started.`);
  });

  it('resolves the keys the welcome screen renders', () => {
    // A key the screen asks for but no catalog defines comes back as the key
    // itself — visible as `home.title` on screen, and green in a typecheck.
    for (const key of ['home.title', 'home.body', 'home.cta', 'home.apiCaption']) {
      expect(i18n.t(key)).not.toBe(key);
    }
  });

  it('starts in a locale the app ships', () => {
    expect([...SUPPORTED_LOCALES]).toContain(i18n.language);
  });
});
