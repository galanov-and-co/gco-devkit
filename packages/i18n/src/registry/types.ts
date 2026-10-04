/**
 * The registry's public shapes, and the compact rows the generated modules
 * store them as. Rows keep the generated data small; `languages.ts` decodes
 * them once.
 */
import type { CapabilitySet, DataSet, Engine } from './sets.js';

export type Tier = 0 | 1 | 2 | 3;
export type Direction = 'ltr' | 'rtl';

/** One registry language, as `registry/languages.yaml` declares it. */
export interface RegistryLanguage {
  /** The tag products declare and catalogs are named by: `ace`, `zh-Hant`, `mni-Mtei`. */
  readonly code: string;
  readonly name: string;
  readonly nativeName: string;
  readonly tier: Tier;
  /** ISO 15924 script of the UI text. */
  readonly script: string;
  readonly direction: Direction;
  /** `other` where CLDR has no plural rules for the language: every count takes the `other` form. */
  readonly plurals: 'cldr' | 'other';
  /** The locale whose data formats the sets CLDR lacks for this language (decisions.md PD-05). */
  readonly formatLocale: string | undefined;
  /** Per data set, whether CLDR 48 has the language's own data (decisions.md PD-52). */
  readonly cldr: Readonly<Record<DataSet, boolean>>;
  /** Per engine and set, whether the engine printed CLDR's data for the language, as probed. */
  readonly capabilities: Readonly<Record<Engine, Readonly<Record<CapabilitySet, boolean>>>>;
  /** The GlotLID label the language-ID drill starts from. */
  readonly glotlid: string;
  readonly lid: 'on' | 'off';
  /**
   * The GlotLID labels a passage in this language may carry: those the drill measured on native text (the most
   * frequent, covering at least 90% of it), else `[glotlid]`.
   */
  readonly glotlidAccepted: readonly string[];
}

/** A pseudo-locale (decisions.md PD-10): never among the languages, never in a production set. */
export interface PseudoLocale {
  readonly code: string;
  readonly source: string;
  readonly script: string;
  readonly direction: Direction;
}

/** A language the owner ruled out; no spec may add it. */
export interface ExcludedLanguage {
  readonly code: string;
  readonly name: string;
  /** The ruling's date, or `pre-YYYY-MM-DD` where the notes carry none. */
  readonly ruled: string;
}

/** An engine build the capabilities were measured on. */
export interface ProbedEngine {
  readonly engine: Engine;
  readonly build: string;
  readonly measured: string;
}

/** Bit `i` set: set `i` of {@link DATA_SETS} or {@link CAPABILITY_SETS}. */
export type SetMask = number;

export type LanguageRow = readonly [
  code: string,
  name: string,
  nativeName: string,
  tier: Tier,
  script: string,
  direction: Direction,
  plurals: 'cldr' | 'other',
  formatLocale: string | null,
  cldr: SetMask,
  /** One mask per engine, in {@link ENGINES} order. */
  capabilities: readonly SetMask[],
  glotlid: string,
  lid: 'on' | 'off',
  glotlidAccepted: readonly string[],
];

export type PseudoRow = readonly [code: string, source: string, script: string, direction: Direction];
export type ExcludedRow = readonly [code: string, name: string, ruled: string];
export type ProbedRow = readonly [engine: Engine, build: string, measured: string];

/** `[format_locale, mask of the data sets CLDR lacks]`; the locale is `null` when the registry declares none. */
export type FormatProxyRow = readonly [formatLocale: string | null, missing: SetMask];
