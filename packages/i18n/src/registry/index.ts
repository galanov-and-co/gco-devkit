/**
 * The `./registry` entry point: the language registry, the matcher, format
 * resolution and the `.gco.spec.json` language sets. Runtime-safe everywhere:
 * the data is generated TypeScript, never YAML parsed at runtime.
 */
export {
  BROWSER_ALLOWLIST,
  EXCLUDED,
  LANGUAGES,
  PROBED,
  PSEUDO_LOCALES,
  getLanguage,
  getPseudoLocale,
  isExcluded,
} from './languages.js';
export { formatDataLanguage, formatDataSets } from './format-data-sets.js';
export type { FormatDataSet } from './format-data-sets.js';
export { hasOtherOnlyPlurals, pluralRuleFor, resolveFormatLocale } from './format-locale.js';
export type { PluralRule } from './format-locale.js';
export { assertMode, isPseudoRequest, match } from './match.js';
export type { Mode } from './match.js';
export { pickerRows } from './picker-rows.js';
export type { PickerRow, PickerRowsOptions } from './picker-rows.js';
export { resolveSets } from './spec.js';
export type { ComponentSets, I18nComponentSpec, I18nProductSpec, ResolvedSets, SpecInput } from './spec.js';
export { BROWSER_ENGINES, CAPABILITY_SETS, DATA_SETS, ENGINES } from './sets.js';
export type { CapabilitySet, DataSet, Engine } from './sets.js';
export type {
  Direction,
  ExcludedLanguage,
  ProbedEngine,
  PseudoLocale,
  RegistryLanguage,
  Tier,
} from './types.js';
export { I18nSpecError } from '../shared/errors.js';
