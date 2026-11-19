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
type RuleFn = (
  operand: string,
  isOrdinal?: unknown,
  exponent?: unknown,
  ...rest: unknown[]
) => string;
type RangeRules = Intl.PluralRules & {
  selectRange(start: number, end: number): Intl.LDMLPluralRule;
};
type PluralRulesClass = typeof Intl.PluralRules & {
  __addLocaleData?: unknown;
  __defaultLocale?: string;
  localeData?: Record<string, { fn?: unknown }>;
};

/**
 * CLDR root's plural rules, every count `other`, as FormatJS's default locale: the rules of a tag the lookup finds no
 * data for. FormatJS has no file for a language without CLDR plural rules (`ba`), and by itself takes the first data
 * registered as its default: with none registered such a tag resolves to no data, and FormatJS's `RelativeTimeFormat`
 * and `NumberFormat`, which select a plural form through `Intl.PluralRules`, throw; with another language's
 * registered first, they select by that language's rules.
 */
const ROOT_PLURALS = {
  locale: 'und',
  data: { categories: { cardinal: ['other'], ordinal: ['other'] }, fn: (): string => 'other' },
};

const installed = new WeakSet<object>();
const repaired = new WeakSet<object>();

/**
 * The options a PluralRules rounds its count by before selecting, which `resolvedOptions` reports. Two it reports are
 * left out, as they change no operand: `minimumIntegerDigits` only pads the integer with zeros, which CLDR's operands
 * ignore, and ICU selects the same under either `compactDisplay` for every registry language.
 */
const DIGIT_OPTIONS = [
  'minimumFractionDigits',
  'maximumFractionDigits',
  'minimumSignificantDigits',
  'maximumSignificantDigits',
  'roundingIncrement',
  'roundingMode',
  'roundingPriority',
  'trailingZeroDisplay',
] as const;

/** Each instance's notation, read from its options at construction. */
const notations = new WeakMap<object, string>();
const formats = new WeakMap<object, Intl.NumberFormat>();
/** A count pending for the rule function: its instance and value. */
interface Pending {
  rules: Intl.PluralRules;
  value: unknown;
}
/** The counts of the `select` or `selectRange` running now, in the order FormatJS calls the rule for them. */
let pending: Pending[] = [];

/**
 * The instance's formatter: FormatJS's `NumberFormat` with its digit options and notation, which rounds by the same
 * abstract operations, in its resolved locale, so a compact exponent is that language's. The assertion requires number
 * data for `resolveFormatLocale` of the active language's tag, which is that resolved locale for every registry tag.
 * `undefined` while it is not loaded (FormatJS would format in another language's)
 * or the formatter cannot be built: the rule then reads FormatJS's string, as before the repair. That is a state of
 * the imports still running, so it is not cached, and the next count tries again.
 */
function formatOf(rules: Intl.PluralRules): Intl.NumberFormat | undefined {
  let format = formats.get(rules);
  if (format !== undefined) return format;
  const resolved = rules.resolvedOptions() as unknown as Record<string, unknown>;
  try {
    const [locale] = Intl.NumberFormat.supportedLocalesOf([resolved['locale'] as string], {
      localeMatcher: 'lookup',
    });
    if (locale === undefined) return undefined;
    const digits = Object.fromEntries(
      DIGIT_OPTIONS.filter((key) => resolved[key] !== undefined).map((key) => [key, resolved[key]]),
    );
    const notation = notations.get(rules) ?? 'standard';
    format = new Intl.NumberFormat(locale, {
      ...digits,
      notation,
      useGrouping: false,
      numberingSystem: 'latn',
    } as Intl.NumberFormatOptions);
  } catch {
    return undefined;
  }
  formats.set(rules, format);
  return format;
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
  const notation = notations.get(rules) ?? 'standard';
  const parts = partsOf(rules, value);
  if (parts === undefined) return undefined;
  const join = (type: string): string =>
    parts
      .filter((part) => part.type === type)
      .map((part) => part.value)
      .join('');
  const fraction = join('fraction');
  const mantissa = fraction === '' ? join('integer') : `${join('integer')}.${fraction}`;
  if (notation === 'standard') return [mantissa, 0];
  const power =
    notation === 'compact'
      ? Number(mantissa) === 0
        ? 0
        : Math.round(Math.log10(Math.abs(Number(value)) / Number(mantissa)))
      : // The sign's glyph is the locale's (fa writes U+2212 with bidi marks), so only its presence is read.
        (join('exponentMinusSign') === '' ? 1 : -1) * Number(join('exponentInteger'));
  return [shift(mantissa, power), power];
}

/** `value` formatted to parts by the instance's formatter; `undefined` when it cannot be. */
function partsOf(rules: Intl.PluralRules, value: unknown): Intl.NumberFormatPart[] | undefined {
  try {
    return formatOf(rules)?.formatToParts(value as number);
  } catch {
    return undefined;
  }
}

/**
 * Whether FormatJS calls the rule for `value`: for a finite count only, which for a string (`'1.5'`) or other value
 * its own conversion decides, so the formatter, which converts alike, is asked; `undefined` when it cannot be.
 */
