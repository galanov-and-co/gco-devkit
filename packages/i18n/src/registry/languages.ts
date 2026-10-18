/**
 * The registry, decoded once from the generated rows.
 *
 * `LANGUAGES` is the 191 in registry order (tier, then code). Pseudo-locales are
 * a separate list and never appear in it (decisions.md PD-10).
 */
import {
  BROWSER_ALLOWLIST as ALLOWLIST_ROWS,
  EXCLUDED_ROWS,
  LANGUAGE_ROWS,
  PROBED_ROWS,
  PSEUDO_ROWS,
} from './data.generated.js';
import { pseudoLocaleCode } from './mode.js';
import { CAPABILITY_SETS, DATA_SETS, ENGINES } from './sets.js';
import type { CapabilitySet, DataSet, Engine } from './sets.js';
import type {
  ExcludedLanguage,
  LanguageRow,
  ProbedEngine,
  PseudoLocale,
  RegistryLanguage,
  SetMask,
} from './types.js';

function flags<K extends string>(sets: readonly K[], bits: SetMask): Readonly<Record<K, boolean>> {
  return Object.freeze(Object.fromEntries(sets.map((set, i) => [set, (bits & (1 << i)) !== 0])) as Record<K, boolean>);
}

function decode(row: LanguageRow): RegistryLanguage {
  const [code, name, nativeName, tier, script, direction, plurals, formatLocale, cldr, capabilities, glotlid, lid, glotlidAccepted] =
    row;
  return Object.freeze({
    code,
    name,
    nativeName,
    tier,
    script,
    direction,
    plurals,
    formatLocale: formatLocale ?? undefined,
    cldr: flags(DATA_SETS, cldr),
    capabilities: Object.freeze(
      Object.fromEntries(ENGINES.map((engine, i) => [engine, flags(CAPABILITY_SETS, capabilities[i] ?? 0)])) as Record<
        Engine,
        Readonly<Record<CapabilitySet, boolean>>
      >,
    ),
    glotlid,
    lid,
    glotlidAccepted: Object.freeze([...glotlidAccepted]),
  });
}

/** Every registry language, in registry order. */
export const LANGUAGES: readonly RegistryLanguage[] = Object.freeze(LANGUAGE_ROWS.map(decode));

/** The pseudo-locales (`en-XA`, `ar-XB`). */
export const PSEUDO_LOCALES: readonly PseudoLocale[] = Object.freeze(
  PSEUDO_ROWS.map(([code, source, script, direction]) => Object.freeze({ code, source, script, direction })),
);

/** The codes the owner ruled out of the registry. */
export const EXCLUDED: readonly ExcludedLanguage[] = Object.freeze(
  EXCLUDED_ROWS.map(([code, name, ruled]) => Object.freeze({ code, name, ruled })),
);

/** The engine builds `capabilities` was measured on. */
export const PROBED: readonly ProbedEngine[] = Object.freeze(
  PROBED_ROWS.map(([engine, build, measured]) => Object.freeze({ engine, build, measured })),
);

/**
 * Per Tier 0 language, the data sets every newest browser engine probed prints
 * CLDR's data for (decisions.md PD-44). A language or set not listed loads its
 * own data on the page.
 */
export const BROWSER_ALLOWLIST: Readonly<Record<string, readonly DataSet[]>> = ALLOWLIST_ROWS;

const BY_CODE = new Map(LANGUAGES.map((language) => [language.code, language]));
const PSEUDO_BY_CODE = new Map(PSEUDO_LOCALES.map((pseudo) => [pseudo.code, pseudo]));
const EXCLUDED_CODES = new Set(EXCLUDED.map((entry) => entry.code));

/** The registry language with exactly this code, or `undefined`. */
export function getLanguage(code: string): RegistryLanguage | undefined {
  return BY_CODE.get(code);
}

/**
 * The pseudo-locale `tag` names, told by its region subtag as the matcher parses it (`ar-Arab-XB` is `ar-XB`), or
 * `undefined`.
 */
export function getPseudoLocale(tag: string): PseudoLocale | undefined {
  const code = pseudoLocaleCode(tag);
  return code === undefined ? undefined : PSEUDO_BY_CODE.get(code);
}

/** Whether the owner ruled this code out of the registry. */
export function isExcluded(code: string): boolean {
  return EXCLUDED_CODES.has(code);
}
