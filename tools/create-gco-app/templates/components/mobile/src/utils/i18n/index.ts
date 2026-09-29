/**
 * The message runtime, in one import.
 *
 * Screens and route files reach i18n through `@/utils/i18n` — besides module
 * barrels, `@/components/ui`, and the framework itself, `@/utils` is the only
 * import path `portfolio/rules/mobile/code-quality.md` §5 allows a route file.
 */
export { DEFAULT_LOCALE, SUPPORTED_LOCALES } from './locales';
export { deviceLocaleTags, i18n } from './instance';
export { resolveLocale } from './resolve-locale';
export { runtimeT } from './runtime';
export { splitAroundToken } from './split-around-token';
export { useDeviceLocale } from './use-device-locale';