function finite(rules: Intl.PluralRules, value: unknown): boolean | undefined {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'bigint') return true;
  return partsOf(rules, value)?.every(({ type }) => type !== 'nan' && type !== 'infinity');
}

/**
 * Runs `select`, FormatJS's, with each value FormatJS calls the rule for pending, in call order. A value whose
 * finiteness cannot be told leaves the whole call FormatJS's strings.
 */
function withOperands<T>(rules: Intl.PluralRules, values: readonly unknown[], select: () => T): T {
  const outer = pending;
  const called = values.map((value) => finite(rules, value));
  pending = called.includes(undefined)
    ? []
    : values.filter((_, index) => called[index]).map((value) => ({ rules, value }));
  try {
    return select();
  } finally {
    pending = outer;
  }
}

/**
 * Wraps each registered locale's rule function, once, to read the pending count's operand in place of FormatJS's.
 *
 * Compensates for @formatjs/intl-pluralrules (index.js). At 6.3.15 `GetOperands` keeps the point in the fraction,
 * `fv = s.slice(dp, s.length);`, and drops its trailing zeros, `FractionDigits: f.toNumber()`; `PluralRuleSelect` then
 * composes `` `${IntegerDigits}.${FractionDigits}` ``. So 1.5 reached the rule as `1.0.5` (integer 1, fraction `0`),
 * and 1.10 at two fraction digits, had the point been dropped, as `1.1`. 6.4.0 hands the rule the rounded string
 * itself. At both, `ResolvePluralInternal` rounds the count in standard notation whatever the instance's
 * (`FormatNumericToString(internalSlots, n)`), with exponent 0 but in compact notation for a locale whose plural data
 * carries compact exponents; ICU rounds the mantissa and keeps the exponent. Exactly when the notation is standard and
 * FormatJS's string has no point, it is ICU's already: FormatJS rounded it by the same options. It then goes to the
 * rule unformatted.
 * Delete this, `formatOf`, `operandOf`, `withOperands` and the subclass's `select` and `selectRange` once FormatJS hands
 * the rule its mantissa and exponent in every notation, and the peer range starts there. A call outside them (an
 * instance built before the install) reads FormatJS's string, as before.
 */
function repairRules(localeData: PluralRulesClass['localeData']): void {
  for (const data of Object.values(localeData ?? {})) {
    const fn = data.fn;
    if (typeof fn !== 'function' || repaired.has(fn)) continue;
    const wrapped: RuleFn = (operand, isOrdinal, exponent = 0, ...rest) => {
      const count = pending.shift();
      if (
        count === undefined ||
        (!operand.includes('.') && notations.get(count.rules) === 'standard')
      ) {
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
  if (options === null || (options as { localeMatcher?: unknown }).localeMatcher !== undefined)
    return options;
  return Object.create(Object(options) as object, {
    localeMatcher: { value: 'lookup', enumerable: true },
  }) as unknown;
}

/** Replaces `intl.PluralRules`, a FormatJS class, with its lookup subclass, once; throws when the class is not FormatJS's. */
export function installPluralRulesLookup(intl: { PluralRules: PluralRulesClass }): void {
  const Base = intl.PluralRules;
  if (installed.has(Base)) return;
  if (typeof Base.__addLocaleData !== 'function') {
    throw new I18nError(
      'Intl.PluralRules lacks a function __addLocaleData; install @formatjs/intl-pluralrules/polyfill-force.js first',
    );
  }
  const addLocaleData = Base.__addLocaleData as (...data: unknown[]) => void;
  const PluralRules = class PluralRules extends Base {
    constructor(locales?: Locales, options?: Intl.PluralRulesOptions) {
      const lookup = withLookup(options) as Intl.PluralRulesOptions | undefined;
      const given = lookup?.localeMatcher === 'lookup' ? minimizedFirst(locales) : locales;
      super(given as Locales, lookup);
      // FormatJS accepted the options, so they convert to an object and name a valid notation or none; String()
      // keeps FormatJS's own conversion of a non-string notation.
      notations.set(
        this,
        String((Object(lookup) as { notation?: string }).notation ?? 'standard'),
      );
    }

    select(value: number): Intl.LDMLPluralRule {
      return withOperands(this, [value], () => super.select(value));
    }

    selectRange(start: number, end: number): Intl.LDMLPluralRule {
      return withOperands(this, [start, end], () =>
        (Base.prototype as RangeRules).selectRange.call(this, start, end),
      );
    }

    /** FormatJS's registration, then the operand repair over every locale's rules, the new data's included. */
    static __addLocaleData(...data: unknown[]): void {
      addLocaleData.apply(Base, data);
      repairRules(Base.localeData);
    }
  };
  Object.defineProperty(PluralRules, 'length', { value: 0 });
  addLocaleData.call(Base, ROOT_PLURALS);
  Base.__defaultLocale = ROOT_PLURALS.locale;
  repairRules(Base.localeData);
  installed.add(PluralRules);
  // The lib's constructor type also declares a call signature, which no class has.
  intl.PluralRules = PluralRules as unknown as PluralRulesClass;
}
