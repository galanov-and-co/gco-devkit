/**
 * Where the product runs, and the pseudo-locales only production hides. A leaf of the registry, so a Worker's
 * `catalogFor` checks both without bundling the language rows (`match.ts` and `languages.ts` decode those).
 */
import { I18nError } from '../shared/errors.js';
import { PSEUDO_ROWS } from './data.generated.js';

/** Where the product runs. Only `production` hides the pseudo-locales. */
export type Mode = 'production' | 'staging' | 'development';

const MODES: readonly Mode[] = ['production', 'staging', 'development'];

/** Refuse a mode outside {@link Mode}: a misspelt `prod` would otherwise read as not production. */
export function assertMode(mode: string): asserts mode is Mode {
  if (!(MODES as readonly string[]).includes(mode)) {
    throw new I18nError(`Unknown mode "${mode}"; expected one of ${MODES.join(', ')}`);
  }
}

/** Whether `code` is a registry pseudo-locale (`en-XA`, `ar-XB`). */
export function isPseudoLocale(code: string): boolean {
  return PSEUDO_ROWS.some(([pseudo]) => pseudo === code);
}
