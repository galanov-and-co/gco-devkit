/**
 * The message runtime, in one import.
 *
 * Screens and route files reach i18n through `@/utils/i18n` — besides module
 * barrels, `@/components/ui`, and the framework itself, `@/utils` is the only
 * import path `portfolio/rules/mobile/code-quality.md` §5 allows a route file.
 *
 * `locales.ts`, `messages.d.ts`, `catalogs.ts` and `intl-data.ts` beside this
 * file are written by `gco-i18n sync` (`pnpm i18n:sync`): never edit them.
 */
export { DEFAULT_LOCALE, LOCALES, USER_FACING_LOCALES } from './locales';
export type { Locale } from './locales';
export { LanguagePicker, languageEntries } from './language-picker';
export { I18nProvider, useI18n } from './provider';
export type { I18n } from './provider';
export { splitAroundToken } from './split-around-token';
export { BUNDLED_FACES, TIGHT_LEADING_CLASSES, withScriptMetrics } from './type-metrics';
export { useLanguageLink } from './use-language-link';
