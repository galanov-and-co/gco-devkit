/**
 * FormatJS data a runtime lacks, registered for a language (D13, option B; phase-7-cldr-data.md "Design").
 *
 * A set registered here formats through the FormatJS class it was registered with, in every engine, for the locale
 * `resolveFormatLocale` gives it; every other set keeps the engine's own `Intl`. Workers (`catalogFor`), Node
 * (`./build`) and a browser page's generated data module register through this one function; `catalogFor` frees a
 * language it drops from its cache with `dropFormatData`.
 */
import { resolveFormatLocale } from '../registry/format-locale.js';
import type { FormatDataSet } from '../registry/sets.js';
import { installCompactWord } from './compact-word.js';
import { installCurrencyNameFallback } from './currency-name-fallback.js';
import { I18nError } from './errors.js';
import { clearFormatterCaches } from './format/cache.js';
import { installRelativeTimeFallback } from './relative-time-fallback.js';

/** Per set, the arguments FormatJS's `locale-data/<tag>.js` passes to `__addLocaleData`. */
export type FormatData = Partial<Record<FormatDataSet, readonly unknown[]>>;

/** A FormatJS formatter class: constructed like its `Intl` namesake, with a static `__addLocaleData`. */
export interface FormatJsClass {
  new (locale: string, options?: never): { resolvedOptions(): { locale: string } };
  __addLocaleData(...data: unknown[]): void;
  /**
   * FormatJS's data by locale, which `__addLocaleData` fills, and the locales it claims: not documented by FormatJS,
   * so `test/format-data/formatjs-internals.integration.test.ts` checks both on every class. Absent on a class
   * FormatJS did not write.
   */
  readonly localeData?: Record<string, unknown>;
  readonly availableLocales?: Set<string>;
}
export type FormatJsClasses = Partial<Record<FormatDataSet, FormatJsClass>>;

/** How a set of one language formats through FormatJS. */
interface Registered {
  readonly set: FormatDataSet;
  readonly Class: FormatJsClass;
  /** The locales its data was added to FormatJS under: the payload's own, and the resolved locale. */
  readonly locales: readonly string[];
  /** The languages whose data routes the set here (`ne` and `new` share `ne`'s); dropped with the last of them. */
  readonly tags: Set<string>;
  /** Whether its date data is kept to `KEPT_DATE_OPTIONS`, so other date options print `keptFallback`'s. */
  readonly keptDates: boolean;
}

/** By `<set> <resolved locale>`: the sets that format through FormatJS. Public language data only. */
const registered = new Map<string, Registered>();

/** The FormatJS class registered for `set` at `locale` (a resolved format locale), or `undefined`: the engine's own. */
export function formatJsFor(set: FormatDataSet, locale: string): FormatJsClass | undefined {
  return registered.get(`${set} ${locale}`)?.Class;
}

/** Whether the date set registered at `locale` (a resolved format locale) holds only `KEPT_DATE_OPTIONS`' patterns. */
export const keepsDates = (locale: string): boolean => registered.get(`date ${locale}`)?.keptDates === true;

/** The languages whose last `catalogFor` call asked for date options outside `KEPT_DATE_OPTIONS` to throw. */
const refusing = new Set<string>();

/** Whether date options outside `KEPT_DATE_OPTIONS` throw for `tag`, as its last `catalogFor` call asked. */
export const refusesUnkeptDates = (tag: string): boolean => refusing.has(tag);

/** Sets whether date options outside `KEPT_DATE_OPTIONS` throw for `tag`: `catalogFor` on every call, a hit or a load. */
export function refuseUnkeptDates(tag: string, refuse: boolean): void {
  if (refuse) refusing.add(tag);
  else refusing.delete(tag);
}

/**
 * `locale`, its truncations, then its canonical alias and the alias's (`kmr` → `ku`): what a formatter may resolve
 * to, and the order `./build` and `gco-i18n sync`'s mobile app data look for a FormatJS data file in. Exported from
 * `./build`.
 */
export function localeChain(locale: string): string[] {
  const out: string[] = [];
  for (const tag of new Set([locale, ...Intl.getCanonicalLocales(locale)])) {
    for (let cut = tag; cut !== ''; cut = cut.slice(0, Math.max(cut.lastIndexOf('-'), 0))) out.push(cut);
  }
  return out;
}

