/**
 * `catalogFor`'s format data in workerd (D13, option B; phase-7-cldr-data.md step 3, Q1, Q2): read through the
 * test Worker's real `ASSETS` binding at `/_i18n/intl/<tag>.json` exactly where `formatDataSets(tag, 'workerd')` is
 * non-empty, counted under `maxBytes`, and registered before the `t` is returned. Each test counts `ASSETS` reads.
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, inject, it } from 'vitest';

import { pluralRuleFor } from '../../src/registry/format-locale.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { CatalogNotFoundError, I18nError } from '../../src/shared/errors.js';
import { formatDate, formatDateToParts, getDateTimeFormat } from '../../src/shared/format/date.js';
import { getPluralRules } from '../../src/shared/format/plural.js';
import { formatRelativeTime } from '../../src/shared/format/relative-time.js';
import * as shared from '../../src/shared/index.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { heldCatalogBytes, resetCatalogCache } from '../../src/workers/catalog-for.js';
import type { AssetsEnv, CatalogForOptions } from '../../src/workers/catalog-for.js';
import { catalogFor } from '../../src/workers/index.js';
import {
  ABIDJAN_LINKS,
  DATE_OPTIONS,
  DAY,
  HELD_ZONE,
  LATE,
  RELATIVE_THREE_DAYS,
  SPLIT_ZONES,
  UNKNOWN_ZONE,
  UTC_NAMES,
  ZONE_OPTIONS,
  zoneLabel,
  zoneRefusal,
} from '../format-data/cases.ts';
import { BENGALI_SCRIPT, CARRIED, HELD, KEPT_KEYS, MASKED, MEETEI, SOUTH_AFRICAN, samples } from '../format-data/formatjs-move-cases.ts';
import type { Formatters } from '../format-data/formatjs-move-cases.ts';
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

describe('catalogFor reads a language’s format data with its catalog', () => {
  it('reads exactly the files writeFormatData wrote for workerd, over all 191 registry languages', async () => {
    expect(LANGUAGES).toHaveLength(191);
    const perLanguage: Record<string, string[]> = {};
    for (const { code } of LANGUAGES) {
      reads = [];
      await load(code, { mode: 'production' });
      perLanguage[code] = intlReads();
    }
    const written = new Set(inject('assets').formatDataWritten);
    // 113 before decision 78: ht, ny, dv, iu, myv, ltg and skr now format every set as a locale workerd prints.
    // 106 before decision 83: hi's list now formats through FormatJS.
    expect(written.size).toBe(107);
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

  it.each(['ts', 'tg'])('prints CLDR 48’s relative time of 3 days for %s, a workerd gap', async (code) => {
    await load(code, { mode: 'production' });
    expect(reads).toContain(`/_i18n/intl/${code}.json`);
    expect(formatRelativeTime({ value: 3, unit: 'day' }, tag(code))).toBe(RELATIVE_THREE_DAYS[code]);
  });

  it('keeps gd’s message plurals: few for 3, after its data loads', async () => {
    await load('gd', { mode: 'production' });
    expect(reads).toContain('/_i18n/intl/gd.json');
    expect(new Intl.PluralRules('gd').select(3)).toBe('few');
    expect(pluralRuleFor('gd').select(3)).toBe('few');
    expect(getPluralRules(tag('gd')).select(3)).toBe('few');
  });

  it('formats ny’s date as its format_locale’s, and the root-pattern assert does not fire (PD-52)', async () => {
    await load('ny', { mode: 'production' });
    expect(formatDate(DAY, tag('ny'), DATE_OPTIONS)).toBe('January 15, 2026');
  });
});

describe('PD-88: time zones in workerd (hy, whose date formats through FormatJS), with no time-zone data', () => {
  const at = (timeZone?: string) => formatDate(LATE, tag('hy'), timeZone === undefined ? ZONE_OPTIONS : { ...ZONE_OPTIONS, timeZone });
  const label = (options: Intl.DateTimeFormatOptions) => zoneLabel(getDateTimeFormat(tag('hy'), options));

  it('reads no time-zone data for any zone, and formats Asia/Yerevan as +04:00 from the engine’s wall time', async () => {
    const [hyCatalog, hyData] = await Promise.all([bytes('/_i18n/hy.json'), bytes('/_i18n/intl/hy.json')]);
    for (const timeZone of [undefined, 'UTC', HELD_ZONE.offset, HELD_ZONE.zone, 'America/St_Johns']) {
      await load('hy', { mode: 'production', timeZone });
    }
    expect(intlReads()).toEqual(['/_i18n/intl/hy.json']);
    expect(heldCatalogBytes()).toBe(hyCatalog + hyData);
    expect(at(HELD_ZONE.zone)).toBe(at(HELD_ZONE.offset));
    expect(at(HELD_ZONE.zone)).not.toBe(at('UTC'));
    // No time-zone data loaded: `tzData` holds only the `Etc/GMT±N` zones FormatJS 8.2.2 starts with.
    expect(Object.keys((DateTimeFormat as unknown as { tzData: object }).tzData).filter((zone) => !/^Etc\/GMT[+-]\d{1,2}$/u.test(zone))).toEqual([]);
  });

  it('reads no time-zone data for a language whose date is the engine’s own: de', async () => {
    await load('de', { mode: 'production', timeZone: HELD_ZONE.zone });
    expect(intlReads()).toEqual([]);
  });

  it.each(SPLIT_ZONES)('formats %s, which FormatJS cannot, as its offset %s', async (zone, offset) => {
    await load('hy', { mode: 'production', timeZone: zone });
    expect(at(zone)).toBe(at(offset));
  });

  it('refuses a zone neither FormatJS nor the engine knows, naming the language and the zone', async () => {
    await load('hy', { mode: 'production' });
    expect(() => at(UNKNOWN_ZONE)).toThrow(I18nError);
    expect(() => at(UNKNOWN_ZONE)).toThrow(zoneRefusal('hy', UNKNOWN_ZONE));
  });

  it.each(UTC_NAMES)('formats %s, a name of UTC, as UTC, and reads no time-zone data for it', async (zone) => {
    await load('hy', { mode: 'production', timeZone: zone });
    expect(intlReads()).toEqual(['/_i18n/intl/hy.json']);
    expect(at(zone)).toBe(at('UTC'));
  });

  it.each(ABIDJAN_LINKS)('formats %s as +00:00, labelled with the engine’s offset GMT+0', async (zone) => {
    await load('hy', { mode: 'production', timeZone: zone });
    expect(at(zone)).toBe(at('+00:00'));
    expect(label({ hour: 'numeric', minute: '2-digit', timeZone: zone, timeZoneName: 'short' })).toBe('GMT+0');
  });

  it('formats a date given no zone in workerd’s own zone, UTC', async () => {
    await load('hy', { mode: 'production' });
    expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('UTC');
    expect(at()).toBe(at('UTC'));
    expect(at()).not.toBe(at(HELD_ZONE.offset));
  });

  it.each([
    ['Asia/Bangkok', 'GMT+7'],
    ['America/St_Johns', 'GMT-3:30'],
    ['Asia/Kathmandu', 'GMT+5:45'],
  ])('labels %s with the engine’s offset, %s, wherever FormatJS prints a zone name', async (timeZone, offset) => {
    await load('hy', { mode: 'production' });
    const named: Intl.DateTimeFormatOptions[] = [
      { timeStyle: 'full' },
      { timeStyle: 'long' },
      { dateStyle: 'full', timeStyle: 'full' },
      ...(['short', 'long', 'shortOffset', 'longOffset', 'shortGeneric', 'longGeneric'] as const).map((timeZoneName) => ({
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName,
      })),
    ] as Intl.DateTimeFormatOptions[];
    for (const options of named) expect(label({ ...options, timeZone }), JSON.stringify(options)).toBe(offset);
    const range = getDateTimeFormat(tag('hy'), { timeStyle: 'long', timeZone }).formatRangeToParts(LATE, LATE + 3_600_000);
    const labels = range.filter((part) => part.type === 'timeZoneName').map((part) => part.value);
    expect(labels.length).toBeGreaterThan(0);
    expect(new Set(labels)).toEqual(new Set([offset]));
  });

  it('keeps FormatJS’s own label in UTC: UTC', async () => {
    await load('hy', { mode: 'production' });
    expect(label({ timeStyle: 'long', timeZone: 'UTC' })).toBe('UTC');
    expect(label({ timeStyle: 'full', timeZone: 'Etc/UTC' })).toBe(label({ timeStyle: 'full', timeZone: 'UTC' }));
  });
});

describe('date options outside KEPT_DATE_OPTIONS: refused in every language where catalogFor refuses them, printed by hy as keptFallback’s kept set in production', () => {
  const OUTSIDE = { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' } as const;
  const FALLBACK = { dateStyle: 'full', timeStyle: 'short', hour12: false, timeZone: 'UTC' } as const;
  const KEPT = { month: 'long', timeZone: 'UTC' } as const;
  const refused = (code: string) => () => formatDate(LATE, tag(code), OUTSIDE);
  const REFUSAL = 'the date options {"weekday":"short","hour":"2-digit","minute":"2-digit","hour12":false,"timeZone":"UTC"} are outside KEPT_DATE_OPTIONS';

  it('throws outside production, naming the language and the option set; a kept set does not', async () => {
    for (const mode of ['development', 'staging'] as const) {
      resetCatalogCache();
      await load('hy', { mode });
      expect(refused('hy'), mode).toThrow(I18nError);
      expect(refused('hy'), mode).toThrow(`hy: ${REFUSAL}`);
      expect(() => formatDate(LATE, tag('hy'), KEPT), mode).not.toThrow();
    }
  });

  it('prints keptFallback’s kept set in production for a short weekday with a 24-hour time: each field asked for, on that clock', async () => {
    await load('hy', { mode: 'production' });
    expect(formatDate(LATE, tag('hy'), OUTSIDE)).toBe(formatDate(LATE, tag('hy'), FALLBACK));
    const fields = formatDateToParts(LATE, tag('hy'), OUTSIDE).map(({ type }) => type);
    for (const field of ['weekday', 'hour', 'minute']) expect(fields, field).toContain(field);
    expect(fields).not.toContain('dayPeriod');
    expect(getDateTimeFormat(tag('hy'), OUTSIDE).resolvedOptions().hourCycle).toBe('h23');
  });

  it('refuses as refuseUnkeptDates says, whatever the mode: a test run in production mode, a production run in development', async () => {
    await load('hy', { mode: 'production', refuseUnkeptDates: true });
    expect(refused('hy')).toThrow(`hy: ${REFUSAL}`);
    await load('hy', { mode: 'development', refuseUnkeptDates: false });
    expect(refused('hy')).not.toThrow();
  });

  it('follows each call, a hit as well as a load, whichever formatter is cached', async () => {
    await load('hy', { mode: 'production' });
    expect(refused('hy')).not.toThrow();
    reads = [];
    await load('hy', { mode: 'development' });
    expect(reads).toEqual([]);
    expect(refused('hy')).toThrow(`hy: ${REFUSAL}`);
    await load('hy', { mode: 'production' });
    expect(refused('hy')).not.toThrow();
  });

  it('follows each language’s own calls where two share data: ne and new', async () => {
    await load('ne', { mode: 'development' });
    await load('new', { mode: 'production' });
    expect(refused('ne')).toThrow(`ne: ${REFUSAL}`);
    expect(refused('new')).not.toThrow();
    await load('ne', { mode: 'production' });
    await load('new', { mode: 'development' });
    expect(refused('ne')).not.toThrow();
    expect(refused('new')).toThrow(`new: ${REFUSAL}`);
  });

  it('throws in a language whose date is the engine’s own as well, in development and in a test run; not in production: en, de', async () => {
    for (const code of ['en', 'de']) {
      await load(code, { mode: 'development' });
      expect(refused(code), code).toThrow(I18nError);
      expect(refused(code), code).toThrow(`${code}: ${REFUSAL}`);
      expect(() => formatDate(LATE, tag(code), KEPT), code).not.toThrow();
      // The template's test environment: production mode, refusing (makeTestEnv's I18N_REFUSE_UNKEPT_DATES).
      await load(code, { mode: 'production', refuseUnkeptDates: true });
      expect(refused(code), code).toThrow(`${code}: ${REFUSAL}`);
      await load(code, { mode: 'production' });
      expect(formatDate(LATE, tag(code), OUTSIDE), code).toBe(new Intl.DateTimeFormat(code, OUTSIDE).format(LATE));
    }
  });
});

describe('the FormatJS majors move in workerd, production mode (kept dates)', () => {
  const workerd = shared as unknown as Formatters;
  const kept = (printed: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(printed).filter(([key]) => KEPT_KEYS(key)));
  const subset = (printed: Record<string, string>, expected: Readonly<Record<string, string>>): Record<string, string> =>
    Object.fromEntries(Object.keys(expected).map((key) => [key, printed[key] ?? '(none)']));

  it('the 12 print what their format_locale prints, South African numbers for ss, ve and nr, Meetei Mayek for mni-Mtei', async () => {
    for (const [code, target] of Object.entries(MASKED)) {
      await load(code, { mode: 'production' });
      const printed = kept(samples(workerd, code));
      expect(printed, code).toEqual(kept(samples(workerd, target)));
      if (target === 'en-ZA') expect(subset(printed, SOUTH_AFRICAN), code).toEqual(SOUTH_AFRICAN);
      if (code === 'mni-Mtei') {
        expect(subset(printed, MEETEI)).toEqual(MEETEI);
        expect(Object.values(printed).filter((p) => BENGALI_SCRIPT.test(p))).toEqual([]);
      }
    }
  });

  it('gn, pap, ts and tpi read their own files and print what they printed on the held majors', async () => {
    for (const code of CARRIED) {
      reads = [];
      await load(code, { mode: 'production' });
      expect(intlReads(), code).toEqual([`/_i18n/intl/${code}.json`]);
      expect(subset(samples(workerd, code), kept(HELD[code])), code).toEqual(kept(HELD[code]));
    }
  });
});
