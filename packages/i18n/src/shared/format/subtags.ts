/**
 * Likely subtags: a tag's language, script and region as CLDR fills them in (`en` → `en-Latn-US`).
 *
 * The one place outside the formatters that reads `Intl.Locale`, so a product asking "which script does this tag
 * write in" or "which territory does it most likely mean" (an `og:locale`, a font subset) does not construct `Intl`
 * inline, where the shared lint refuses it.
 */
import { IntlCapabilityError } from '../errors.js';

/** A tag's subtags after CLDR's likely-subtags fill. */
export interface MaximizedLocale {
  readonly language: string;
  readonly script: string | undefined;
  readonly region: string | undefined;
}

/**
 * The likely subtags of `tag` (`ar` → `ar`, `Arab`, `EG`), or `undefined` when the runtime cannot parse it. A tag
 * CLDR knows nothing about keeps what it spells: `zz-XA` has no script and region `XA`.
 *
 * @throws {IntlCapabilityError} when the runtime has no `Intl.Locale`: that is a missing capability, not a tag the
 * runtime cannot parse, so it is not answered with `undefined`.
 */
export function maximizeLocale(tag: string): MaximizedLocale | undefined {
  if (typeof Intl.Locale !== 'function') throw new IntlCapabilityError(['Intl.Locale'], []);
  let maximized: Intl.Locale;
  try {
    maximized = new Intl.Locale(tag).maximize();
  } catch (error) {
    // `Intl.Locale` throws a RangeError for a tag it cannot parse; anything else is a fault, and stays loud.
    if (error instanceof RangeError) return undefined;
    throw error;
  }
  return Object.freeze({ language: maximized.language, script: maximized.script, region: maximized.region });
}
