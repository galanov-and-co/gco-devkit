/**
 * The compiled number formatter: for each declared pattern type, code generated from a language's CLDR number data
 * (FormatJS's `locale-data`) that prints what FormatJS prints, with no polyfill. A page module registers it
 * through `registerFormatData`, as `writeFormatData`'s module registers FormatJS. It covers the declared types
 * only; a formatter built with any other options throws when it formats.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { resolveFormatLocale } from '../registry/format-locale.js';
import { I18nError } from '../shared/errors.js';
import { readFormatData } from './format-data.js';

/** One pattern type an island formats at runtime: its formatter set and the options it passes. */
export interface PatternType {
  readonly name: string;
  readonly set: string;
  readonly options: Readonly<Record<string, unknown>>;
}

/**
 * The pattern types the generator compiles: the live-count fixture's declared list. A type outside it formats
 * through FormatJS. Adding one means measuring again, on the widened list, that the generator still saves 20 KB
 * gzip on that page and prints what FormatJS prints.
 */
export const COMPILED_PATTERN_TYPES: readonly PatternType[] = [
  { name: 'integer count with grouping', set: 'number', options: { maximumFractionDigits: 0 } },
];
const COMPILABLE = COMPILED_PATTERN_TYPES.map(({ options }) => JSON.stringify(options));

interface NumberData {
  locale: string;
  data: {
    numbers: {
      nu: string[];
      aliases?: Record<string, string>;
      symbols: Record<string, Record<string, string>>;
      decimal: Record<string, { standard: string }>;
      minimumGroupingDigits?: number;
    };
  };
}

/** The data one formatter reads: CLDR's, reduced to what the declared type prints. */
export interface CompiledSpec {
  locale: string;
  digits: string[] | null;
  group: string;
  primary: number;
  secondary: number;
  min: number;
  pos: [string, string];
  neg: [string, string];
  nan: string;
  inf: string;
}

/** Reduces a FormatJS `NumberFormat` payload to a `CompiledSpec`, the default numbering system's. */
export function compiledSpec(payload: NumberData): CompiledSpec {
  const n = payload.data.numbers;
  const system = n.nu[0] ?? 'latn';
  const data = n.aliases?.[system] ?? system;
  const symbols = n.symbols[data];
  const standard = n.decimal[data]?.standard;
  if (symbols === undefined || standard === undefined) throw new I18nError(`${payload.locale}: no ${system} number data`);
  const [positive = '', negative = `-${positive}`] = standard.split(';');
  const digits = /[#0](?:[.,][#0]+)*/.exec(positive)?.[0] ?? '#,##0';
  const groups = digits.split('.')[0]!.split(',');
  const primary = groups.length > 1 ? groups.at(-1)!.length : 3;
  const affixes = (pattern: string): [string, string] => {
    const [before = '', after = ''] = pattern
      .replace(/[#0](?:[.,][#0]+)*/, '\0')
      .replace(/'(.)'/g, '$1')
      .replace(/-/g, symbols['minusSign'] ?? '-')
      .split('\0');
    return [before, after];
  };
  const native = new Intl.NumberFormat(`en-u-nu-${system}`, { useGrouping: false });
  return {
    locale: payload.locale,
    digits: system === 'latn' ? null : [...'0123456789'].map((d) => native.format(Number(d))),
    group: symbols['group'] ?? ',',
    primary,
    secondary: groups.length > 2 ? groups.at(-2)!.length : primary,
    min: n.minimumGroupingDigits ?? 1,
    pos: affixes(positive),
    neg: affixes(negative),
    nan: symbols['nan'] ?? 'NaN',
    inf: symbols['infinity'] ?? '∞',
  };
}

/** The formatter class for `spec`, as source: `new (…)(locale, options)`, like the `Intl` class it replaces. */
export function compiledClassSource(spec: CompiledSpec): string {
  return `class {
  static spec = ${JSON.stringify(spec)};
  static __addLocaleData() {}
  constructor(locale, options) { this.options = JSON.stringify(options ?? {}); }
  resolvedOptions() { return { locale: this.constructor.spec.locale }; }
  format(value) {
    // Past 2^53 FormatJS prints the shortest round-trip digits, zero-padded, not the double's exact value.
    const shortest = (v) => { const [m, e] = v.toExponential().split('e'); return m.replace('.', '').padEnd(Number(e) + 1, '0'); };
    const s = this.constructor.spec;
    if (!${JSON.stringify(COMPILABLE)}.includes(this.options)) throw new RangeError(\`\${s.locale}: no compiled formatter for \${this.options}\`);
    const x = Number(value);
    const [before, after] = x < 0 || Object.is(x, -0) ? s.neg : s.pos;
    const abs = Math.abs(x);
    let int = Number.isNaN(x) ? s.nan : abs === Infinity ? s.inf : abs < 2 ** 53 ? abs.toFixed(0) : shortest(abs);
    if (/^\\d+$/.test(int) && int.length >= s.primary + s.min) {
      const parts = [int.slice(-s.primary)];
      for (let end = int.length - s.primary; end > 0; end -= s.secondary) parts.unshift(int.slice(Math.max(0, end - s.secondary), end));
      int = parts.join('\\0');
    }
    if (s.digits) int = int.replace(/\\d/g, (d) => s.digits[d]);
    return before + int.replaceAll('\\0', s.group) + after;
  }
}`;
}

/** Refuses an empty list, and a type the generator does not compile, naming it. */
export function assertCompilable(types: readonly PatternType[]): void {
  if (types.length === 0) throw new I18nError('no declared pattern types: nothing to compile (a refusal, not a pass)');
  for (const type of types) {
    if (type.set !== 'number' || !COMPILABLE.includes(JSON.stringify(type.options))) {
      throw new I18nError(`pattern type "${type.name}" (${type.set} ${JSON.stringify(type.options)}) is not compiled`);
    }
  }
}

/**
 * Writes `<tag>.js` per tag: a page module registering `tag`'s compiled number formatter for the declared `types`.
 * It registers only in a browser: imported while a build renders the page's islands in Node, it leaves Node's own
 * data in place, so the page can still format other number types at build.
 */
export function writeCompiledNumber(tags: readonly string[], types: readonly PatternType[], outDir: string): string[] {
  assertCompilable(types);
  mkdirSync(outDir, { recursive: true });
  return tags.map((tag) => {
    const [payload] = (readFormatData(tag, ['number']).number ?? []) as NumberData[];
    if (payload === undefined) throw new I18nError(`${tag}: no number data for "${resolveFormatLocale(tag, 'number')}"`);
    const file = path.join(outDir, `${tag}.js`);
    writeFileSync(
      file,
      `// Generated by writeCompiledNumber for ${tag}. Do not edit.\nimport { registerFormatData } from '@galanov-and-co/i18n';\n` +
        `if (typeof document !== 'undefined') {\n` +
        `  registerFormatData(${JSON.stringify(tag)}, { number: [] }, { number: ${compiledClassSource(compiledSpec(payload))} });\n}\n`,
    );
    return file;
  });
}
