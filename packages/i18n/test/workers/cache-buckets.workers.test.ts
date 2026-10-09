/**
 * `catalogFor`'s two buckets (gco-devkit#853): a Tier 0 language stays once loaded; every other language is in the
 * second bucket, which a call leaves at `SECOND_BUCKET_LANGUAGES` by dropping the least recently used, but never one
 * `catalogFor` returned in the last `IN_USE_MS`; a drop frees the language's catalog, cached formatters and FormatJS
 * data together, and a `t` of a dropped language with format data refuses to format. Time is Vitest's fake `Date`:
 * workerd stops its own clock between I/O.
 */
import { env } from 'cloudflare:workers';
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { CatalogTooLargeError, I18nError } from '../../src/shared/errors.js';
import { formatJsFor } from '../../src/shared/format-data.js';
import { formatDate, getDateTimeFormat } from '../../src/shared/format/date.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { IN_USE_MS, SECOND_BUCKET_LANGUAGES, heldCatalogBytes, heldLanguages, resetCatalogCache } from '../../src/workers/catalog-for.js';
import { catalogFor } from '../../src/workers/index.js';
import type { CatalogForOptions } from '../../src/workers/catalog-for.js';
import { DATE_OPTIONS, DAY } from '../format-data/cases.ts';

let reads: string[] = [];
const counted = {
  ASSETS: {
    fetch: (request: Request) => {
      reads.push(new URL(request.url).pathname);
      return env.ASSETS.fetch(request);
    },
  },
};
const PRODUCTION = { mode: 'production' } as const;
const load = (code: string, options: CatalogForOptions = PRODUCTION) => catalogFor(counted, toLocaleTag(code), options);
const loadAll = async (codes: readonly string[]) => {
  for (const code of codes) await load(code);
};
/** The FormatJS class registered for `code`'s date set, or `undefined` while none is. */
const dateClass = (code: string) => formatJsFor('date', resolveFormatLocale(code, 'date'));
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** A served file's bytes, read straight from `ASSETS` (not counted). */
async function bytes(path: string): Promise<number> {
  const response = await env.ASSETS.fetch(new Request(`https://assets.local${path}`));
  expect(response.status, path).toBe(200);
  return (await response.arrayBuffer()).byteLength;
}

/** Second-bucket languages whose every set is workerd's own: they read a catalog alone. */
const NATIVE = ['af', 'am', 'bg', 'bn', 'ca', 'cs', 'da', 'el', 'et', 'fi', 'fil', 'gu', 'hr', 'hu', 'kn', 'lt', 'lv', 'ml', 'mr', 'ms'];
/** Second-bucket languages whose date set formats through FormatJS (add-on languages). */
const ADD_ON = ['hy', 'ka', 'kmr', 'is', 'mk'];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.UTC(2026, 9, 9));
  resetCatalogCache();
  reads = [];
});
afterEach(() => {
  resetCatalogCache();
  vi.useRealTimers();
});

describe('the Tier 0 bucket', () => {
  it('holds a Tier 0 language once loaded, whatever loads after it and however long ago it was used', async () => {
    await loadAll(['de', 'ja']);
    for (const code of [...NATIVE, ...ADD_ON]) {
      later(IN_USE_MS);
      await load(code);
    }
    expect(heldLanguages().tier0).toEqual(['de', 'ja']);
    expect(heldLanguages().second).toHaveLength(SECOND_BUCKET_LANGUAGES);
    reads = [];
    await loadAll(['de', 'ja']);
    expect(reads).toEqual([]);
  });
});

