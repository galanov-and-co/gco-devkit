/**
 * How a data set of a registry language resolves in an engine (phase-5-registry.md "Format resolution"). Shared
 * by the registry test, which refuses what does not resolve, and the correctness suite, which formats what does.
 */
import { browserFormatDataSets, readPayload } from '../../src/build/format-data.js';
import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { hasOtherOnlyPlurals, resolveFormatLocale } from '../../src/registry/format-locale.js';
import { PLURAL_LOCALES } from '../../src/registry/format.generated.js';
import { getLanguage } from '../../src/registry/languages.js';
import { BROWSER_ENGINES } from '../../src/registry/sets.js';
import type { DataSet, Engine, FormatDataSet } from '../../src/registry/sets.js';
import { pluralRefusal } from './plural-exceptions.ts';

/** An own gap: CLDR has the set, the engine does not print it. A proxy gap: the format_locale's own gap. */
export type Way = 'ships' | 'proxy ships' | 'own gap' | 'proxy gap';

/** How `set` of `code` resolves in `engine`, or a refusal naming the code and set. */
export function resolve(code: string, set: DataSet, engine: Engine): Way {
  const language = getLanguage(code);
  if (language === undefined) throw new Error(`${code} is not a registry language`);
  if (language.cldr[set]) return language.capabilities[engine][set] ? 'ships' : 'own gap';
  const proxy = language.formatLocale === undefined ? undefined : getLanguage(language.formatLocale);
  if (proxy === undefined) {
    throw new Error(`${code}.${set}: CLDR has no ${set} data for ${code} and it declares no format_locale`);
  }
  if (!proxy.cldr[set]) {
    throw new Error(`${code}.${set}: its format_locale ${proxy.code} has no CLDR ${set} data either`);
  }
  if (resolveFormatLocale(code, set) !== proxy.code) {
    throw new Error(`${code}.${set}: resolveFormatLocale gives ${resolveFormatLocale(code, set)}, not ${proxy.code}`);
  }
  return proxy.capabilities[engine][set] ? 'proxy ships' : 'proxy gap';
}

/**
 * How a set resolves once the app runs under D13's option B: shipped, loaded (the language's or its proxy's), or,
 * for plural rules the engine does not claim, selected with the language's plural locale (decisions.md PD-140).
 */
export type Resolution = 'ships' | 'proxy ships' | 'loads' | 'proxy loads' | 'plural locale';

/** The plural locale `pluralRuleFor` selects `code` with in `engine`, when that engine ships the locale's rules. */
export function pluralLocaleIn(code: string, engine: Engine, locales: Readonly<Record<string, string>> = PLURAL_LOCALES): string | undefined {
  const named = locales[code];
  return named !== undefined && getLanguage(named)?.capabilities[engine].plural === true ? named : undefined;
}

/** The runtimes CI runs; Hermes is re-probed at release and in products (decisions.md PD-05). */
export const CI_ENGINES = ['node', 'workerd', ...BROWSER_ENGINES] as const satisfies readonly Engine[];

/**
 * Whether the app loads `set` of `code` in `engine` under option B: plural rules through `pluralRuleFor` (the
 * registry's always-other rule); every other set when that runtime's loader lists it (Node and workerd by
 * `formatDataSets`, a browser page by the allowlist) and FormatJS has its resolved locale's data.
 */
export function appLoads(code: string, set: DataSet, engine: Engine): boolean {
  if (set === 'plural') return hasOtherOnlyPlurals(code);
  return (loadedSets(code, engine) as readonly DataSet[]).includes(set) && readPayload(set as FormatDataSet, resolveFormatLocale(code, set)).length > 0;
}

/** The sets the app loads FormatJS data for in `engine`: a Worker's or Node's gaps, a browser page's allowlist misses. */
export function loadedSets(code: string, engine: Engine): readonly FormatDataSet[] {
  return engine === 'node' || engine === 'workerd' ? formatDataSets(code, engine) : browserFormatDataSets(code);
}

/**
 * How `set` of `code` resolves in `engine`, or a refusal naming runtime, language and set.
 * A proxy that is itself a gap there is checked transitively: its own data must load in that runtime.
 */
export function resolveIn(code: string, set: DataSet, engine: Engine, loads = appLoads, pluralLocale = pluralLocaleIn): Resolution {
  const way = resolve(code, set, engine);
  if (way === 'ships' || way === 'proxy ships') return way;
  if (way === 'own gap') {
    if (loads(code, set, engine)) return 'loads';
    if (set === 'plural') {
      if (pluralLocale(code, engine) !== undefined) return 'plural locale';
      throw new Error(pluralRefusal(engine, code));
    }
    throw new Error(`${engine}: ${code}.${set}: the engine lacks it and the app loads nothing for it`);
  }
  if (loads(code, set, engine)) return 'proxy loads';
  throw new Error(`${engine}: ${code}.${set}: its format_locale ${resolveFormatLocale(code, set)} lacks ${set} there and nothing loads it`);
}
