/**
 * `catalogFor`'s format data in workerd (D13, option B; phase-7-cldr-data.md step 3, Q1, Q2): read through the
 * test Worker's real `ASSETS` binding at `/_i18n/intl/<tag>.json` exactly where `formatDataSets(tag, 'workerd')` is
 * non-empty, pinned under `maxBytes`, and registered before the `t` is returned. Each test counts `ASSETS` reads.
 */
import { env } from 'cloudflare:workers';
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import { beforeEach, describe, expect, inject, it } from 'vitest';

import { LANGUAGES } from '../../src/registry/languages.js';
import { CatalogNotFoundError, CatalogTooLargeError, I18nError } from '../../src/shared/errors.js';
import { formatDate, getDateTimeFormat } from '../../src/shared/format/date.js';
import { formatJsFor } from '../../src/shared/format-data.js';
import { getPluralRules } from '../../src/shared/format/plural.js';
import { formatRelativeTime } from '../../src/shared/format/relative-time.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { pluralRuleFor, resolveFormatLocale } from '../../src/registry/format-locale.js';
import { catalogFor, heldCatalogBytes, resetCatalogCache } from '../../src/workers/catalog-for.js';
import type { AssetsEnv, CatalogForOptions } from '../../src/workers/catalog-for.js';
import { TIME_ZONE_DATA_PATH } from '../../src/workers/format-data-for.js';
import {
  ABIDJAN_LINKS,
  DATE_OPTIONS,
  DAY,
  HELD_ZONE,
  LATE,
  REJECTED_ZONES,
  RELATIVE_THREE_DAYS,
  UTC_NAMES,
  ZONE_OPTIONS,
  zoneLabel,
  zoneRefusal,
} from '../format-data/cases.ts';
import type { WorkerAssets } from './assets.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    assets: WorkerAssets;
  }
}

let reads: string[] = [];
/** `ASSETS` counted, answering 404 for the paths in `missing` as if the file were not uploaded. */
const assetsWith = (missing: readonly string[] = []): AssetsEnv => ({
  ASSETS: {
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      reads.push(pathname);
      return missing.includes(pathname) ? Promise.resolve(new Response('', { status: 404 })) : env.ASSETS.fetch(request);
    },
  },
});
const intlReads = (): string[] => reads.filter((path) => path.startsWith('/_i18n/intl/'));
const load = (code: string, options: CatalogForOptions, assets = assetsWith()) => catalogFor(assets, toLocaleTag(code), options);
const tag = toLocaleTag;
/** The FormatJS class registered for hy's date set, or `undefined` while none is. */
const hyDate = () => formatJsFor('date', resolveFormatLocale('hy', 'date'));

/** A served file's bytes, read straight from `ASSETS` (not counted). */
async function bytes(path: string): Promise<number> {
  const response = await env.ASSETS.fetch(new Request(`https://assets.local${path}`));
  expect(response.status, path).toBe(200);
  return (await response.arrayBuffer()).byteLength;
}

beforeEach(() => {
  resetCatalogCache();
  reads = [];
});

// First in the file: FormatJS registration outlives resetCatalogCache, and every later describe registers hy.
describe('pinned format data under maxBytes', () => {
  it('throws CatalogTooLargeError naming a format-data file that does not fit beside the pinned ones, and changes nothing', async () => {
    const [hyData, kmrData] = await Promise.all([bytes('/_i18n/intl/hy.json'), bytes('/_i18n/intl/kmr.json')]);
    await load('kmr', { mode: 'production' });
    const held = heldCatalogBytes();
    const maxBytes = kmrData + hyData - 1;
    const refused = await load('hy', { mode: 'production', maxBytes }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogTooLargeError);
    expect(refused).toMatchObject({ path: '/_i18n/intl/hy.json', bytes: hyData, pinnedBytes: kmrData, maxBytes });
    expect(heldCatalogBytes()).toBe(held);
    expect(hyDate()).toBeUndefined();
  });

  it('pins nothing for a catalog that does not fit beside its format data: the README’s "leaves the cache as it was"', async () => {
    const [hyCatalog, hyData] = await Promise.all([bytes('/_i18n/hy.json'), bytes('/_i18n/intl/hy.json')]);
    const maxBytes = hyData + hyCatalog - 1;
    expect(hyDate()).toBeUndefined();
    const refused = await load('hy', { mode: 'production', maxBytes }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogTooLargeError);
    expect(refused).toMatchObject({ path: '/_i18n/hy.json', bytes: hyCatalog, pinnedBytes: hyData, maxBytes });
    expect(heldCatalogBytes()).toBe(0);
    // Nothing was pinned or registered: the next read of hy reads its format data again, and registers it.
    expect(hyDate()).toBeUndefined();
    await load('hy', { mode: 'production' });
    expect(intlReads()).toEqual(['/_i18n/intl/hy.json', '/_i18n/intl/hy.json']);
    expect(heldCatalogBytes()).toBe(hyCatalog + hyData);
    expect(hyDate()).toBeDefined();
  });
});

