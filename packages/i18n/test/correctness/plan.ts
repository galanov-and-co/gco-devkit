/**
 * The correctness suite's plan for one engine, built in Node from the registry: each language's number and date
 * formatted at the locale its set resolves to where the engine ships that data (itself or its `format_locale`),
 * its plural probe where it has CLDR rules the engine ships, and the always-other probe for every `plurals: other`
 * language. A set the engine has a gap for is skipped and listed: Phase 7 (D13) loads that data and adds it.
 */
import { compileSource, compileTranslation } from '../../src/build/index.js';
import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import type { Engine } from '../../src/registry/sets.js';
import type { RegistryLanguage } from '../../src/registry/types.js';
import { resolve } from '../registry/resolve.ts';
import type { Way } from '../registry/resolve.ts';
import { ENGLISH, pluralProbe } from './suite.ts';
import type { CorrectnessPlan, LanguageCase } from './suite.ts';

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

function languageCase(language: RegistryLanguage, engine: Engine, skipped: SkippedSet[]): LanguageCase {
  const { code } = language;
  const ships = (set: MessageSet): boolean => {
    const way = resolve(code, set, engine);
    if (way === 'ships' || way === 'proxy ships') return true;
    skipped.push({ code, set, way });
    return false;
  };
  const entry: { -readonly [K in keyof LanguageCase]: LanguageCase[K] } = { code };
  if (ships('number')) entry.number = resolveFormatLocale(code, 'number');
  if (ships('date')) entry.date = resolveFormatLocale(code, 'date');
  if (language.plurals === 'other') entry.plural = 'other';
  else if (ships('plural')) {
    const locale = resolveFormatLocale(code, 'plural');
    const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
    const translation = { plural: pluralProbe(categories) };
    const { catalog } = compiled(`${code}'s plural probe`, compileTranslation(translation, { locale: code, source: PROBE_SOURCE }));
    entry.plural = { locale, catalog };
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

/** The skipped sets as results.md lists them: `set: code code …` per set. */
export function describeSkipped(skipped: readonly SkippedSet[]): string {
  return MESSAGE_SETS.map((set) => {
    const rows = skipped.filter((s) => s.set === set);
    return `${set} (${rows.length}): ${rows.map((s) => `${s.code}${s.way === 'proxy gap' ? '→proxy' : ''}`).join(' ')}`;
  }).join('\n');
}
