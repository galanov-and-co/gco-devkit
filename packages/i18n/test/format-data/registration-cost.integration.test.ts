/**
 * What a format-data registration costs: a FormatJS `DateTimeFormat` construction parses
 * the language's whole pattern table, about 12 ms and 4 MiB per language, so registering date data and the
 * root-pattern assert read FormatJS's data instead of constructing one; and a registration drops only the cached
 * formatters it can change. A registration refuses wherever constructing a formatter refuses, through the constructor
 * where the data leaves the answer open.
 */

import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import ListFormat from '@formatjs/intl-listformat';
import { NumberFormat } from '@formatjs/intl-numberformat';
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { readFormatData, readPayload, writeFormatData } from '../../src/build/format-data.js';
import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { I18nError } from '../../src/shared/errors.js';
import { formatDate, getDateTimeFormat } from '../../src/shared/format/date.js';
import { getNumberFormat } from '../../src/shared/format/number.js';
import { dropFormatData, localeChain, registerFormatData } from '../../src/shared/format-data.js';
import type { FormatJsClass } from '../../src/shared/format-data.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { assertNoRootPattern } from '../../src/shared/root-pattern.js';
import { catalogForWith, formatDataPath } from '../../src/workers/catalog-for.js';
import type { AssetsEnv } from '../../src/workers/catalog-for.js';
import { DATE_OPTIONS, DAY } from './cases.ts';
import { nyOwnDate } from './ny-own-date.ts';

const tag = toLocaleTag;

/** FormatJS's `DateTimeFormat` behind a proxy counting its constructions. */
function counted(): { Class: FormatJsClass; constructed: () => number } {
  let constructed = 0;
  const Class = new Proxy(DateTimeFormat, {
    construct(target, args, newTarget) {
      constructed += 1;
      return Reflect.construct(target, args, newTarget) as object;
    },
  }) as unknown as FormatJsClass;
  return { Class, constructed: () => constructed };
}

/** What registering `data` for `code`'s date set did: `ok`, or the refusal's message. */
function register(code: string, data: readonly unknown[], Class: FormatJsClass): string {
  try {
    registerFormatData(code, { date: data }, { date: Class });
    return 'ok';
  } catch (error) {
    return (error as Error).message;
  }
}

/** What constructing a formatter for `code` decides: whether one resolves on the chain. */
function constructedVerdict(code: string): 'ok' | 'refused' {
  const locale = resolveFormatLocale(code, 'date');
  let resolved = 'no locale';
  try {
    resolved = new DateTimeFormat(locale).resolvedOptions().locale;
  } catch {
    // The constructor's refusal: `no locale`.
  }
  return localeChain(locale).includes(resolved) ? 'ok' : 'refused';
}

const formatJsDate = (format: Intl.DateTimeFormat): boolean => format.constructor === DateTimeFormat;

