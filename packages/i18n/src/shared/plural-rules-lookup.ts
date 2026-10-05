/**
 * Lookup locale matching for FormatJS's `Intl.PluralRules`, installed by the `./react-native` entry.
 *
 * FormatJS resolves a locale by best fit, where CLDR's language-matching distances can pick another language's
 * loaded data: `uz-Cyrl` beside `uz` and `ru` resolves to `ru` (CLDR's one-way uz → ru match), so 21 selects `one`;
 * `sr-Latn` beside `sh` resolves to data FormatJS never registered, and throws. CLDR keys plural rules by language,
 * so lookup's truncation (`uz-Cyrl` → `uz`) reaches the right data, and it is the matcher `assertIntlCapabilities`
 * checks support with. Each tag is looked up minimized first, so `pt-Latn-PT` takes `pt-PT`'s rules when that file is
 * loaded. V8's ICU resolves the same tag to `pt`, so 0 selects `one` in Node and `other` here.
 *
 * The installed subclass defaults `localeMatcher` to `lookup` and keeps an explicit one; its other statics stay the
 * FormatJS class's. create-gco-app and i18n-cli import the file this lookup reaches. It also repairs every locale's
 * rule function, registered before or after it, to read the operand FormatJS meant (`repairRules`).
 */
import { I18nError } from './errors.js';

type Locales = string | Intl.Locale | readonly (string | Intl.Locale)[] | undefined;
type RuleFn = (operand: string, ...rest: unknown[]) => string;
type RangeRules = Intl.PluralRules & { selectRange(start: number, end: number): Intl.LDMLPluralRule };
type PluralRulesClass = typeof Intl.PluralRules & {
  __addLocaleData?: unknown;
  localeData?: Record<string, { fn?: unknown }>;
};

const installed = new WeakSet<object>();
const repaired = new WeakSet<object>();

/** The digit options a PluralRules formats its count by before selecting, which `resolvedOptions` reports. */
const DIGIT_OPTIONS = [
  'minimumIntegerDigits',
  'minimumFractionDigits',
  'maximumFractionDigits',
  'minimumSignificantDigits',
  'maximumSignificantDigits',
  'roundingIncrement',
  'roundingMode',
  'roundingPriority',
  'trailingZeroDisplay',
] as const;
const formatters = new WeakMap<object, Intl.NumberFormat>();
/** The operands of the `select` or `selectRange` running now, in the order FormatJS calls the rule for them. */
let pending: string[] = [];

/**
 * The decimal string a rule must read for `value` under `rules`' digit options, trailing zeros kept: `1.10` for 1.1 at
 * two fraction digits, as ICU reads it. `undefined` for a value FormatJS selects `other` for without the rule (NaN,
 * an infinity), or when the formatter cannot run (no `NumberFormat` data loaded), leaving the rule FormatJS's string.
 * The formatter is FormatJS's `NumberFormat`, which rounds by the same abstract operations.
 */
function operandOf(rules: Intl.PluralRules, value: unknown): string | undefined {
  let parts: Intl.NumberFormatPart[];
  try {
    let format = formatters.get(rules);
    if (format === undefined) {
      const resolved = rules.resolvedOptions() as unknown as Record<string, unknown>;
      const digits = Object.fromEntries(DIGIT_OPTIONS.filter((key) => resolved[key] !== undefined).map((key) => [key, resolved[key]]));
      format = new Intl.NumberFormat('en', { ...digits, useGrouping: false, numberingSystem: 'latn' });
      formatters.set(rules, format);
    }
    parts = format.formatToParts(value as number);
  } catch {
    return undefined;
  }
  if (parts.some(({ type }) => type === 'nan' || type === 'infinity')) return undefined;
  const integer = parts.filter(({ type }) => type === 'integer').map(({ value: digits }) => digits).join('');
  const fraction = parts.find(({ type }) => type === 'fraction')?.value;
  return fraction === undefined ? integer : `${integer}.${fraction}`;
}

/** Runs `select`, FormatJS's, with each value's operand pending for the rule function, in call order. */
function withOperands<T>(rules: Intl.PluralRules, values: readonly unknown[], select: () => T): T {
  const outer = pending;
  pending = values.map((value) => operandOf(rules, value)).filter((operand) => operand !== undefined);
  try {
    return select();
  } finally {
    pending = outer;
  }
}