describe('catalogFor reads a language’s format data once, and pins it', () => {
  it('reads A, B, then A again under a bound below the catalogs’ total: A’s catalog twice, its data once', async () => {
    const [hyCatalog, kmrCatalog, hyData, kmrData] = await Promise.all([
      bytes('/_i18n/hy.json'),
      bytes('/_i18n/kmr.json'),
      bytes('/_i18n/intl/hy.json'),
      bytes('/_i18n/intl/kmr.json'),
    ]);
    const maxBytes = hyData + kmrData + Math.max(hyCatalog, kmrCatalog);
    expect(maxBytes).toBeLessThan(hyData + kmrData + hyCatalog + kmrCatalog);
    const bound = { mode: 'production', maxBytes } as const;
    await load('hy', bound);
    await load('kmr', bound);
    await load('hy', bound);
    expect(reads).toEqual(['/_i18n/hy.json', '/_i18n/intl/hy.json', '/_i18n/kmr.json', '/_i18n/intl/kmr.json', '/_i18n/hy.json']);
    expect(heldCatalogBytes()).toBe(hyData + kmrData + hyCatalog);
  });

  it('reads exactly the files writeFormatData wrote for workerd, over all 216 registry languages', async () => {
    expect(LANGUAGES).toHaveLength(216);
    const perLanguage: Record<string, string[]> = {};
    for (const { code } of LANGUAGES) {
      reads = [];
      await load(code, { mode: 'production' });
      perLanguage[code] = intlReads();
    }
    const written = new Set(inject('assets').formatDataWritten);
    expect(written.size).toBe(122);
    expect(perLanguage).toEqual(
      Object.fromEntries(LANGUAGES.map(({ code }) => [code, written.has(code) ? [`/_i18n/intl/${code}.json`] : []])),
    );
  }, 120_000);

  it('reads no format data for en-XA and ar-XB in development', async () => {
    for (const code of ['en-XA', 'ar-XB']) {
      const t = (await load(code, { mode: 'development' })) as unknown as (key: string) => string;
      expect(typeof t('title'), code).toBe('string');
    }
    expect(reads).toEqual(['/_i18n/en-XA.json', '/_i18n/ar-XB.json']);
  });
});

describe('negative controls', () => {
  it('throws CatalogNotFoundError naming a removed format-data file, and returns no t', async () => {
    const refused = await load('hy', { mode: 'production' }, assetsWith(['/_i18n/intl/hy.json'])).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(CatalogNotFoundError);
    expect((refused as CatalogNotFoundError).failure).toEqual({ reason: 'not-served', path: '/_i18n/intl/hy.json', status: 404 });
    expect((refused as Error).message).toContain('No format data for hy: ASSETS answered 404 for /_i18n/intl/hy.json');
    expect(heldCatalogBytes()).toBe(0);
  });

  it('reads no format data for ace in production: every set resolves to id, which workerd ships', async () => {
    await load('ace', { mode: 'production' });
    expect(reads).toEqual(['/_i18n/ace.json']);
  });

  it('throws not-served for xx, a tag outside the registry, before asking which sets it lacks', async () => {
    const refused = await load('xx', { mode: 'production' }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogNotFoundError);
    expect((refused as CatalogNotFoundError).failure).toEqual({ reason: 'not-served', path: '/_i18n/xx.json', status: 404 });
    expect(reads).toEqual(['/_i18n/xx.json']);
  });
});

describe('the production path in workerd', () => {
  it('formats new’s date with its proxy ne’s pattern', async () => {
    await load('new', { mode: 'production' });
    expect(reads).toContain('/_i18n/intl/new.json');
    expect(formatDate(DAY, tag('new'), DATE_OPTIONS)).toBe(new DateTimeFormat('ne', DATE_OPTIONS).format(DAY));
    expect(formatDate(DAY, tag('new'), DATE_OPTIONS)).not.toMatch(/M\d\d/);
  });

  it.each(['ceb', 'tg'])('prints CLDR 48’s relative time of 3 days for %s, a workerd gap', async (code) => {
    await load(code, { mode: 'production' });
    expect(reads).toContain(`/_i18n/intl/${code}.json`);
    expect(formatRelativeTime({ value: 3, unit: 'day' }, tag(code))).toBe(RELATIVE_THREE_DAYS[code]);
  });

  it('keeps ceb’s message plurals: one for 3, after its data loads', async () => {
    await load('ceb', { mode: 'production' });
    expect(new Intl.PluralRules('ceb').select(3)).toBe('one');
    expect(pluralRuleFor('ceb').select(3)).toBe('one');
    expect(getPluralRules(tag('ceb')).select(3)).toBe('one');
  });

  it('formats ny’s date as its format_locale’s, and the root-pattern assert does not fire (PD-52)', async () => {
    await load('ny', { mode: 'production' });
    expect(formatDate(DAY, tag('ny'), DATE_OPTIONS)).toBe('January 15, 2026');
  });
});

