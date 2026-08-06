import { describe, it, expect } from 'vitest';
import { resolveLocaleFlags } from './locales.js';
import { DEFAULT_I18N } from '../manifest/read.js';

describe('resolveLocaleFlags — defaults', () => {
  it('returns the single-locale default when neither flag is given', () => {
    expect(resolveLocaleFlags({})).toEqual(DEFAULT_I18N);
  });

  it('makes a lone --default-locale the only locale', () => {
    expect(resolveLocaleFlags({ defaultLocale: 'de' })).toEqual({
      defaultLocale: 'de',
      locales: ['de'],
    });
  });

  it('takes the first --locale as the default when no --default-locale is given', () => {
    expect(resolveLocaleFlags({ locales: ['de', 'en'] })).toEqual({
      defaultLocale: 'de',
      locales: ['de', 'en'],
    });
  });

  it('preserves the order the --locale flags were passed in', () => {
    expect(
      resolveLocaleFlags({ defaultLocale: 'en', locales: ['pt-BR', 'en', 'de'] }).locales,
    ).toEqual(['pt-BR', 'en', 'de']);
  });
});

describe('resolveLocaleFlags — BCP 47 validation', () => {
  it.each(['en', 'de', 'pt-BR', 'de-CH', 'zh-Hant-TW'])('accepts %s', (tag) => {
    expect(resolveLocaleFlags({ locales: [tag] }).locales).toEqual([tag]);
  });

  it('canonicalizes casing so a tag has one spelling in the manifest', () => {
    expect(resolveLocaleFlags({ locales: ['pt-br', 'ZH-hant-tw'] }).locales).toEqual([
      'pt-BR',
      'zh-Hant-TW',
    ]);
  });

  it.each(['english', 'en_US', 'e', '', 'de--CH'])(
    'rejects the malformed tag %j',
    (tag) => {
      expect(() => resolveLocaleFlags({ locales: [tag] })).toThrow(
        /not a valid BCP 47 locale tag/,
      );
    },
  );

  // Canonical BCP 47, and the flag used to accept it — which would have made the
  // catalog filename `messages/en-US-u-ca-buddhist.json`. A calendar preference
  // is not a market, so the stricter shape wins here and in the doctor rule.
  it.each(['en-US-u-ca-buddhist', 'de-DE-u-co-phonebk', 'en-t-de'])(
    'rejects the Unicode extension sequence %j',
    (tag) => {
      expect(() => resolveLocaleFlags({ locales: [tag] })).toThrow(
        /not a valid BCP 47 locale tag/,
      );
    },
  );

  it('rejects a malformed --default-locale', () => {
    expect(() => resolveLocaleFlags({ defaultLocale: 'Deutsch' })).toThrow(
      /not a valid BCP 47 locale tag/,
    );
  });
});

describe('resolveLocaleFlags — guards', () => {
  it('rejects a duplicate --locale rather than silently deduplicating', () => {
    expect(() => resolveLocaleFlags({ locales: ['en', 'de', 'en'] })).toThrow(
      /Duplicate locale "en"/,
    );
  });

  it('detects a duplicate that differs only in casing', () => {
    expect(() => resolveLocaleFlags({ locales: ['pt-BR', 'pt-br'] })).toThrow(
      /Duplicate locale "pt-BR"/,
    );
  });

  it('rejects a --default-locale absent from --locale', () => {
    expect(() =>
      resolveLocaleFlags({ defaultLocale: 'fr', locales: ['en', 'de'] }),
    ).toThrow(/--default-locale "fr" is not among the --locale values \(en, de\)/);
  });

  it('accepts a --default-locale that is a member, in any position', () => {
    expect(resolveLocaleFlags({ defaultLocale: 'de', locales: ['en', 'de'] })).toEqual({
      defaultLocale: 'de',
      locales: ['en', 'de'],
    });
  });

  it('matches the default against the canonicalized locale list', () => {
    expect(resolveLocaleFlags({ defaultLocale: 'pt-br', locales: ['en', 'pt-BR'] })).toEqual({
      defaultLocale: 'pt-BR',
      locales: ['en', 'pt-BR'],
    });
  });
});

/**
 * A pseudo-locale is never REQUESTED. `core/rules/i18n.md` §1 permits one in the
 * manifest and bounds it; the scaffolder is what emits it under those bounds.
 *
 * The refusal is at the shared `canonicalize`, so it covers BOTH flags and every
 * one of `resolveLocaleFlags`'s return paths. The message must name the reason:
 * a raw "not a valid BCP 47 locale tag" would be wrong — `en-XA` is perfectly
 * well-formed and `canonicalizeLocaleTag` accepts it — and would send the user
 * hunting for a typo that is not there.
 */
describe('resolveLocaleFlags — the pseudo-locale is not requestable', () => {
  it.each(['en-XA', 'ar-XB', 'fr-QM', 'pt-AA', 'es-ZZ', 'de-XA'])(
    'refuses --locale %s with a named message',
    (tag) => {
      expect(() => resolveLocaleFlags({ locales: [tag] })).toThrow(/is a pseudo-locale/);
    },
  );

  it.each(['en-XA', 'ar-XB', 'fr-QM', 'pt-AA', 'es-ZZ'])(
    'refuses --default-locale %s with a named message',
    (tag) => {
      expect(() => resolveLocaleFlags({ defaultLocale: tag })).toThrow(/is a pseudo-locale/);
    },
  );

  it('refuses a pseudo-locale alongside market locales', () => {
    expect(() => resolveLocaleFlags({ locales: ['en', 'de', 'en-XA'] })).toThrow(
      /"en-XA" is a pseudo-locale/,
    );
  });

  // The refusal names the pseudo-locale, not a malformed tag — the two send the
  // reader to different places.
  it('does not report a pseudo-locale as malformed', () => {
    expect(() => resolveLocaleFlags({ locales: ['en-XA'] })).not.toThrow(
      /not a valid BCP 47 locale tag/,
    );
  });

  // The accepting side: a market locale whose region is NOT private-use still
  // resolves, so the guard is a filter rather than a wall.
  it.each(['pt-BR', 'de-CH', 'en-US', 'zh-Hant-TW'])('still accepts the market locale %s', (tag) => {
    expect(resolveLocaleFlags({ locales: ['en', tag] })).toEqual({
      defaultLocale: 'en',
      locales: ['en', tag],
    });
  });
});
