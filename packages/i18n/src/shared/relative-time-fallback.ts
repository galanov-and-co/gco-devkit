/**
 * The relative-time `other` fallback (phase-7-cldr-data.md, gap (ii); decisions.md PD-55).
 *
 * FormatJS's `RelativeTimeFormat` throws when the plural category it selects is absent from the language's data
 * (`ceb` selects `one` for 3 against data holding only `other`); ICU falls back to `other`. Wrapping the class's
 * static `__addLocaleData` fills each missing category from `other`, on the future and the past side, for every
 * entry registered after the wrap and every entry already in `localeData`. Plural rules are never touched.
 */
import { I18nError } from './errors.js';

/** The `@formatjs/intl-relativetimeformat` version this wrapper was read against. */
export const RELATIVE_TIME_FORMAT_TESTED = '12.3.15';

const CATEGORIES = ['zero', 'one', 'two', 'few', 'many'] as const;

type Side = Partial<Record<(typeof CATEGORIES)[number] | 'other', string>>;
interface Field {
  future?: Side;
  past?: Side;
}
interface RelativeTimeClass {
  __addLocaleData?: unknown;
  localeData?: unknown;
}

const wrapped = new WeakSet<object>();

function fill(fields: unknown): void {
  for (const field of Object.values(fields as Record<string, Field>)) {
    for (const side of [field.future, field.past]) {
      if (side?.other === undefined) continue;
      for (const category of CATEGORIES) side[category] ??= side.other;
    }
  }
}

/** Installs the fallback on a FormatJS `RelativeTimeFormat` class, once; throws when the class's shape changed. */
export function installRelativeTimeFallback(Class: RelativeTimeClass): void {
  if (wrapped.has(Class)) return;
  const add = Class.__addLocaleData;
  const held = Class.localeData;
  if (typeof add !== 'function' || typeof held !== 'object' || held === null) {
    throw new I18nError(
      `@formatjs/intl-relativetimeformat: the class lacks ${typeof add === 'function' ? 'an object localeData' : 'a function __addLocaleData'}; ` +
        `the relative-time fallback was written against ${RELATIVE_TIME_FORMAT_TESTED}, so check the installed version`,
    );
  }
  for (const fields of Object.values(held)) fill(fields);
  Class.__addLocaleData = (...data: { data: unknown }[]): unknown => {
    for (const entry of data) fill(entry.data);
    return (add as (...d: unknown[]) => unknown).apply(Class, data);
  };
  wrapped.add(Class);
}