/** `locale` without its `-u-` extension: `en-u-nu-mtei` → `en`. */
export const withoutUnicodeKeys = (locale: string): string => locale.replace(/-u(?:-[0-9a-z]{2,8})+$/iu, '');

/**
 * The key FormatJS holds `locale`'s data under and its constructor looks the locale up by: its canonical form less any
 * `-u-` key (`ku` for `kmr` in V8 and Gecko; WebKit keeps `kmr`). FormatJS 8.2.2's `__addLocaleData` adds data under
 * this form alone, where 8.2.0 added it under the tag it was given too.
 */
export const dataKey = (locale: string): string => {
  const bare = withoutUnicodeKeys(locale);
  return Intl.getCanonicalLocales(bare)[0] ?? bare;
};

/** The part of FormatJS's date data for a locale that `servesWithoutConstructing` reads. */
interface DateData {
  /** The calendars it formats, preferred first: those its `formats` holds, `iso8601` always among them. */
  readonly ca?: readonly string[];
  /** Per calendar, a getter that parses the calendar's whole pattern table when first read: never read here. */
  readonly formats?: object;
}

/**
 * Whether `Class` formats `locale` with data it holds for `locale`, read without constructing a formatter.
 * Only the date set is read: a FormatJS `DateTimeFormat` construction parses the locale's whole pattern table (about
 * 12 ms and 4 MiB per language), and the other sets' constructions are cheap. Registration adds every
 * entry under `locale`, so a non-empty payload always leaves data under its {@link dataKey}, the form FormatJS looks
 * `locale` up by; data without Gregorian patterns (whose `iso8601` the constructor refuses) is left to the
 * constructor. Anything else is constructed.
 */
function servesWithoutConstructing(set: FormatDataSet, Class: FormatJsClass, locale: string): boolean {
  const { localeData } = Class;
  if (set !== 'date' || localeData === undefined) return false;
  const key = dataKey(locale);
  const data = Object.hasOwn(localeData, key) ? (localeData[key] as DateData | undefined) : undefined;
  return (data?.ca?.length ?? 0) > 0 && data?.formats !== undefined && Object.hasOwn(data.formats, 'gregory');
}

/** The locale a formatter `Class` constructs for `locale` resolves to, or `no locale` when construction throws. */
function constructedLocale(Class: FormatJsClass, locale: string): string {
  try {
    return new Class(locale).resolvedOptions().locale;
  } catch {
    return 'no locale';
  }
}

/** Drops the cached formatters of every locale that formats a `routed` set at its locale: the locale and its tags. */
function clearRouted(routed: readonly (readonly [FormatDataSet, string])[]): void {
  if (routed.length === 0) return;
  clearFormatterCaches((cached) =>
    routed.some(([set, locale]) => {
      if (cached === locale) return true;
      try {
        return resolveFormatLocale(cached, set) === locale;
      } catch {
        return true;
      }
    }),
  );
}

export interface RegisterFormatDataOptions {
  /**
   * The date data is kept to `KEPT_DATE_OPTIONS` (`writeFormatData`'s workerd files): other date options print
   * `keptFallback`'s kept set, or throw where `refuseUnkeptDates` asked. Default `false`: the whole data.
   */
  readonly keptDates?: boolean;
}

/**
 * Registers `data` for `tag` with `classes` and routes each set's formatters for the set's resolved locale through
 * it. Then each set's formatter must resolve on its locale's chain; otherwise FormatJS fell back to another
 * language's data, and this throws naming the language and set.
 *
 * Only the cached formatters this can change are dropped: those keyed by a locale that formats a registered set at
 * the locale it was registered for (the tag, its resolved format locale, and every tag resolving there), whose
 * formatters now route through FormatJS instead of the engine. Every other cached formatter is kept.
 */
