import { localeCookie } from '@galanov-and-co/i18n/routing';
import { describe, expect, it } from 'vitest';

import { DEFAULT_LOCALE, LOCALES, USER_FACING_LOCALES } from '@/i18n/locales';
import { negotiate } from '@/i18n/negotiate';

/** A shipped language without a region, other than the default, so the tests hold for any spec `sync` resolves. */
const OTHER = USER_FACING_LOCALES.find((tag) => tag !== DEFAULT_LOCALE && !tag.includes('-'));
/** A pseudo-locale `sync` resolves for the product; the Worker never answers in one. */
const PSEUDO = LOCALES.find((tag) => !(USER_FACING_LOCALES as readonly string[]).includes(tag));

describe('negotiate', () => {
  it('answers in a shipped language the request prefers', () => {
    expect(OTHER).toBeDefined();
    expect(negotiate(`xx, ${OTHER};q=0.9, ${DEFAULT_LOCALE};q=0.5`, 'production')).toBe(OTHER);
  });

  it('prefers by quality, then by position', () => {
    expect(OTHER).toBeDefined();
    expect(negotiate(`${DEFAULT_LOCALE};q=0.4, ${OTHER};q=0.9`, 'production')).toBe(OTHER);
    expect(negotiate(`${OTHER}, ${DEFAULT_LOCALE}`, 'production')).toBe(OTHER);
  });

  // `acceptLanguageTags` (`@galanov-and-co/i18n/routing`) reads the weight as RFC 9110 §12.4.2 does: a weight that is
  // not a `qvalue` drops its range rather than guessing it, and `Q=` is `q=`.
  it('drops a range whose weight is not an RFC 9110 qvalue', () => {
    for (const weight of ['q=0x1', 'q=.5', 'q=1.5', 'q=0.1234', 'q = 0.5', 'q=x']) {
      expect(negotiate(`${OTHER};${weight}, ${DEFAULT_LOCALE};q=0.1`, 'production'), weight).toBe(
        DEFAULT_LOCALE,
      );
    }
    expect(negotiate(`${DEFAULT_LOCALE};Q=0.1, ${OTHER};q=0.5`, 'production')).toBe(OTHER);
  });

  it('drops the wildcard and q=0', () => {
    expect(negotiate(`*, ${OTHER};q=0`, 'production')).toBe(DEFAULT_LOCALE);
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

  // The matcher reads a pseudo region with an extension or a private-use tail, or on another language, as the
  // language itself, so a filter comparing whole tags let such a request through to a shipped language.
  it.each(['production', 'staging', 'development'] as const)(
    'drops a request for a pseudo-locale however it is spelt in %s',
    (mode) => {
      expect(OTHER).toBeDefined();
      for (const tag of [
        `${OTHER}-XA`,
        `${OTHER}-xb`,
        `${OTHER}-XB-u-nu-latn`,
        `${OTHER}-XA-x-test`,
      ]) {
        expect(negotiate(`${tag}, xx;q=0.5`, mode), tag).toBe(DEFAULT_LOCALE);
      }
      // The control: the same tail without the pseudo region still reaches the language.
      expect(negotiate(`${OTHER}-u-nu-latn, xx;q=0.5`, mode)).toBe(OTHER);
    },
  );

  // The frontend's language switcher stores the reader's choice in the `locale` cookie, at `Path=/`, so it reaches the
  // Worker too; a stored preference outranks `Accept-Language` (portfolio/rules/i18n.md §8).
  describe('the stored choice', () => {
    /** The `Cookie` header a browser sends after the switcher stored `tag`, beside another cookie. */
    const stored = (tag: string): string => `theme=dark; ${localeCookie(tag).split('; ')[0]}`;

    it('outranks Accept-Language', () => {
      expect(OTHER).toBeDefined();
      expect(negotiate(DEFAULT_LOCALE, 'production', stored(`${OTHER}`))).toBe(OTHER);
      expect(negotiate(OTHER, 'production', stored(DEFAULT_LOCALE))).toBe(DEFAULT_LOCALE);
    });

    it('falls through to Accept-Language when this Worker does not ship it, or it is not a tag', () => {
      expect(negotiate(OTHER, 'production', stored('xx'))).toBe(OTHER);
      expect(negotiate(OTHER, 'production', 'locale=%E0%A4%A')).toBe(OTHER);
      expect(negotiate(OTHER, 'production', 'theme=dark')).toBe(OTHER);
    });

    it.each(['production', 'staging', 'development'] as const)(
      'never answers in a stored pseudo-locale in %s',
      (mode) => {
        expect(PSEUDO).toBeDefined();
        for (const tag of [`${PSEUDO}`, `${OTHER}-XB`]) {
          expect(negotiate(DEFAULT_LOCALE, mode, stored(tag)), tag).toBe(DEFAULT_LOCALE);
        }
      },
    );
  });
});