describe('registering date data', () => {
  it('constructs no DateTimeFormat, and the language then formats through FormatJS', () => {
    const { Class, constructed } = counted();
    expect(register('hy', readFormatData('hy', ['date']).date ?? [], Class)).toBe('ok');
    expect(constructed()).toBe(0);
    expect(formatDate(DAY, tag('hy'), DATE_OPTIONS)).toBe(new DateTimeFormat('hy', DATE_OPTIONS).format(DAY));
    expect(constructed()).toBe(1);
  });

  it('through catalogFor constructs no DateTimeFormat for a FormatJS-date language, root-pattern assert included', async () => {
    const { Class, constructed } = counted();
    const classes = {
      number: NumberFormat as unknown as FormatJsClass,
      date: Class,
      relativeTime: RelativeTimeFormat as unknown as FormatJsClass,
      list: ListFormat as unknown as FormatJsClass,
    };
    const catalogFor = catalogForWith({
      registerFormatData: (code, data, options) => registerFormatData(code, data, classes, options),
      dropFormatData,
    });
    expect(formatDataSets('ka', 'workerd')).toContain('date');
    const dir = mkdtempSync(path.join(tmpdir(), 'i18n-registration-cost-'));
    let data: string;
    try {
      const [file] = writeFormatData(['ka'], 'workerd', dir);
      data = readFileSync(file ?? '', 'utf8');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const served = new Map([
      ['/_i18n/ka.json', '{}'],
      [formatDataPath('ka'), data],
    ]);
    const env: AssetsEnv = {
      ASSETS: {
        fetch: (request) => {
          const body = served.get(new URL(request.url).pathname);
          return Promise.resolve(body === undefined ? new Response('not found', { status: 404 }) : new Response(body));
        },
      },
    };
    await catalogFor(env, tag('ka'), { mode: 'production' });
    expect(constructed()).toBe(0);
    expect(formatJsDate(getDateTimeFormat(tag('ka'), DATE_OPTIONS))).toBe(true);
  });
});

describe('the registration check refuses what the constructed check refused', () => {
  it('data on no locale of the chain, while another language’s is held: FormatJS resolves that one', () => {
    const { Class, constructed } = counted();
    expect(register('mt', [], Class)).toMatch(/^mt: its date data did not register for "mt"; FormatJS resolved "[a-zA-Z-]+" instead$/);
    expect(constructed()).toBe(1);
  });

  it('a class holding no data at all: construction throws, and the check names no locale', () => {
    const empty = class {
      static localeData = {};
      static __addLocaleData(): void { /* registers no data */ }
      constructor() {
        throw new RangeError('No locale data has been added');
      }
    } as unknown as FormatJsClass;
    expect(register('mt', [], empty)).toBe('mt: its date data did not register for "mt"; FormatJS resolved "no locale" instead');
  });

  it('data with no calendar to format: constructed, as before', () => {
    const { Class, constructed } = counted();
    const [entry] = readPayload('date', 'si') as { locale: string; data: Record<string, unknown> }[];
    const noCalendar = { ...entry, data: { ...entry?.data, formats: {} } };
    const verdict = register('si', [noCalendar], Class);
    expect(constructed()).toBe(1);
    expect(verdict === 'ok' ? 'ok' : 'refused').toBe(constructedVerdict('si'));
  });

  it('data held only for the locale’s parent, beside a sibling region’s: constructed, as before', () => {
    const { Class, constructed } = counted();
    expect(register('pt', readPayload('date', 'pt'), Class)).toBe('ok');
    expect(register('pt-PT', readPayload('date', 'pt-PT'), Class)).toBe('ok');
    const before = constructed();
    const verdict = register('pt-AO', [], Class);
    expect(constructed()).toBe(before + 1);
    expect(verdict === 'ok' ? 'ok' : 'refused').toBe(constructedVerdict('pt-AO'));
  });

  it('data held under the code but not its canonical form (V8’s ku for kmr): constructed, as before', () => {
    expect(Intl.getCanonicalLocales('kmr')).toEqual(['ku']);
    const { Class, constructed } = counted();
    // FormatJS 8.2.2 adds data under the canonical form alone, so the data it parsed for `ku` is moved to `kmr`.
    const { localeData, availableLocales } = Class as Required<FormatJsClass>;
    Class.__addLocaleData(...readPayload('date', 'kmr'));
    const held = localeData['ku'];
    for (const key of Object.keys(localeData).filter((key) => localeData[key] === held)) {
      delete localeData[key];
      availableLocales.delete(key);
    }
    localeData['kmr'] = held;
    availableLocales.add('kmr');
    const verdict = register('kmr', [], Class);
    expect(constructed()).toBe(1);
    expect(verdict === 'ok' ? 'ok' : 'refused').toBe(constructedVerdict('kmr'));
  });

  it('the narrowing: data the constructor refuses past what registration reads is accepted, and its first date throws', () => {
    const { Class, constructed } = counted();
    const [entry] = readPayload('date', 'si') as { locale: string; data: Record<string, unknown> }[];
    // An empty Gregorian table: never in a FormatJS `locale-data` file, so never in `writeFormatData`'s output.
    const emptyTable = { ...entry, locale: 'xz', data: { ...entry?.data, formats: { gregory: {} } } };
    expect(register('xz', [emptyTable], Class)).toBe('ok');
    expect(constructed()).toBe(0);
    expect(constructedVerdict('xz')).toBe('refused');
    // A date style formats from the style patterns; a component bag reads the table, and throws there.
    expect(() => formatDate(DAY, tag('xz'), { month: 'long', day: 'numeric', timeZone: 'UTC' })).toThrow(TypeError);
  });

  it('every other set keeps the constructed check', () => {
    const constructed: string[] = [];
    const number = class {
      static __addLocaleData(): void { /* registers no data */ }
      constructor(readonly locale: string) {
        constructed.push(locale);
      }
      resolvedOptions() {
        return { locale: 'xx' };
      }
    } as unknown as FormatJsClass;
    expect(() => registerFormatData('mt', { number: [] }, { number })).toThrow(I18nError);
    expect(constructed).toEqual(['mt']);
  });
});

describe('the root-pattern assert on the FormatJS path', () => {
  it('reads the registered month names without constructing a DateTimeFormat', () => {
    const { Class, constructed } = counted();
    expect(register('ig', readFormatData('ig', ['date']).date ?? [], Class)).toBe('ok');
    assertNoRootPattern(tag('ig'));
    expect(constructed()).toBe(0);
  });

  it('probes data naming a month with a root placeholder, and throws naming the language', () => {
    const { Class, constructed } = counted();
    // ny's own CLDR date data names its months M01–M12 (decisions.md PD-52); `xx` resolves to itself.
    expect(register('xx', nyOwnDate(), Class)).toBe('ok');
    expect(() => assertNoRootPattern(tag('xx'))).toThrow(
      'xx: the date set prints the ICU root pattern "2026 M01 15", so this runtime lacks the language\'s date data',
    );
    expect(constructed()).toBe(1);
  });

  it('probes, and passes, data whose root placeholder is in a width the probe does not print', () => {
    const { Class, constructed } = counted();
    const [entry] = readPayload('date', 'is') as { locale: string; data: { month: Record<string, string[]> } }[];
    const shortRoot = { ...entry, data: { ...entry?.data, month: { ...entry?.data.month, short: ['M01'] } } };
    // `xy` resolves to itself, so this data routes no registry language.
    expect(register('xy', [shortRoot], Class)).toBe('ok');
    expect(() => assertNoRootPattern(tag('xy'))).not.toThrow();
    expect(constructed()).toBe(1);
  });
});

describe('a registration drops only the cached formatters it can change', () => {
  it('keeps other locales’, and rebuilds those of the locale it routes and every tag resolving there', () => {
    expect(resolveFormatLocale('new', 'date')).toBe('ne');
    expect(resolveFormatLocale('ne-NP', 'date')).toBe('ne-NP');
    const de = getDateTimeFormat(tag('de'), DATE_OPTIONS);
    const deNumber = getNumberFormat(tag('de'));
    const neNp = getDateTimeFormat(tag('ne-NP'), DATE_OPTIONS);
    const ne = getDateTimeFormat(tag('ne'), DATE_OPTIONS);
    const newari = getDateTimeFormat(tag('new'), DATE_OPTIONS);
    expect([ne, newari].map(formatJsDate)).toEqual([false, false]);

    registerFormatData('new', readFormatData('new', ['date']), { date: DateTimeFormat });

    expect(getDateTimeFormat(tag('de'), DATE_OPTIONS)).toBe(de);
    expect(getNumberFormat(tag('de'))).toBe(deNumber);
    expect(getDateTimeFormat(tag('ne-NP'), DATE_OPTIONS)).toBe(neNp);
    const [neAfter, newariAfter] = [getDateTimeFormat(tag('ne'), DATE_OPTIONS), getDateTimeFormat(tag('new'), DATE_OPTIONS)];
    expect([neAfter, newariAfter].map(formatJsDate)).toEqual([true, true]);

    // Repeated: the same data again rebuilds the routed locale's formatters and keeps the rest.
    registerFormatData('new', readFormatData('new', ['date']), { date: DateTimeFormat });
    expect(getDateTimeFormat(tag('de'), DATE_OPTIONS)).toBe(de);
    expect(getDateTimeFormat(tag('ne'), DATE_OPTIONS)).not.toBe(neAfter);
    expect(getDateTimeFormat(tag('ne'), DATE_OPTIONS).format(DAY)).toBe(neAfter.format(DAY));
  });
});