export function registerFormatData(tag: string, data: FormatData, classes: FormatJsClasses, options: RegisterFormatDataOptions = {}): void {
  const routed: [FormatDataSet, string][] = [];
  for (const [set, payload] of Object.entries(data) as [FormatDataSet, readonly unknown[]][]) {
    const Class = classes[set];
    if (Class === undefined) throw new I18nError(`${tag}: format data for ${set} came without its FormatJS class`);
    if (set === 'relativeTime') installRelativeTimeFallback(Class);
    // FormatJS's class holds `localeData`; the compiled number formatter holds no currency names and prints none.
    if (set === 'number' && 'localeData' in Class) {
      installCurrencyNameFallback(Class);
      installCompactWord(Class);
    }
    const locale = resolveFormatLocale(tag, set);
    // An alias target's data (`kmr`'s is `ku`'s) is registered under the code too: FormatJS looks a locale up by
    // the engine's `Intl.getCanonicalLocales`, and WebKit keeps `kmr` where V8 and Gecko give `ku`. A `-u-` key
    // (`en-u-nu-mtei`) is no part of the key data registers under: FormatJS reads it from the tag, and a `-u-`
    // locale among its available locales breaks its matcher for every later formatter of the class.
    const dataLocale = withoutUnicodeKeys(locale);
    const entries = payload as { locale?: string }[];
    const aliased = entries.filter((entry) => entry.locale !== undefined && entry.locale !== dataLocale);
    Class.__addLocaleData(...payload, ...aliased.map((entry) => ({ ...entry, locale: dataLocale })));
    const resolved = servesWithoutConstructing(set, Class, locale) ? locale : constructedLocale(Class, locale);
    if (!localeChain(locale).includes(resolved)) {
      throw new I18nError(
        `${tag}: its ${set} data did not register for "${locale}"; FormatJS resolved "${resolved}" instead`,
      );
    }
    const key = `${set} ${locale}`;
    const tags = registered.get(key)?.tags ?? new Set<string>();
    const locales = [...new Set([...entries.flatMap((entry) => entry.locale ?? []), dataLocale])];
    registered.set(key, { set, Class, locales, tags: tags.add(tag), keptDates: options.keptDates === true });
    routed.push([set, locale]);
  }
  clearRouted(routed);
}

/**
 * What `__addLocaleData` holds for a date locale beside `localeData`: FormatJS 7.8.1 keeps each locale's raw and
 * parsed data in two module-private maps (`rawLocaleData`, `processedLocales`) that no call deletes from. Adding this
 * smallest valid entry under the locale replaces both, and every `localeData` reference to the parsed data.
 */
const RELEASED_DATE = {
  ca: [],
  formats: {},
  ...Object.fromEntries(['dateFormat', 'timeFormat', 'dateTimeFormat'].map((style) => [style, { full: 'y', long: 'y', medium: 'y', short: 'y' }])),
  intervalFormats: { intervalFormatFallback: '{0} – {1}' },
};

/**
 * Frees what `Class` holds for `locale`, under `locale` or, where it holds nothing there, its {@link dataKey} (8.2.2
 * holds `kmr`'s data under `ku` alone): every `localeData` key holding that data (the locale, the regions FormatJS
 * defaults it to, the truncations it filled) leaves `localeData` and `availableLocales`, so FormatJS no longer
 * formats in it. A date locale first has its data replaced by {@link RELEASED_DATE}. Data already freed under either
 * is left as it is: adding the released entry again would claim the locale once more.
 */
function release(set: FormatDataSet, Class: FormatJsClass, locale: string): void {
  const { localeData = {}, availableLocales } = Class;
  const key = Object.hasOwn(localeData, locale) ? locale : dataKey(locale);
  if (!Object.hasOwn(localeData, key)) return;
  if (set === 'date') Class.__addLocaleData({ locale: key, data: RELEASED_DATE });
  const held = localeData[key];
  if (held === undefined) return;
  for (const key of Object.keys(localeData)) {
    if (localeData[key] !== held) continue;
    delete localeData[key];
    availableLocales?.delete(key);
  }
}

/**
 * Undoes `registerFormatData(tag, …)`: each set `tag` routed through FormatJS goes back to the engine's own once no
 * other registered language routes it (`new` keeps `ne`'s), its data is freed from FormatJS where no other set routed
 * at the same class still holds the locale, and the cached formatters it changes are dropped.
 */
export function dropFormatData(tag: string): void {
  const routed: [FormatDataSet, string][] = [];
  const freed: Registered[] = [];
  for (const [key, entry] of registered) {
    if (!entry.tags.delete(tag) || entry.tags.size > 0) continue;
    registered.delete(key);
    freed.push(entry);
    routed.push([entry.set, key.slice(entry.set.length + 1)]);
  }
  const held = [...registered.values()];
  for (const { set, Class, locales } of freed) {
    for (const locale of locales) {
      if (!held.some((entry) => entry.Class === Class && entry.locales.includes(locale))) release(set, Class, locale);
    }
  }
  clearRouted(routed);
}
