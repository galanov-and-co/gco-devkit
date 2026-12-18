/**
 * The `./build` entry point: the compiler and the type generator, run by
 * `gco-i18n sync` at build time. It may import Node; nothing a product ships
 * imports it.
 */
export { compileSource, compileTranslation } from './compile.js';
export type {
  CompileProblem,
  CompiledLanguage,
  CompiledSource,
  SourceCatalog,
  TranslationCatalog,
} from './compile.js';
export { generateTypes } from './types.js';
export { WRITE_FORMAT_DATA_TAKES_FROM, browserFormatDataSets, carriedPayload, loadFormatData, writeFormatData } from './format-data.js';
export { localeChain } from '../shared/format-data.js';
export {
  MOBILE_DATA_PACKAGES,
  MOBILE_DATE_PACKAGE,
  MOBILE_PLURAL_PACKAGE,
  mobileDataFile,
  mobileLocaleData,
  mobilePluralData,
  pluralLookupPath,
} from './mobile-data.js';
export type { FormatLocale, ResolveModule } from './mobile-data.js';
export type { WriteFormatDataOptions } from './format-data.js';
export { COMPILED_PATTERN_TYPES, writeCompiledNumber } from './compiled-number.js';
export type { PatternType } from './compiled-number.js';
export { shapeOf } from './shape.js';
export type { ArgumentKind, MessageShape } from './shape.js';
export type { CompiledMessage } from '../shared/format.js';
export { argumentTypes, pluralProblems, shapeProblems, translationProblems } from './validate.js';
export { rewriteLiterals } from './literals.js';
export { FontCmapError, readCmap, uncoveredCharacters } from './cmap.js';
export { languageNames } from './language-names.js';
export type { LanguageNames } from './language-names.js';
export { writeMatchTable } from './picker-table.js';
export { checkPickerMarkup } from './picker-markup.js';
export type { MarkupDocument, MarkupElement, PickerMarkupOptions } from './picker-markup.js';
export { PSEUDO_SENTINEL, pseudoLocalize } from './pseudo.js';
export type { PseudoOptions, PseudoTag } from './pseudo.js';
export { TRANSLITERATED, transliterate, transliterationId } from './transliterate/index.js';
export type { TransliterateOptions } from './transliterate/index.js';
export {
  BUNDLE_INPUT_REASONS,
  WORKERS_ENTRY,
  SYNCED_CATALOG_FOR,
  assertBundleInputs,
  bundleInputProblems,
  bundleInputsPlugin,
  classifyBundleInput,
  inputsFromMetafile,
  inputsFromRecord,
  scriptSize,
  SCRIPT_GZIP_BUDGETS,
} from './bundle-inputs.js';
export type {
  BundleInputProblem,
  BundleInputReason,
  BundleInputsOptions,
  BundleInputsPluginOptions,
  BundleInputsRecord,
  ScriptSize,
} from './bundle-inputs.js';
export {
  SENTINEL_FORMS,
  assetsIgnoreMatcher,
  buildOutputUpload,
  listFiles,
  pseudoPathSegment,
  scanContent,
  scanFiles,
  uploadListFromWranglerLog,
} from './pseudo-scan.js';
export type { BuildOutputUpload, PseudoFinding, PseudoFindingKind, ScanResult, UploadList } from './pseudo-scan.js';