describe('PD-88: time zones in workerd (hy, whose date formats through FormatJS)', () => {
  const at = (timeZone?: string) => formatDate(LATE, tag('hy'), timeZone === undefined ? ZONE_OPTIONS : { ...ZONE_OPTIONS, timeZone });

  it('reads the time-zone data once, for the first zone that needs it, pins it, and formats Asia/Yerevan as +04:00', async () => {
    const [hyCatalog, hyData, zoneData] = await Promise.all([bytes('/_i18n/hy.json'), bytes('/_i18n/intl/hy.json'), bytes(TIME_ZONE_DATA_PATH)]);
    await load('hy', { mode: 'production' });
    await load('hy', { mode: 'production', timeZone: 'UTC' });
    await load('hy', { mode: 'production', timeZone: HELD_ZONE.offset });
    expect(intlReads()).toEqual(['/_i18n/intl/hy.json']);
    await load('hy', { mode: 'production', timeZone: HELD_ZONE.zone });
    await load('hy', { mode: 'production', timeZone: HELD_ZONE.zone });
    expect(intlReads()).toEqual(['/_i18n/intl/hy.json', TIME_ZONE_DATA_PATH]);
    expect(heldCatalogBytes()).toBe(hyCatalog + hyData + zoneData);
    expect(at(HELD_ZONE.zone)).toBe(at(HELD_ZONE.offset));
    expect(at(HELD_ZONE.zone)).not.toBe(at('UTC'));
  });

  it('reads no time-zone data for a language whose date is the engine’s own: de', async () => {
    await load('de', { mode: 'production', timeZone: HELD_ZONE.zone });
    expect(intlReads()).toEqual([]);
  });

  it.each(REJECTED_ZONES)('refuses %s, a zone FormatJS cannot format, naming the language, the set and the zone', async (zone) => {
    await load('hy', { mode: 'production', timeZone: zone });
    expect(() => at(zone)).toThrow(I18nError);
    expect(() => at(zone)).toThrow(zoneRefusal('hy', zone));
  });

  it.each(UTC_NAMES)('formats %s, a name of UTC, as UTC, and reads no time-zone data for it', async (zone) => {
    await load('hy', { mode: 'production', timeZone: zone });
    expect(intlReads()).toEqual(['/_i18n/intl/hy.json']);
    expect(at(zone)).toBe(at('UTC'));
  });

  it.each(ABIDJAN_LINKS)('formats %s, which FormatJS resolves to Africa/Abidjan, as +00:00, labelled GMT', async (zone) => {
    await load('hy', { mode: 'production', timeZone: zone });
    expect(at(zone)).toBe(at('+00:00'));
    expect(zoneLabel(getDateTimeFormat(tag('hy'), { timeZone: zone, timeZoneName: 'short' }))).toBe('GMT');
  });

  it('formats a date given no zone in workerd’s own zone, UTC', async () => {
    await load('hy', { mode: 'production' });
    expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('UTC');
    expect(at()).toBe(at('UTC'));
    expect(at()).not.toBe(at(HELD_ZONE.offset));
  });

  it('pins the time-zone data inside maxBytes: a bound below it throws CatalogTooLargeError naming it, and changes nothing', async () => {
    const [hyData, zoneData] = await Promise.all([bytes('/_i18n/intl/hy.json'), bytes(TIME_ZONE_DATA_PATH)]);
    await load('hy', { mode: 'production' });
    const held = heldCatalogBytes();
    // Below the two pinned files: evicting hy's catalog would not make room.
    const maxBytes = hyData + zoneData - 1;
    const refused = await load('hy', { mode: 'production', timeZone: HELD_ZONE.zone, maxBytes }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CatalogTooLargeError);
    expect(refused).toMatchObject({ path: TIME_ZONE_DATA_PATH, bytes: zoneData, pinnedBytes: hyData, maxBytes });
    expect(heldCatalogBytes()).toBe(held);
    console.info(`add-golden-tz as ${TIME_ZONE_DATA_PATH}: ${zoneData} B`);
  });
});
