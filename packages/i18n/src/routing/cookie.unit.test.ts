/**
 * The stored-preference cookie.
 *
 * Every attribute is asserted by name rather than the whole string compared to
 * a literal, because each one is separately load-bearing and a whole-string
 * assertion reports "the cookie changed" for all of them alike.
 */
import { describe, expect, it } from 'vitest';

import { LOCALE_COOKIE_MAX_AGE_SECONDS, LOCALE_COOKIE_NAME, localeCookie } from './cookie.js';
import { cookieValue } from './locale-router.js';

/** The attributes of a `Set-Cookie`-shaped string, keyed lowercase. */
function attributes(cookie: string): Record<string, string> {
  return Object.fromEntries(
    cookie
      .split(';')
      .slice(1)
      .map((part) => {
        const [name, value] = part.trim().split('=');
        return [(name ?? '').toLowerCase(), value ?? ''];
      }),
  );
}

describe('localeCookie', () => {
  it('is named `locale`', () => {
    // Pinned to the LITERAL, not to the constant. Every other case here reads
    // the constant, so all of them move with a rename and none of them can see
    // it — and a rename is precisely what orphans every preference a reader has
    // already stored, which a frontend on an older release still writes.
    expect(LOCALE_COOKIE_NAME).toBe('locale');
  });

  it('stores the locale under the shared cookie name', () => {
    expect(localeCookie('de').startsWith(`${LOCALE_COOKIE_NAME}=de;`)).toBe(true);
  });

  it('stores a region-subtagged tag verbatim', () => {
    // `pt-BR` needs no encoding; asserting it does not GET encoded is what
    // keeps the reader at the root comparing the same string it was given.
    expect(localeCookie('pt-BR').startsWith(`${LOCALE_COOKIE_NAME}=pt-BR;`)).toBe(true);
  });

  it('is scoped to the domain root, not to the frontend base', () => {
    // The negotiation that reads it happens at `/`, above every base.
    expect(attributes(localeCookie('de'))['path']).toBe('/');
  });

  it('is SameSite=Lax so it rides the top-level navigation to the root', () => {
    expect(attributes(localeCookie('de'))['samesite']).toBe('Lax');
  });

  it('persists for a year', () => {
    expect(attributes(localeCookie('de'))['max-age']).toBe(String(LOCALE_COOKIE_MAX_AGE_SECONDS));
    expect(LOCALE_COOKIE_MAX_AGE_SECONDS).toBe(365 * 24 * 60 * 60);
  });

  it('cannot have cookie attributes injected through the locale', () => {
    // A `;` in the value would otherwise END the value and everything after it
    // would be parsed as attributes — `Domain=`, a shorter `Max-Age`, anything.
    const cookie = localeCookie('de; Domain=evil.example');

    expect(attributes(cookie)['domain']).toBeUndefined();
    // The whole hostile tag stayed inside the VALUE: still one name=value pair
    // plus the three attributes this module writes.
    expect(cookie.split(';')).toHaveLength(4);
  });

  it.each(['de', 'pt-BR', 'zh-Hant', 'de; Domain=evil.example', 'a=b', '100%'])(
    'is read back by cookieValue: %s',
    (locale) => {
      expect(cookieValue(localeCookie(locale), LOCALE_COOKIE_NAME)).toBe(locale);
    },
  );
});
