/**
 * Plural category selection, with the registry's rule injected: a language CLDR
 * has no plural rules for takes `other` for every count (`plurals: other`),
 * rather than whatever rules the runtime falls back to (en-US's, in Node).
 */
import { pluralRuleFor } from '../../registry/format-locale.js';
import type { PluralRule } from '../../registry/format-locale.js';
import type { LocaleTag } from '../locale.js';
import { memoizeFormatter } from './cache.js';

const cachedPluralRules = memoizeFormatter(
  (locale, options: Intl.PluralRulesOptions | undefined) => new Intl.PluralRules(locale, options),
);

/** The plural rule for this locale and option set: the registry's `other`-only rule, or a cached `Intl.PluralRules`. */
export function getPluralRules(locale: LocaleTag, options?: Intl.PluralRulesOptions): PluralRule {
  return pluralRuleFor(locale, (resolved) => cachedPluralRules(resolved, options));
}

/** The plural category of `value` in `locale`: the key a catalog's plural message is selected by. */
export function selectPlural(value: number, locale: LocaleTag, options?: Intl.PluralRulesOptions): Intl.LDMLPluralRule {
  return getPluralRules(locale, options).select(value);
}
