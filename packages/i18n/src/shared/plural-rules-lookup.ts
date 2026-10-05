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
 * rule function, registered before or after it, for the fraction operand FormatJS composes wrongly (`repairOperand`).
 */
import { I18nError } from './errors.js';

type Locales = string | Intl.Locale | readonly (string | Intl.Locale)[] | undefined;
type RuleFn = (operand: string, ...rest: unknown[]) => string;
type PluralRulesClass = typeof Intl.PluralRules & {
  __addLocaleData?: unknown;
  localeData?: Record<string, { fn?: unknown }>;
};

const installed = new WeakSet<object>();
const repaired = new WeakSet<object>();

/** `I.0.F` (F from `String` of the fraction, so `de-k` below 1e-6), the shape of FormatJS's composed operand. */
const COMPOSED = /^(\d+)\.(?:0\.(\d+)|(\d)(?:\.(\d+))?e-(\d+))$/;

/**
 * The operand FormatJS meant: `1.5` for `1.0.5`, `0.0000001` for `0.1e-7`; any other value as given.
 *
 * Compensates for @formatjs/intl-pluralrules 6.3.15 (index.js). `GetOperands` keeps the point in the fraction,
 * `fv = s.slice(dp, s.length);` then `FractionDigits: f.toNumber()`, and `PluralRuleSelect` composes
 * `` `${IntegerDigits}.${FractionDigits}` ``, so 1.5 reaches the rule as `1.0.5`: integer 1, fraction digits `0`.
 * Delete this, and its call in `installPluralRulesLookup`, once FormatJS composes `1.5`. A fraction's trailing zeros
 * (`1.50` under `minimumFractionDigits: 2`) are lost in `toNumber()` before the rule runs, and stay lost.
 */
export function repairOperand(operand: unknown): unknown {
  const match = typeof operand === 'string' ? COMPOSED.exec(operand) : null;
  if (match === null) return operand;
  const [, integer, digits, lead, rest = '', exponent] = match;
  return `${integer}.${digits ?? `${'0'.repeat(Number(exponent) - 1)}${lead}${rest}`}`;
}

/** Wraps each registered locale's rule function, once, to take the repaired operand. */
function repairRules(localeData: PluralRulesClass['localeData']): void {
  for (const data of Object.values(localeData ?? {})) {
    const fn = data.fn;
    if (typeof fn !== 'function' || repaired.has(fn)) continue;
    const wrapped: RuleFn = (operand, ...rest) => (fn as RuleFn)(repairOperand(operand) as string, ...rest);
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
