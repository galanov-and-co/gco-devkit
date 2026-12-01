/**
 * Italian's long compact thousand is CLDR's one compact pattern without a digit placeholder in a registry language:
 * the package's formatters print it as Node's ICU does, on the React Native path and where the web path routes
 * Italian's numbers through FormatJS.
 */
import { Script } from 'node:vm';
import type { Context } from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

import { compileSource, compileTranslation } from '../../src/build/compile.js';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import { NUMBER_OPTIONS, UNIT_OPTIONS, bundleWeb, reactNativeRealm, webRealm } from './option-sweep.ts';
import { bundleEntries } from './react-native-alone.ts';

type Options = Record<string, unknown>;
type Cell = readonly [value: number, options: Options];

const LONG = { notation: 'compact', compactDisplay: 'long' } as const;
/** Each side of the numbers that round to one thousand, and of the fractions a percent multiplies to it. */
const VALUES = [999.4, 999.5, 1000, 1001, 1049, 1049.9, 1050, -999.5, -1000, -1049, 9.995, 10, 10.49, -10, 1e6, 1];
const THOUSAND = [999.5, 1000, 1049, -1000];
const CELLS: Cell[] = [
  ...NUMBER_OPTIONS.filter((o) => o['notation'] === 'compact').flatMap((o) => VALUES.map((v) => [v, o] as const)),
  ...UNIT_OPTIONS.flatMap((o) => THOUSAND.map((v) => [v, { ...o, ...LONG }] as const)),
  ...['USD', 'EUR', 'JPY', 'KWD'].flatMap((currency) =>
    ['standard', 'accounting'].flatMap((currencySign) =>
      ['auto', 'always', 'never', 'exceptZero', 'negative'].flatMap((signDisplay) =>
        THOUSAND.map((v) => [v, { ...LONG, style: 'currency', currency, currencyDisplay: 'name', currencySign, signDisplay }] as const),
      ),
    ),
  ),
  ...['arab', 'arabext', 'latn', 'deva'].flatMap((numberingSystem) => [1000, -1000].map((v) => [v, { ...LONG, numberingSystem }] as const)),
];
const percent = ([, options]: Cell): boolean => options['style'] === 'percent';

const PRINT = `(function (cells) {
  var locale = i18n.toLocaleTag('it');
  return JSON.stringify(cells.map(function (cell) { try { return i18n.formatNumber(cell[0], locale, cell[1]); } catch (e) { return '(threw ' + e + ')'; } }));
})`;
const print = (realm: Context, cells: readonly Cell[]): string[] => JSON.parse(new Script(`${PRINT}(${JSON.stringify(cells)})`).runInContext(realm) as string) as string[];
const evaluate = (realm: Context, expression: string): unknown => JSON.parse(new Script(`JSON.stringify(${expression})`).runInContext(realm) as string);