describe('a t whose language was dropped', () => {
  // The review's probe B (gco-devkit#854): before, the t printed English, the engine's own, for Armenian.
  it('throws I18nError naming its language, once the language is dropped, rather than print the engine’s fallback', async () => {
    const t = await load('hy');
    const printed = t('due', { day: DAY });
    // `t` wraps each interpolated value in FSI…PDI.
    expect(printed).toBe(`Due \u2068${formatDate(DAY, toLocaleTag('hy'), { dateStyle: 'long' })}\u2069`);
    later(IN_USE_MS);
    await loadAll(NATIVE.slice(0, SECOND_BUCKET_LANGUAGES));
    expect(heldLanguages().second).not.toContain('hy');
    expect(() => t('due', { day: DAY })).toThrow(I18nError);
    expect(() => t('due', { day: DAY })).toThrow(/^hy: this t's language is no longer held/);
    expect(t('title')).toBe('Welcome to the library');
    // Loaded again, the language formats through its new t and its old one alike.
    const again = await load('hy');
    expect(again('due', { day: DAY })).toBe(printed);
    expect(t('due', { day: DAY })).toBe(printed);
  });

  it('formats on in a language without format data, which the engine formats alone: af', async () => {
    const t = await load('af');
    const printed = t('due', { day: DAY });
    later(IN_USE_MS);
    await loadAll(NATIVE.slice(1, SECOND_BUCKET_LANGUAGES + 1));
    expect(heldLanguages().second).not.toContain('af');
    expect(t('due', { day: DAY })).toBe(printed);
  });
});

describe('the second bucket', () => {
  it(`holds ${String(SECOND_BUCKET_LANGUAGES)}: the 17th drops the least recently used, with its formatters and FormatJS data`, async () => {
    const seventeen = ['hy', ...NATIVE.slice(0, 16)];
    await load('hy');
    const before = getDateTimeFormat(toLocaleTag('hy'), DATE_OPTIONS);
    expect(before).toBeInstanceOf(DateTimeFormat);
    const printed = formatDate(DAY, toLocaleTag('hy'), DATE_OPTIONS);
    await loadAll(seventeen.slice(1, 16));
    expect(heldLanguages().second).toEqual(seventeen.slice(0, 16));
    later(IN_USE_MS);
    await load(seventeen[16] ?? '');
    expect(heldLanguages().second).toEqual(seventeen.slice(1));
    // Dropped: no FormatJS class routes hy's dates, and its cached formatter is gone.
    expect(dateClass('hy')).toBeUndefined();
    expect(getDateTimeFormat(toLocaleTag('hy'), DATE_OPTIONS)).not.toBeInstanceOf(DateTimeFormat);
    // Reloaded: both files read again, and the language formats as before.
    reads = [];
    await load('hy');
    expect(reads).toEqual(['/_i18n/hy.json', '/_i18n/intl/hy.json']);
    expect(getDateTimeFormat(toLocaleTag('hy'), DATE_OPTIONS)).not.toBe(before);
    expect(formatDate(DAY, toLocaleTag('hy'), DATE_OPTIONS)).toBe(printed);
  });

  it('counts a hit as a use: the language used longest ago drops, not the one loaded first', async () => {
    const sixteen = NATIVE.slice(0, 16);
    await loadAll(sixteen);
    later(IN_USE_MS);
    await load(sixteen[0] ?? '');
    later(IN_USE_MS);
    await load('hy');
    expect(heldLanguages().second).toEqual([...sixteen.slice(2), sixteen[0], 'hy']);
    expect(reads.filter((path) => path === `/_i18n/${sixteen[0] ?? ''}.json`)).toHaveLength(1);
  });

  it('never drops a language used in the last 30 seconds: the bucket grows past 16, and the next call brings it back', async () => {
    const seventeen = NATIVE.slice(0, 17);
    await loadAll(seventeen);
    expect(heldLanguages().second).toEqual(seventeen);
    later(IN_USE_MS - 1);
    await load(NATIVE[17] ?? '');
    expect(heldLanguages().second).toHaveLength(18);
    later(1);
    // The first seventeen were last used 30 s ago, the 18th 1 ms ago: a hit on the 18th drops the two used longest ago.
    await load(NATIVE[17] ?? '');
    expect(heldLanguages().second).toEqual(NATIVE.slice(2, 18));
    await load(NATIVE[18] ?? '');
    expect(heldLanguages().second).toEqual(NATIVE.slice(3, 19));
  });

  it('keeps a language in use past maxBytes, and drops it once it is not', async () => {
    const sizes = await Promise.all(['hy', 'ka', 'mk'].map(async (code) => (await bytes(`/_i18n/${code}.json`)) + (await bytes(`/_i18n/intl/${code}.json`))));
    const [hy = 0, ka = 0] = sizes;
    const bound = { mode: 'production', maxBytes: Math.max(...sizes) } as const;
    await load('hy', bound);
    await load('ka', bound);
    expect(heldLanguages().second).toEqual(['hy', 'ka']);
    expect(heldCatalogBytes()).toBe(hy + ka);
    expect(heldCatalogBytes()).toBeGreaterThan(bound.maxBytes);
    later(IN_USE_MS);
    await load('mk', bound);
    expect(heldLanguages().second).toEqual(['mk']);
    expect([dateClass('hy'), dateClass('ka')]).toEqual([undefined, undefined]);
  });

  it('holds every language of concurrent requests, each read once, each formatting its own way', async () => {
    const codes = ['de', ...ADD_ON, ...NATIVE.slice(0, 3)];
    await Promise.all(codes.map((code) => load(code)));
    expect([...reads].sort()).toEqual(
      [...codes.map((code) => `/_i18n/${code}.json`), ...ADD_ON.map((code) => `/_i18n/intl/${code}.json`)].sort(),
    );
    expect(heldLanguages()).toEqual({ tier0: ['de'], second: expect.arrayContaining([...ADD_ON, ...NATIVE.slice(0, 3)]) as string[] });
    for (const code of ADD_ON) expect(dateClass(code), code).toBe(DateTimeFormat);
    expect(new Set(ADD_ON.map((code) => formatDate(DAY, toLocaleTag(code), DATE_OPTIONS))).size).toBe(ADD_ON.length);
  });
});

describe('maxBytes beside the Tier 0 bucket', () => {
  it('throws CatalogTooLargeError naming a format-data file that does not fit beside the Tier 0 languages, and changes nothing', async () => {
    const [deCatalog, hyData] = await Promise.all([bytes('/_i18n/de.json'), bytes('/_i18n/intl/hy.json')]);
    await load('de');
    const maxBytes = deCatalog + hyData - 1;
    const refused = await load('hy', { mode: 'production', maxBytes }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogTooLargeError);
    expect(refused).toMatchObject({ path: '/_i18n/intl/hy.json', bytes: hyData, pinnedBytes: deCatalog, maxBytes });
    expect(heldCatalogBytes()).toBe(deCatalog);
    expect(dateClass('hy')).toBeUndefined();
  });

  it('registers nothing for a catalog that does not fit beside its format data: the README’s "leaves the cache as it was"', async () => {
    const [kaCatalog, kaData] = await Promise.all([bytes('/_i18n/ka.json'), bytes('/_i18n/intl/ka.json')]);
    const maxBytes = kaData + kaCatalog - 1;
    const refused = await load('ka', { mode: 'production', maxBytes }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogTooLargeError);
    expect(refused).toMatchObject({ path: '/_i18n/ka.json', bytes: kaCatalog, pinnedBytes: kaData, maxBytes });
    expect(heldCatalogBytes()).toBe(0);
    expect(dateClass('ka')).toBeUndefined();
    await load('ka');
    expect(reads.filter((path) => path.startsWith('/_i18n/intl/'))).toEqual(['/_i18n/intl/ka.json', '/_i18n/intl/ka.json']);
    expect(heldCatalogBytes()).toBe(kaCatalog + kaData);
    expect(dateClass('ka')).toBe(DateTimeFormat);
  });
});
