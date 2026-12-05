/**
 * The FormatJS fields `shared/format-data.ts` reads and writes that FormatJS does not document, as FormatJS 7.8.1 has
 * them: the alarm for a FormatJS upgrade. `dropFormatData` frees a language by deleting its keys from each class's
 * static `localeData` and `availableLocales`, and frees `DateTimeFormat`'s module-private `rawLocaleData` and
 * `processedLocales` entries by adding a small entry under the locale, which replaces them and every `localeData` key
 * that held the old one. A Worker formats a zone FormatJS has no data for split, which it reads off the static
 * `tzData` holding no zone but the 26 `Etc/GMT±N` ones FormatJS 8.2.2 starts with.
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import ListFormat from '@formatjs/intl-listformat';
import { NumberFormat } from '@formatjs/intl-numberformat';
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat';
import { describe, expect, it, vi } from 'vitest';

import { readFormatData, readPayload } from '../../src/build/format-data.js';
import type { FormatDataSet } from '../../src/registry/sets.js';
import { dropFormatData, formatJsFor, registerFormatData } from '../../src/shared/format-data.js';
import type { FormatJsClass } from '../../src/shared/format-data.js';

interface Internals {
  localeData: Record<string, unknown>;
  availableLocales: Set<string>;
  __addLocaleData(...data: unknown[]): void;
  supportedLocalesOf(locales: string[]): string[];
}
const CLASSES: [FormatDataSet, Internals][] = [
  ['number', NumberFormat],
  ['date', DateTimeFormat],
  ['relativeTime', RelativeTimeFormat as unknown as Internals],
  ['list', ListFormat as unknown as Internals],
];
/** The keys of `Class.localeData` holding `held`. */
const keysOf = (Class: Internals, held: unknown): string[] => Object.keys(Class.localeData).filter((key) => Class.localeData[key] === held);

describe('FormatJS’s locale fields, on each of the four classes', () => {
  it.each(CLASSES)('%s: __addLocaleData fills localeData and availableLocales for the locale and its default region', (set, Class) => {
    Class.__addLocaleData(...readPayload(set, 'hy'));
    const held = Class.localeData['hy'];
    expect(held).toBeTypeOf('object');
    expect(keysOf(Class, held)).toEqual(expect.arrayContaining(['hy', 'hy-AM']));
    expect([Class.availableLocales.has('hy'), Class.availableLocales.has('hy-AM')]).toEqual([true, true]);
    expect(Class.supportedLocalesOf(['hy'])).toEqual(['hy']);
  });

  it.each(CLASSES)('%s: dropFormatData deletes every key holding the language’s data, and FormatJS no longer claims it', (set, Class) => {
    registerFormatData('ka', { [set]: readPayload(set, 'ka') }, { [set]: Class as unknown as FormatJsClass });
    const held = Class.localeData['ka'];
    expect(keysOf(Class, held).length).toBeGreaterThan(0);
    expect(formatJsFor(set, 'ka')).toBe(Class);
    dropFormatData('ka');
    expect(keysOf(Class, held)).toEqual([]);
    expect(Class.localeData['ka']).toBeUndefined();
    expect([Class.availableLocales.has('ka'), Class.availableLocales.has('ka-GE')]).toEqual([false, false]);
    expect(Class.supportedLocalesOf(['ka'])).toEqual([]);
    expect(formatJsFor(set, 'ka')).toBeUndefined();
  });
});

describe('a language FormatJS holds under its canonical form (kmr, under the engine’s ku)', () => {
  it('date: dropFormatData frees it under both, and FormatJS claims neither', () => {
    const Class = DateTimeFormat as unknown as Internals;
    const aliased = (keys: Iterable<string>): string[] => [...keys].filter((key) => /^(?:kmr|ku)(?:-|$)/u.test(key));
    expect(Intl.getCanonicalLocales('kmr')).toEqual(['ku']);
    registerFormatData('kmr', readFormatData('kmr', ['date']), { date: Class as unknown as FormatJsClass });
    expect(aliased(Object.keys(Class.localeData))).not.toEqual([]);
    dropFormatData('kmr');
    expect(aliased(Object.keys(Class.localeData))).toEqual([]);
    expect(aliased(Class.availableLocales)).toEqual([]);
    expect(Class.supportedLocalesOf(['kmr', 'ku'])).toEqual([]);
  });
});

describe('DateTimeFormat’s module-private maps', () => {
  it('adding a locale again replaces the parsed data at every localeData key that held it', () => {
    const Class = DateTimeFormat as unknown as Internals;
    Class.__addLocaleData(...readPayload('date', 'is'));
    const first = Class.localeData['is'];
    const keys = keysOf(Class, first);
    expect(keys).toEqual(expect.arrayContaining(['is', 'is-IS']));
    Class.__addLocaleData(...readPayload('date', 'is'));
    expect(keysOf(Class, first)).toEqual([]);
    expect(keysOf(Class, Class.localeData['is'])).toEqual(keys);
  });

  it('dropFormatData adds a small entry under a date language before deleting its keys, replacing the parsed data at each', () => {
    const Class = DateTimeFormat as unknown as Internals;
    registerFormatData('lv', readFormatData('lv', ['date']), { date: Class as unknown as FormatJsClass });
    new DateTimeFormat('lv', { dateStyle: 'full', timeZone: 'UTC' }).format(0);
    const parsed = Class.localeData['lv'];
    const keys = keysOf(Class, parsed);
    const added: { locale: string; keys: string[]; skeletons: number }[] = [];
    const add = Class.__addLocaleData.bind(Class);
    const spy = vi.spyOn(Class, '__addLocaleData').mockImplementation((...data: unknown[]) => {
      add(...data);
      const [{ locale, data: entry }] = data as [{ locale: string; data: { formats: object } }];
      added.push({ locale, keys: keysOf(Class, Class.localeData[locale]), skeletons: Object.keys(entry.formats).length });
    });
    try {
      dropFormatData('lv');
    } finally {
      spy.mockRestore();
    }
    expect(keys).toEqual(expect.arrayContaining(['lv', 'lv-LV']));
    expect(added).toEqual([{ locale: 'lv', keys, skeletons: 0 }]);
    expect(keysOf(Class, parsed)).toEqual([]);
  });

  it('formats a dropped language again, as before, once its data is registered again', () => {
    const format = () => new DateTimeFormat('mk', { dateStyle: 'full', timeStyle: 'short', timeZone: 'UTC' }).format(Date.UTC(2026, 0, 15, 22));
    registerFormatData('mk', readFormatData('mk', ['date']), { date: DateTimeFormat });
    const printed = format();
    dropFormatData('mk');
    expect(DateTimeFormat.supportedLocalesOf(['mk'])).toEqual([]);
    registerFormatData('mk', readFormatData('mk', ['date']), { date: DateTimeFormat });
    expect(format()).toBe(printed);
  });
});

describe('DateTimeFormat’s time-zone data', () => {
  it('is a static object holding only the 26 Etc/GMT±N zones until __addTZData: what the split reads', () => {
    const { tzData } = DateTimeFormat as unknown as { tzData: unknown };
    expect(tzData).toBeTypeOf('object');
    const hours = [...Array.from({ length: 12 }, (_, i) => `+${12 - i}`), ...Array.from({ length: 14 }, (_, i) => `-${i + 1}`)];
    expect(Object.keys(tzData as object)).toEqual(hours.map((hour) => `Etc/GMT${hour}`));
  });
});
