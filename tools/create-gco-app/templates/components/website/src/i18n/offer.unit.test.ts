import { leanMatch } from '@galanov-and-co/i18n/picker';
import { describe, expect, it, vi } from 'vitest';

import { USER_FACING_LOCALES } from './locales.ts';
import { cachedReader, lineFor, offerStrings, offerTag } from './offer.ts';
import { MATCH_TABLE } from './picker-table.ts';

const language = (tag: string): string => tag.split('-')[0] ?? '';

/** A language this website serves besides English, which the match table matches to itself. */
const OTHER = USER_FACING_LOCALES.find(
  (tag) => language(tag) !== 'en' && leanMatch([tag], MATCH_TABLE) === tag,
);
if (OTHER === undefined) throw new Error('the website serves no language but English to offer');
const other: string = OTHER;

const request = (headers: Record<string, string>): Request =>
  new Request('https://example.com/en/', { headers });

const tagFor = (headers: Record<string, string>, page = 'en'): string | undefined =>
  offerTag(request(headers), page, MATCH_TABLE, USER_FACING_LOCALES);

describe('offerTag', () => {
  it("offers the match of Accept-Language, by quality, as the picker module matches the browser's languages", () => {
    expect(tagFor({ 'Accept-Language': `en;q=0.2, ${other};q=0.9, x-none;q=0.5` })).toBe(other);
    expect(leanMatch([other, 'en'], MATCH_TABLE)).toBe(other);
  });

  it('offers nothing in the page’s own language, whatever its region', () => {
    expect(tagFor({ 'Accept-Language': other }, other)).toBeUndefined();
    expect(tagFor({ 'Accept-Language': 'en-GB' })).toBeUndefined();
  });

  it('offers nothing after a stored choice or a dismissal, whatever its value', () => {
    for (const cookie of ['locale=en', 'locale=', 'a=1; lang-offer=1', 'lang-offer=%E0'])
      expect(tagFor({ 'Accept-Language': other, Cookie: cookie }), cookie).toBeUndefined();
    expect(tagFor({ 'Accept-Language': other, Cookie: 'xlocale=en; lang-offered=1' })).toBe(other);
  });

  it('offers nothing where the table falls back, or for a language the website does not serve', () => {
    expect(tagFor({})).toBeUndefined();
    expect(tagFor({ 'Accept-Language': '*' })).toBeUndefined();
    expect(tagFor({ 'Accept-Language': 'x-none' })).toBeUndefined();
    expect(
      offerTag(request({ 'Accept-Language': other }), 'en', MATCH_TABLE, ['en']),
    ).toBeUndefined();
  });
});

describe('offerStrings', () => {
  it('reads the three strings of an offer file, and nothing else', () => {
    expect(offerStrings({ line: 'L', link: 'K', close: 'C', extra: 1 })).toEqual({
      line: 'L',
      link: 'K',
      close: 'C',
    });
    for (const body of [null, 'line', { line: 'L', link: 'K' }, { line: 1, link: 'K', close: 'C' }])
      expect(offerStrings(body)).toBeUndefined();
  });
});

describe('lineFor', () => {
  const strings = { line: 'Line.', link: 'Read', close: 'Close' };

  it('reads the offered language’s strings only when a line is offered', async () => {
    const read = vi.fn(() => Promise.resolve(strings));
    const options = { table: MATCH_TABLE, served: USER_FACING_LOCALES, read };
    expect(await lineFor(request({ 'Accept-Language': other }), 'en', options)).toEqual({
      tag: other,
      ...strings,
    });
    expect(await lineFor(request({ 'Accept-Language': 'en' }), 'en', options)).toBeUndefined();
    expect(read.mock.calls).toEqual([[other]]);
  });

  it('renders no line when its strings cannot be read', async () => {
    const read = () => Promise.resolve(undefined);
    expect(
      await lineFor(request({ 'Accept-Language': other }), 'en', {
        table: MATCH_TABLE,
        served: USER_FACING_LOCALES,
        read,
      }),
    ).toBeUndefined();
  });
});

describe('cachedReader', () => {
  it('reads each language once', async () => {
    const read = vi.fn((tag: string) => Promise.resolve({ line: tag, link: '', close: '' }));
    const cached = cachedReader(read);
    await Promise.all([cached('de'), cached('de'), cached('fr')]);
    expect(await cached('de')).toEqual({ line: 'de', link: '', close: '' });
    expect(read.mock.calls).toEqual([['de'], ['fr']]);
  });

  it('reads again after a read that failed or threw', async () => {
    const read = vi
      .fn<(tag: string) => Promise<{ line: string; link: string; close: string } | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue({ line: 'x', link: '', close: '' });
    const cached = cachedReader(read);
    expect(await cached('de')).toBeUndefined();
    expect(await cached('de')).toBeUndefined();
    expect(await cached('de')).toEqual({ line: 'x', link: '', close: '' });
    expect(await cached('de')).toEqual({ line: 'x', link: '', close: '' });
    expect(read).toHaveBeenCalledTimes(3);
  });
});
