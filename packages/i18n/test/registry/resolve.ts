/**
 * How a data set of a registry language resolves in an engine (phase-5-registry.md "Format resolution"). Shared
 * by the registry test, which refuses what does not resolve, and the correctness suite, which formats what does.
 */
import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { getLanguage } from '../../src/registry/languages.js';
import type { DataSet, Engine } from '../../src/registry/sets.js';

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
