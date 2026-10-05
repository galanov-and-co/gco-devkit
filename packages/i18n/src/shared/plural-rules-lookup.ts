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
 * rule function, registered before or after it, to read the operand ICU reads (`repairRules`).
 */
import { I18nError } from './errors.js';

type Locales = string | Intl.Locale | readonly (string | Intl.Locale)[] | undefined;
type RuleFn = (operand: string, isOrdinal?: unknown, exponent?: unknown, ...rest: unknown[]) => string;
type RangeRules = Intl.PluralRules & { selectRange(start: number, end: number): Intl.LDMLPluralRule };
type PluralRulesClass = typeof Intl.PluralRules & {
  __addLocaleData?: unknown;
  localeData?: Record<string, { fn?: unknown }>;
};

const installed = new WeakSet<object>();
const repaired = new WeakSet<object>();

/** The digit options a PluralRules rounds its count by before selecting, which `resolvedOptions` reports. */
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

/** An instance's notation and the formatter its operands are built by; `null` when that formatter cannot be built. */
interface Plan {
  notation: string;
  format: Intl.NumberFormat | null;
}
const plans = new WeakMap<object, Plan>();
/** A count pending for the rule function: its instance and value. */
interface Pending {
  rules: Intl.PluralRules;
  value: number | bigint;
}
/** The counts of the `select` or `selectRange` running now, in the order FormatJS calls the rule for them. */
let pending: Pending[] = [];

/**
 * Built once per instance. The formatter is FormatJS's `NumberFormat` with the instance's resolved digit options and
 * notation, which rounds by the same abstract operations. Its digits are the same in every locale's data, so any loaded
 * locale serves; compact notation takes en's thresholds, by which every registry language selects what ICU does by its
 * own (the fraction sweep's compact cell). The startup assertion requires number data, so a formatter that cannot be
 * built is a state the app never starts in; it is cached as `null`, not retried, and the rule then reads FormatJS's
 * string, as before the repair.
 */
function planOf(rules: Intl.PluralRules): Plan {
  let plan = plans.get(rules);
  if (plan !== undefined) return plan;
  const resolved = rules.resolvedOptions() as unknown as Record<string, unknown>;
  const notation = typeof resolved['notation'] === 'string' ? resolved['notation'] : 'standard';
  const digits = Object.fromEntries(
    [...DIGIT_OPTIONS, 'compactDisplay'].filter((key) => resolved[key] !== undefined).map((key) => [key, resolved[key]]),
  );
  let format: Intl.NumberFormat | null = null;
  try {
    format = new Intl.NumberFormat('en', { ...digits, notation, useGrouping: false, numberingSystem: 'latn' } as Intl.NumberFormatOptions);
  } catch {
    // Left null: see above.
  }
  plan = { notation, format };
  plans.set(rules, plan);
  return plan;
}

/** `decimal` (`1.5`) with its point moved `by` places right (`1500`, `0.0015`), leading integer zeros dropped. */
function shift(decimal: string, by: number): string {
  const [int = '', fraction = ''] = decimal.split('.');
  const digits = int + fraction;
  const point = int.length + by;
  const moved =
    point <= 0
      ? `0.${'0'.repeat(-point)}${digits}`
      : point >= digits.length
        ? digits + '0'.repeat(point - digits.length)
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return moved.replace(/^0+(?=\d)/, '');
}

/**
 * The operand and exponent ICU selects `value` by: the count rounded as the instance's options round it, trailing
 * zeros kept (`1.10` for 1.1 at two fraction digits), and in compact, scientific or engineering notation the mantissa
 * so rounded, written out in full with its exponent beside it, as CLDR's `c` operand has it (`1500000` and 6 for
 * 1.5M; `0.0015` and -3 for 1.5E-3). A compact format shows no exponent; it is the power of ten nearest the count over
 * the mantissa, which rounding moves by under a factor of 2. `undefined` when the formatter cannot run.
 */
function operandOf({ rules, value }: Pending): [string, number] | undefined {
  const { notation, format } = planOf(rules);
  if (format === null) return undefined;
  let parts: Intl.NumberFormatPart[];
  try {
    parts = format.formatToParts(value);
  } catch {
    return undefined;
  }
  const join = (type: string): string => parts.filter((part) => part.type === type).map((part) => part.value).join('');
  const fraction = join('fraction');
  const mantissa = fraction === '' ? join('integer') : `${join('integer')}.${fraction}`;
  if (notation === 'standard') return [mantissa, 0];
  const power =
    notation === 'compact'
      ? Number(mantissa) === 0
        ? 0
        : Math.round(Math.log10(Math.abs(Number(value)) / Number(mantissa)))
      : Number(join('exponentMinusSign') + join('exponentInteger'));
  return [shift(mantissa, power), power];
}

/**
 * Runs `select`, FormatJS's, with each value pending for the rule function, in call order. FormatJS calls no rule for
 * a non-finite number, so none is pending for it; a value other than a number or bigint leaves the whole call
 * FormatJS's strings.
 */
function withOperands<T>(rules: Intl.PluralRules, values: readonly unknown[], select: () => T): T {
  const outer = pending;
  pending = values.every((value) => typeof value === 'number' || typeof value === 'bigint')
    ? (values as (number | bigint)[]).filter((value) => typeof value === 'bigint' || Number.isFinite(value)).map((value) => ({ rules, value }))
    : [];
  try {
    return select();
  } finally {
    pending = outer;
  }
}

/**
 * Wraps each registered locale's rule function, once, to read the pending count's operand in place of FormatJS's.
 *
 * Compensates for @formatjs/intl-pluralrules 6.3.15 (index.js). `GetOperands` keeps the point in the fraction,
 * `fv = s.slice(dp, s.length);`, and drops its trailing zeros, `FractionDigits: f.toNumber()`; `PluralRuleSelect` then
 * composes `` `${IntegerDigits}.${FractionDigits}` ``. So 1.5 reached the rule as `1.0.5` (integer 1, fraction `0`),
 * and 1.10 at two fraction digits, had the point been dropped, as `1.1`. And `ResolvePluralInternal` rounds the count
 * in standard notation whatever the instance's (`FormatNumericToString(internalSlots, n)`), with exponent 0 but in
 * compact notation for a locale whose plural data carries compact exponents; ICU rounds the mantissa and keeps the
 * exponent. Exactly when the notation is standard and FormatJS's string has no point, it is ICU's already: FormatJS
 * rounded it by the same options, and only a fraction is mangled. It then goes to the rule unformatted.
 * Delete this, `planOf`, `operandOf`, `withOperands` and the subclass's `select` and `selectRange` once FormatJS hands
 * the rule its formatted string and exponent. A call outside them (an instance built before the install) reads
 * FormatJS's string, as before.
 */
function repairRules(localeData: PluralRulesClass['localeData']): void {
  for (const data of Object.values(localeData ?? {})) {
    const fn = data.fn;
    if (typeof fn !== 'function' || repaired.has(fn)) continue;
    const wrapped: RuleFn = (operand, isOrdinal, exponent = 0, ...rest) => {
      const count = pending.shift();
      if (count === undefined || (!operand.includes('.') && planOf(count.rules).notation === 'standard')) {
        return (fn as RuleFn)(operand, isOrdinal, exponent, ...rest);
      }
      const [repairedOperand, repairedExponent] = operandOf(count) ?? [operand, exponent];
      return (fn as RuleFn)(repairedOperand, isOrdinal, repairedExponent, ...rest);
    };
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
