import { leanMatch } from '@galanov-and-co/i18n/picker';
import { describe, expect, it, vi } from 'vitest';

import { USER_FACING_LOCALES } from './locales.ts';
import { cachedReader, lineFor, offerStrings } from './offer.ts';
import { MATCH_TABLE } from './picker-table.ts';

const language = (tag: string): string => tag.split('-')[0] ?? '';

/**
 * A language this website serves besides English, which the match table matches to itself; `undefined` on a website
 * that serves English alone.
 */
const OTHER = (USER_FACING_LOCALES as readonly string[]).find(
  (tag) => language(tag) !== 'en' && leanMatch([tag], MATCH_TABLE) === tag,
);

const request = (headers: Record<string, string>): Request =>
  new Request('https://example.com/en/', { headers });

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

  // Each website registers the case its languages make: a second language to offer, or none.
  if (OTHER === undefined) {
    it('offers no line, and reads no strings, on a website that serves English alone', async () => {
      expect(USER_FACING_LOCALES).toEqual(['en']);
      const read = vi.fn(() => Promise.resolve(strings));
      const options = { page: 'en', table: MATCH_TABLE, served: USER_FACING_LOCALES, read };
      for (const asked of ['de', 'ar', 'en-GB', '*'])
        expect(
          await lineFor(request({ 'Accept-Language': asked }), options),
          asked,
        ).toBeUndefined();
      expect(read).not.toHaveBeenCalled();
    });
  } else {
    const other = OTHER;

    it('reads the offered language’s strings only when a line is offered', async () => {
      const read = vi.fn(() => Promise.resolve(strings));
      const options = { page: 'en', table: MATCH_TABLE, served: USER_FACING_LOCALES, read };
      expect(await lineFor(request({ 'Accept-Language': other }), options)).toEqual({
        tag: other,
        ...strings,
      });
      expect(await lineFor(request({ 'Accept-Language': 'en' }), options)).toBeUndefined();
      expect(read.mock.calls).toEqual([[other]]);
    });

    it('renders no line when its strings cannot be read', async () => {
      const read = () => Promise.resolve(undefined);
      expect(
        await lineFor(request({ 'Accept-Language': other }), {
          page: 'en',
          table: MATCH_TABLE,
          served: USER_FACING_LOCALES,
          read,
        }),
      ).toBeUndefined();
    });
  }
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