/**
 * Wraps each registered locale's rule function, once, to read the pending operand in place of FormatJS's.
 *
 * Compensates for @formatjs/intl-pluralrules 6.3.15 (index.js). `GetOperands` keeps the point in the fraction,
 * `fv = s.slice(dp, s.length);`, and drops its trailing zeros, `FractionDigits: f.toNumber()`; `PluralRuleSelect` then
 * composes `` `${IntegerDigits}.${FractionDigits}` ``. So 1.5 reached the rule as `1.0.5` (integer 1, fraction `0`),
 * and 1.10 at two fraction digits, had the point been dropped, as `1.1`. Delete this, `withOperands` and the
 * subclass's `select` and `selectRange` once FormatJS hands the rule its formatted string. A call outside them (an
 * instance built before the install) reads FormatJS's string, as before.
 */
function repairRules(localeData: PluralRulesClass['localeData']): void {
  for (const data of Object.values(localeData ?? {})) {
    const fn = data.fn;
    if (typeof fn !== 'function' || repaired.has(fn)) continue;
    const wrapped: RuleFn = (operand, ...rest) => (fn as RuleFn)(pending.shift() ?? operand, ...rest);
    repaired.add(wrapped);
    data.fn = wrapped;
  }
}

const withMinimized = (tag: unknown): unknown[] => {
  try {
    return [new Intl.Locale(tag as string).minimize().toString(), tag];
  } catch {
    return [tag];
  }
};

/**
 * Each tag minimized, then as given (`pt-Latn-PT` → `pt-PT`, `pt-Latn-PT`); a tag `Intl.Locale` refuses stays as given.
 * Only a string, an `Intl.Locale` or an array is rewritten; `flatMap` skips an array's holes, as FormatJS does. Any
 * other value (an array-like, a number, `null`) goes through untouched, for FormatJS to accept or refuse as it would.
 */
export function minimizedFirst(locales: unknown): unknown {
  if (typeof locales === 'string' || locales instanceof Intl.Locale) return withMinimized(locales);
  return Array.isArray(locales) ? locales.flatMap(withMinimized) : locales;
}

/** `options` with `localeMatcher: 'lookup'` when it sets none; anything else, `null` included, goes through as given. */
export function withLookup(options: unknown): unknown {
  if (options === undefined) return { localeMatcher: 'lookup' };
  if (options === null || (options as { localeMatcher?: unknown }).localeMatcher !== undefined) return options;
  return Object.create(Object(options) as object, { localeMatcher: { value: 'lookup', enumerable: true } }) as unknown;
}

/** Replaces `intl.PluralRules`, a FormatJS class, with its lookup subclass, once; throws when the class is not FormatJS's. */
export function installPluralRulesLookup(intl: { PluralRules: PluralRulesClass }): void {
  const Base = intl.PluralRules;
  if (installed.has(Base)) return;
  if (typeof Base.__addLocaleData !== 'function') {
    throw new I18nError('Intl.PluralRules lacks a function __addLocaleData; install @formatjs/intl-pluralrules/polyfill-force.js first');
  }
  const addLocaleData = Base.__addLocaleData as (...data: unknown[]) => void;
  const PluralRules = class PluralRules extends Base {
    constructor(locales?: Locales, options?: Intl.PluralRulesOptions) {
      const lookup = withLookup(options) as Intl.PluralRulesOptions | undefined;
      super((lookup?.localeMatcher === 'lookup' ? minimizedFirst(locales) : locales) as Locales, lookup);
    }

    select(value: number): Intl.LDMLPluralRule {
      return withOperands(this, [value], () => super.select(value));
    }

    selectRange(start: number, end: number): Intl.LDMLPluralRule {
      return withOperands(this, [start, end], () => (Base.prototype as RangeRules).selectRange.call(this, start, end));
    }

    /** FormatJS's registration, then the operand repair over every locale's rules, the new data's included. */
    static __addLocaleData(...data: unknown[]): void {
      addLocaleData.apply(Base, data);
      repairRules(Base.localeData);
    }
  };
  Object.defineProperty(PluralRules, 'length', { value: 0 });
  repairRules(Base.localeData);
  installed.add(PluralRules);
  // The lib's constructor type also declares a call signature, which no class has.
  intl.PluralRules = PluralRules as unknown as PluralRulesClass;
}
