/**
 * The build's mode, from `EXPO_PUBLIC_APP_ENV`: the variable `gco-i18n sync`'s
 * `catalogs.ts` reads to leave the pseudo-locales out of a production bundle.
 * Unset means `development`, as it does there.
 */
import { assertMode } from '@galanov-and-co/i18n/registry';
import type { Mode } from '@galanov-and-co/i18n/registry';

/** The mode a value of `EXPO_PUBLIC_APP_ENV` names; anything else throws. */
export function appMode(value: string | undefined): Mode {
  const mode = value ?? 'development';
  assertMode(mode);
  return mode;
}

/** This build's mode. Metro inlines the variable at build time. */
export const MODE: Mode = appMode(process.env.EXPO_PUBLIC_APP_ENV);