describe.each(['React Native', 'web'])('Italian’s long compact thousand, on the %s path', (path) => {
  let realm: Context;
  beforeAll(async () => {
    realm = path === 'web' ? webRealm(await bundleWeb(), 'it', ['number']) : reactNativeRealm(await bundleEntries(), 'it');
  });

  // 2,316 cells: 0.3–1.1 s as the only file, 2.6–4.2 s in the package's suite, and 5.2 s, past Vitest's 5 s default,
  // beside 27 files on a loaded machine.
  it('prints as Node’s ICU prints it, code point for code point, in every style but percent', () => {
    const cells = CELLS.filter((cell) => !percent(cell));
    expect(cells.length).toBeGreaterThan(1700);
    const node = cells.map(([value, options]) => new Intl.NumberFormat('it', options).format(value));
    expect(node.filter((printed) => /\bmille\b/.test(printed)).length).toBeGreaterThan(350);
    expect(print(realm, cells)).toEqual(node);
  }, WALK_TIMEOUT_MS);

  it('prints the word alone in percent too, with the percent sign, as Node’s ICU prints it (gco-devkit#797)', () => {
    const cells = [9.995, 10, 10.49, -10].map((v) => [v, { ...LONG, style: 'percent' }] as const);
    expect(print(realm, cells)).toEqual(['mille%', 'mille%', 'mille%', '-mille%']);
    expect(print(realm, cells)).toEqual(cells.map(([value, options]) => new Intl.NumberFormat('it', options).format(value)));
  });

  it('prints the word alone from every formatter that reaches the pattern', () => {
    const locale = "i18n.toLocaleTag('it')";
    const long = JSON.stringify(LONG);
    expect(evaluate(realm, `i18n.formatCurrency({ amount: 100000, currency: 'USD' }, ${locale}, { ...${long}, currencyDisplay: 'name' })`)).toBe('mille dollari statunitensi');
    expect(evaluate(realm, `i18n.getNumberFormat(${locale}, ${long}).format(-1000)`)).toBe('-mille');
    expect(evaluate(realm, `i18n.getNumberFormat(${locale}, ${long}).formatToParts(-1000)`)).toEqual(new Intl.NumberFormat('it', LONG).formatToParts(-1000));
    expect(evaluate(realm, `i18n.formattersFor(${locale}).getNumberFormat(${locale}, ${long}).format(1000)`)).toBe('mille');
  });

  it('prints the word alone in a message, whose compact skeleton compiles to the notation the formatter is built by', () => {
    const messages = { about: 'Circa {n, number, ::compact-long} persone', price: '{n, number, ::compact-long currency/EUR unit-width-full-name}' };
    const english = Object.fromEntries(Object.keys(messages).map((key) => [key, { message: '{n, number}', context: key }]));
    const { catalog, problems } = compileTranslation(messages, { locale: 'it', source: compileSource(english) });
    expect(problems).toEqual([]);
    const t = `i18n.createT(${JSON.stringify(catalog)}, { locale: i18n.toLocaleTag('it'), formatters: i18n.formattersFor(i18n.toLocaleTag('it')), timeZone: 'UTC' })`;
    const printed = evaluate(realm, `[1000, -1000, 2000].map(function (n) { return ${t}('about', { n: n }); }).concat(${t}('price', { n: 1000 })).map(i18n.stripIsolates)`);
    expect(printed).toEqual([
      'Circa mille persone',
      'Circa -mille persone',
      'Circa 2 mila persone',
      'mille euro',
    ]);
  });

  it('prints a range across the word as Node’s ICU prints it', () => {
    const ranges = [[1000, 2000], [500, 1000], [-1000, 1000], [1000, 1000], [1000, 1049], [1000, 5e6]] as const;
    const format = `i18n.getNumberFormat(i18n.toLocaleTag('it'), ${JSON.stringify(LONG)})`;
    const node = new Intl.NumberFormat('it', LONG) as Intl.NumberFormat & { formatRange(start: number, end: number): string };
    expect(node.formatRange(1000, 2000)).toBe('mille - 2 mila');
    expect(ranges.map(([start, end]) => evaluate(realm, `${format}.formatRange(${start}, ${end})`))).toEqual(ranges.map(([start, end]) => node.formatRange(start, end)));
    expect(ranges.map(([start, end]) => evaluate(realm, `${format}.formatRangeToParts(${start}, ${end}).map(function (p) { return p.value; }).join('')`))).toEqual(
      ranges.map(([start, end]) => node.formatRange(start, end)),
    );
  });

  it('keeps the formatter an instance of its class, with the options it resolved', () => {
    const format = `i18n.getNumberFormat(i18n.toLocaleTag('it'), ${JSON.stringify(LONG)})`;
    const Class = path === 'web' ? 'classes.number' : 'Intl.NumberFormat';
    expect(evaluate(realm, `[${format} instanceof ${Class}, ${format} === ${format}, ${format}.resolvedOptions().compactDisplay, ${format}.resolvedOptions().locale]`)).toEqual([true, true, 'long', 'it']);
  });

  it('prints the number, a word joiner and the word from the FormatJS class itself', () => {
    const Class = path === 'web' ? 'classes.number' : 'Intl.NumberFormat';
    expect(evaluate(realm, `new ${Class}('it', ${JSON.stringify(LONG)}).format(1000)`)).toBe('1 ⁠mille');
  });
});
