import { describe, expect, it } from 'vitest';

import { writeMatchTable } from '../build/picker-table.js';
import { leanMatch } from '../picker/match.js';
import { OFFER_DISMISSED_COOKIE, OFFER_DISMISSED_COOKIE_NAME } from './cookie.js';
import { offerTag } from './offer.js';

const SERVED = ['en', 'de', 'fr', 'pt-PT'];
const TABLE = writeMatchTable(SERVED);

const request = (headers: Record<string, string>): Request => new Request('https://example.com/en/', { headers });
const tagFor = (headers: Record<string, string>, page = 'en', served = SERVED): string | undefined =>
  offerTag(request(headers), { page, table: TABLE, served });

describe('offerTag', () => {
  it("offers the match of Accept-Language, by quality, as the picker module matches the browser's languages", () => {
    expect(tagFor({ 'Accept-Language': 'en;q=0.2, de;q=0.9, x-none;q=0.5' })).toBe('de');
    expect(leanMatch(['de', 'en'], TABLE)).toBe('de');
    expect(tagFor({ 'Accept-Language': 'pt-BR' })).toBe(leanMatch(['pt-BR'], TABLE));
  });

  it('offers nothing in the page’s own language, whatever its region', () => {
    expect(tagFor({ 'Accept-Language': 'de' }, 'de')).toBeUndefined();
    expect(tagFor({ 'Accept-Language': 'en-GB' })).toBeUndefined();
  });

  it('offers nothing after a stored choice or a dismissal, whatever its value', () => {
    for (const cookie of ['locale=en', 'locale=', 'a=1; lang-offer=1', 'lang-offer=%E0'])
      expect(tagFor({ 'Accept-Language': 'de', Cookie: cookie }), cookie).toBeUndefined();
    expect(tagFor({ 'Accept-Language': 'de', Cookie: 'xlocale=en; lang-offered=1' })).toBe('de');
  });

  it('offers nothing where the table falls back, or for a language the website does not serve', () => {
    expect(tagFor({})).toBeUndefined();
    expect(tagFor({ 'Accept-Language': '*' })).toBeUndefined();
    expect(tagFor({ 'Accept-Language': 'x-none' })).toBeUndefined();
    expect(tagFor({ 'Accept-Language': 'de' }, 'en', ['en'])).toBeUndefined();
  });

  it('reads the dismissal under the name the close button writes', () => {
    expect(OFFER_DISMISSED_COOKIE_NAME).toBe('lang-offer');
    expect(OFFER_DISMISSED_COOKIE).toBe('lang-offer=1; Path=/; Max-Age=31536000; SameSite=Lax');
    expect(tagFor({ 'Accept-Language': 'de', Cookie: OFFER_DISMISSED_COOKIE.split(';')[0]! })).toBeUndefined();
  });
});
