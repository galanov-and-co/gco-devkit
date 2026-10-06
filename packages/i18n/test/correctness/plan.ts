/**
 * The correctness suite's plan for one engine, built in Node from the registry: each language's number and date
 * formatted at the locale its set resolves to, its plural probe where it has CLDR rules the engine ships or selects
 * through its plural locale, and the always-other probe for every `plurals: other` language. Where the app loads a set's FormatJS data in that runtime
 * under D13's option B (Node's and a Worker's gaps, a browser page's allowlist misses), the plan carries the data
 * and FormatJS's own output for it, computed here in Node; otherwise the engine's `Intl` is expected. A set neither
 * shipped nor loaded is skipped and listed.
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import { NumberFormat } from '@formatjs/intl-numberformat';

import { readFormatData } from '../../src/build/format-data.js';
import { compileSource, compileTranslation } from '../../src/build/index.js';
import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { PLURAL_LOCALES } from '../../src/registry/format.generated.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import type { Engine, FormatDataSet } from '../../src/registry/sets.js';
import type { RegistryLanguage } from '../../src/registry/types.js';
import { localeChain } from '../../src/shared/format-data.js';
import type { FormatData } from '../../src/shared/format-data.js';
import { HE_LIST } from '../format-data/cases.ts';
import { CI_ENGINES, loadedSets, pluralLocaleIn, resolve } from '../registry/resolve.ts';
import type { Way } from '../registry/resolve.ts';
import { DATE_OPTIONS, DAY, ENGLISH, NUMBER, pluralProbe } from './suite.ts';
import type { CorrectnessPlan, LanguageCase, Loaded } from './suite.ts';

/** The sets an ICU message formats with. `relativeTime` and `list` never reach `t`. */
const MESSAGE_SETS = ['plural', 'number', 'date'] as const;
type MessageSet = (typeof MESSAGE_SETS)[number];

export interface SkippedSet {
  readonly code: string;
  readonly set: MessageSet;
  readonly way: Way;
}

const source = (messages: Readonly<Record<string, string>>) =>
  compileSource(Object.fromEntries(Object.entries(messages).map(([key, message]) => [key, { message, context: '' }])));

function compiled<C extends { problems: readonly unknown[] }>(what: string, result: C): C {
  if (result.problems.length > 0) throw new Error(`${what} does not compile: ${JSON.stringify(result.problems)}`);
  return result;
}

const PROBE_SOURCE = compiled('the English plural probe', source({ plural: pluralProbe(['one', 'other']) }));

/** FormatJS's own output for `set` at `locale` from `payload`: the reference a loaded set is held to, in Node. */
function reference(set: 'number' | 'date', locale: string, payload: readonly unknown[]): string {
  const Class = { number: NumberFormat, date: DateTimeFormat }[set] as unknown as {
    new (locale: string, options?: object): { format(value: unknown): string; resolvedOptions(): { locale: string } };
    __addLocaleData(...data: unknown[]): void;
  };
  Class.__addLocaleData(...payload);
  const format = new Class(locale, set === 'date' ? DATE_OPTIONS : undefined);
  const resolved = format.resolvedOptions().locale;
  // A reference that fell back to another language's data would agree with a runtime that did the same.
  if (!localeChain(locale).includes(resolved)) throw new Error(`FormatJS's reference for ${locale}.${set} resolved ${resolved}`);
  return format.format(set === 'number' ? NUMBER : DAY);
}

function languageCase(language: RegistryLanguage, engine: Engine, skipped: SkippedSet[]): LanguageCase {
  const { code } = language;
  const loaded = (CI_ENGINES as readonly Engine[]).includes(engine) ? loadedSets(code, engine) : [];
  const formatData: { -readonly [S in FormatDataSet]?: readonly unknown[] } = {};
  /** The locale `set` loads at, its data added to the plan; `undefined` where the app loads none here. */
  const load = (set: FormatDataSet): string | undefined => {
    if (!loaded.includes(set)) return undefined;
    formatData[set] = readFormatData(code, [set])[set] ?? [];
    return resolveFormatLocale(code, set);
  };
  const loadedCase = (set: 'number' | 'date'): Loaded | undefined => {
    const locale = load(set);
    return locale === undefined ? undefined : { locale, expected: reference(set, locale, formatData[set] ?? []) };
  };
  const ships = (set: MessageSet): boolean => {
    const way = resolve(code, set, engine);
    if (way === 'ships' || way === 'proxy ships') return true;
    skipped.push({ code, set, way });
    return false;
  };
  const pluralLocale = resolve(code, 'plural', engine) === 'own gap' ? pluralLocaleIn(code, engine) : undefined;
  const entry: { -readonly [K in keyof LanguageCase]: LanguageCase[K] } = { code };
  const number = loadedCase('number') ?? (ships('number') ? resolveFormatLocale(code, 'number') : undefined);
  if (number !== undefined) entry.number = number;
  const date = loadedCase('date') ?? (ships('date') ? resolveFormatLocale(code, 'date') : undefined);
  if (date !== undefined) entry.date = date;
  // (iii)'s he list, pinned per path: FormatJS's raw pattern where the app loads the list set, ICU's hyphen natively.
  if (code === 'he') {
    const formatJs = load('list') !== undefined;
    entry.list = { locale: 'he', expected: formatJs ? HE_LIST.formatJs.latin2 : HE_LIST.native.latin2 };
  }
  if (Object.keys(formatData).length > 0) entry.formatData = formatData as FormatData;
  if (language.plurals === 'other') entry.plural = 'other';
  else if (pluralLocale !== undefined || ships('plural')) {
    // The engine's own selection is the reference: with the language's tag where the engine claims it, with its
    // plural locale where it does not (decisions.md PD-140). The suite asks the engine it runs in which.
    const locale = resolveFormatLocale(code, 'plural');
    const unclaimed = PLURAL_LOCALES[code];
    const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
    const translation = { plural: pluralProbe(categories) };
    const { catalog } = compiled(`${code}'s plural probe`, compileTranslation(translation, { locale: code, source: PROBE_SOURCE }));
    entry.plural = unclaimed === undefined ? { locale, catalog } : { locale, unclaimed, catalog };
  }
  return entry;
}

/** The plan for `engine`, over every registry language or the `only` codes, and the sets it skips. */
export function correctnessPlan(engine: Engine, only?: readonly string[]): { plan: CorrectnessPlan; skipped: SkippedSet[] } {
  const skipped: SkippedSet[] = [];
  const languages = LANGUAGES.filter((l) => only === undefined || only.includes(l.code)).map((l) =>
    languageCase(l, engine, skipped),
  );
  if (only !== undefined && languages.length !== only.length) throw new Error(`not all of ${only.join(' ')} are registry languages`);
  return { plan: { en: compiled('ENGLISH', source(ENGLISH)).catalog, languages }, skipped };
}
