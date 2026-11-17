/**
 * Parity of the compiled number formatter (phase-7-cldr-data.md step 5) with FormatJS, run in Node and in each
 * browser page: every entry's compiled class against FormatJS's `NumberFormat` on the same data, over the
 * correctness suite's number and a fixed value grid. Returns each case that differs, naming its locale.
 */
import { NumberFormat } from '@formatjs/intl-numberformat';

import { NUMBER } from '../format-data/cases.ts';

/** results.md "Step 7.5" grid, as written before measuring; then values past it (sizes, signs, non-finite). */
export const GRID = [NUMBER, 0, -0, 1, 7, 12, 123, 999, 1000, 1234, 9999, 10000, 12345, 99999, 100000, 123456, 1234567,
  12345678, 123456789, 1234567890, -1, -1234, -12345, -1234567, 0.4, 0.5, 1.5, 2.5, -0.5, 999.5, 1234.5, 99999.5,
  2 ** 53 - 1, 2 ** 60, 2 ** 70, 1e21, -0.4, -2.5, 999999.5, 1234.567, NaN, Infinity, -Infinity];

/** One resolved format locale and declared type: its FormatJS payload and its compiled class's source. */
export interface ParityEntry {
  readonly locale: string;
  readonly type: string;
  readonly options: Record<string, unknown>;
  readonly data: unknown[];
  readonly source: string;
}
export interface Mismatch {
  locale: string;
  type: string;
  value: string;
  formatJs: string;
  compiled: string;
}

export function parity(entries: readonly ParityEntry[]): Mismatch[] {
  const out: Mismatch[] = [];
  for (const { locale, type, options, data, source } of entries) {
    (NumberFormat as unknown as { __addLocaleData(...d: unknown[]): void }).__addLocaleData(...data);
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the compiled class under test is source text
    const Compiled = (new Function(`return (${source})`) as () => typeof Intl.NumberFormat)();
    // FormatJS at the tag its data registers under (`kmr`'s is `ku`): WebKit does not canonicalize `kmr`.
    const tag = (data[0] as { locale: string }).locale;
    const [formatJs, compiled] = [new NumberFormat(tag, options), new Compiled(locale, options)];
    for (const value of GRID) {
      const [a, b] = [formatJs.format(value), compiled.format(value)];
      if (a !== b) out.push({ locale, type, value: Object.is(value, -0) ? '-0' : String(value), formatJs: a, compiled: b });
    }
  }
  return out;
}
