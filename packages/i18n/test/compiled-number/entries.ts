/**
 * The parity entries: the declared pattern types (the live-count fixture's committed list, compiled by the generator) over the resolved number
 * locale of every language off the browser allowlist, each once. `mutate` edits one locale's CLDR input before it
 * is compiled, never the data FormatJS formats with: the negative control.
 */
import { COMPILED_PATTERN_TYPES, compiledClassSource, compiledSpec } from '../../src/build/compiled-number.js';
import type { PatternType } from '../../src/build/compiled-number.js';
import { readFormatData } from '../../src/build/format-data.js';
import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { BROWSER_ALLOWLIST, LANGUAGES } from '../../src/registry/languages.js';
import type { ParityEntry } from './parity.ts';

export const DECLARED: readonly PatternType[] = COMPILED_PATTERN_TYPES;

/** Each language off the allowlist for `number`, resolved to its format locale, deduplicated. */
export const RESOLVED = [
  ...new Set(
    LANGUAGES.map(({ code }) => resolveFormatLocale(code, 'number')).filter(
      (locale) => !BROWSER_ALLOWLIST[locale]?.includes('number'),
    ),
  ),
];

export function parityEntries(mutate?: (locale: string, payload: never) => unknown): ParityEntry[] {
  return RESOLVED.flatMap((locale) => {
    const data = readFormatData(locale, ['number']).number as never[];
    const input = mutate ? (mutate(locale, structuredClone(data[0]!)) as never) : data[0]!;
    const source = compiledClassSource(compiledSpec(input));
    return DECLARED.map(({ name, options }) => ({ locale, type: name, options: { ...options }, data, source }));
  });
}

/** Swaps `locale`'s grouping separator in its default numbering system's symbols. */
export const swapGroup = (target: string) => (locale: string, payload: never) => {
  const numbers = (payload as { data: { numbers: { nu: string[]; aliases?: Record<string, string>; symbols: Record<string, { group: string }> } } }).data.numbers;
  const system = numbers.aliases?.[numbers.nu[0]!] ?? numbers.nu[0]!;
  if (locale === target) numbers.symbols[system]!.group = numbers.symbols[system]!.group === '.' ? ',' : '.';
  return payload;
};
