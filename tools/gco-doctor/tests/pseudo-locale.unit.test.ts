/**
 * The pseudo-locale predicate and the bounds `portfolio/rules/i18n.md` §1 puts on a declared pseudo-locale, as the
 * `i18n` rule applies them to a `.gco.spec.json` that declares `locales`.
 */

import { describe, expect, it } from 'vitest';
import {
  checkPseudoLocaleBounds,
  isPseudoLocale,
  userFacingLocales,
} from '../src/i18n/pseudo-locale.js';

describe('isPseudoLocale', () => {
  it.each(['en-XA', 'ar-XB', 'fr-QM', 'pt-AA', 'es-ZZ', 'de-XA'])(
    'recognizes the private-use region in %s',
    (tag) => {
      expect(isPseudoLocale(tag)).toBe(true);
    },
  );

  it.each(['en', 'de', 'pt-BR', 'de-CH', 'zh-Hant-TW'])('leaves the market locale %s', (tag) => {
    expect(isPseudoLocale(tag)).toBe(false);
  });

  // A tag that does not parse is a MALFORMED tag, which `locale-tag.ts` reports.
  // Answering `true` here would let the pseudo-locale bounds bury that report.
  it.each(['en_US', 'English', 'pt-BR-XA', ''])(
    'treats the unparseable tag %j as not a pseudo-locale',
    (tag) => {
      expect(isPseudoLocale(tag)).toBe(false);
    },
  );
});

describe('userFacingLocales', () => {
  it('drops exactly the pseudo-locales, preserving declaration order', () => {
    expect(userFacingLocales(['en', 'en-XA', 'de', 'ar-XB', 'pt-BR'])).toEqual([
      'en',
      'de',
      'pt-BR',
    ]);
  });

  it('returns the list unchanged when no locale is a pseudo-locale', () => {
    expect(userFacingLocales(['en', 'de'])).toEqual(['en', 'de']);
  });

  it('does not drop a tag the predicate cannot parse', () => {
    expect(userFacingLocales(['en', 'pt-BR-XA'])).toEqual(['en', 'pt-BR-XA']);
  });
});

/**
 * Every bound seeded, plus its accepting case. A bounds function with no
 * accepting case is satisfied by one that rejects everything.
 */
describe('checkPseudoLocaleBounds', () => {
  it('accepts a well-formed en-XA declaration', () => {
    expect(checkPseudoLocaleBounds({ defaultLocale: 'en', locales: ['en', 'en-XA'] })).toEqual([]);
  });

  it('accepts a declaration with no pseudo-locale at all', () => {
    expect(checkPseudoLocaleBounds({ defaultLocale: 'de', locales: ['de', 'en'] })).toEqual([]);
  });

  it('rejects two pseudo-locales', () => {
    const codes = checkPseudoLocaleBounds({
      defaultLocale: 'en',
      locales: ['en', 'en-XA', 'de-XA'],
    }).map((v) => v.code);
    expect(codes).toContain('multiple-pseudo-locales');
  });

  // The four tags the old `endsWith('-xa')` encoding missed, all of which the
  // region range recognizes and the sanctioned-region bound then rejects.
  it.each(['ar-XB', 'fr-QM', 'pt-AA', 'es-ZZ'])('rejects the unsanctioned region in %s', (tag) => {
    const codes = checkPseudoLocaleBounds({ defaultLocale: 'en', locales: ['en', tag] }).map(
      (v) => v.code,
    );
    expect(codes).toContain('unsanctioned-pseudo-region');
  });

  it('rejects a non-en default alongside a pseudo-locale', () => {
    const codes = checkPseudoLocaleBounds({
      defaultLocale: 'de',
      locales: ['de', 'en-XA'],
    }).map((v) => v.code);
    expect(codes).toContain('non-en-default-with-pseudo-locale');
  });

  it('rejects a pseudo-locale as the default locale', () => {
    const codes = checkPseudoLocaleBounds({
      defaultLocale: 'en-XA',
      locales: ['en-XA', 'en'],
    }).map((v) => v.code);
    expect(codes).toContain('pseudo-default-locale');
  });

  // Ordering, not the default-locale bound, is what keeps `Accept-Language:
  // en-US` off the pseudo-locale: negotiation takes the FIRST language-subtag
  // match in declaration order.
  it('rejects a pseudo-locale listed before the default', () => {
    const codes = checkPseudoLocaleBounds({
      defaultLocale: 'en',
      locales: ['en-XA', 'en'],
    }).map((v) => v.code);
    expect(codes).toContain('pseudo-locale-before-default');
  });
});
