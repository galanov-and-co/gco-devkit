/**
 * The `./react-native` entry point: `Intl` polyfill wiring for React Native.
 * `./polyfill/react-native` is an alias of this entry and resolves to this same
 * module, so importing both installs the polyfills once.
 *
 * Import this module for its side effects, **before any other application
 * module**, at the very top of the app entry — then the locale data for every
 * locale the project declares, then the capability assertion:
 *
 * ```ts
 * import '@galanov-and-co/i18n/react-native';
 *
 * import '@formatjs/intl-pluralrules/locale-data/en.js';
 * import '@formatjs/intl-numberformat/locale-data/en.js';
 * import '@formatjs/intl-datetimeformat/locale-data/en.js';
 * import '@formatjs/intl-relativetimeformat/locale-data/en.js';
 * import '@formatjs/intl-listformat/locale-data/en.js';
 * // only if the app formats an instant in a named time zone:
 * import '@formatjs/intl-datetimeformat/add-golden-tz.js';
 *
 * import { assertIntlCapabilities, toLocaleTag } from '@galanov-and-co/i18n';
 * assertIntlCapabilities([toLocaleTag('en')]);
 * ```
 *
 * The locale-data imports cannot live in this module: which locales exist is a
 * property of the consuming project, and a static import list here would either
 * ship every locale's data in every bundle or silently ship the wrong one. That
 * split is exactly what `assertIntlCapabilities` checks — it reports a
 * constructor that arrived without its data as `NumberFormat:de`, not as a
 * working formatter.
 *
 * ## Why this order
 *
 * The polyfills build on one another, and each reads the globals installed
 * before it. Loading them out of order leaves a later polyfill initialised
 * against a native implementation it was meant to replace:
 *
 * 1. `getCanonicalLocales` — every other polyfill canonicalizes tags with it.
 * 2. `Locale` — the tag object the rest resolve against.
 * 3. `PluralRules` — `NumberFormat` and `RelativeTimeFormat` select plural
 *    forms through it.
 * 4. `NumberFormat` — `DateTimeFormat` formats its numeric fields with it.
 * 5. `DateTimeFormat`.
 * 6. `RelativeTimeFormat` — needs `PluralRules` and `NumberFormat`.
 * 7. `ListFormat`.
 *
 * `Intl.Collator` is complete on Hermes and is deliberately not polyfilled.
 *
 * ## Why `polyfill-force`
 *
 * The non-forcing entries install only when the API is absent. Hermes has
 * *partial* `DateTimeFormat` and `NumberFormat` — present, so not installed
 * over, and delegating to the platform's own ICU, so the same input renders
 * differently on iOS and Android. Forcing makes both platforms agree.
 *
 * ## Why lookup plural matching
 *
 * FormatJS's best fit can resolve one language's plural rules to another
 * loaded language's (`uz-Cyrl` to `ru`). `Intl.PluralRules` here defaults
 * `localeMatcher` to `lookup`, the matcher `assertIntlCapabilities` checks.
 *
 * ## Why root plural rules
 *
 * FormatJS has no plural file for a language without CLDR plural rules (`ba`),
 * and resolves a tag it has no rules for to the first data registered. An app
 * started cold in `ba` registers none, and FormatJS's `RelativeTimeFormat` and
 * `NumberFormat`, which select a plural form through `Intl.PluralRules`, throw
 * without a default. The entry registers CLDR root's rules (`other` for every
 * count) as that default, whatever is registered after it.
 */

import '@formatjs/intl-getcanonicallocales/polyfill-force.js';
import '@formatjs/intl-locale/polyfill-force.js';
import '@formatjs/intl-pluralrules/polyfill-force.js';
import '@formatjs/intl-numberformat/polyfill-force.js';
import '@formatjs/intl-datetimeformat/polyfill-force.js';
import '@formatjs/intl-relativetimeformat/polyfill-force.js';
import '@formatjs/intl-listformat/polyfill-force.js';

import { installCompactWord } from '../shared/compact-word.js';
import { installCurrencyNameFallback } from '../shared/currency-name-fallback.js';
import { installPluralRulesLookup } from '../shared/plural-rules-lookup.js';
import { installRelativeTimeFallback } from '../shared/relative-time-fallback.js';

// The relative-time `other` fallback (decisions.md PD-55): FormatJS throws where a language's data lacks the plural
// category its rules select; every locale-data import after this entry registers through the wrapped class.
installRelativeTimeFallback(Intl.RelativeTimeFormat as object);
// A currency the language's data has no name for prints as its code, as ICU prints it, never as an empty name.
installCurrencyNameFallback(Intl.NumberFormat as object);
// A compact pattern without a digit placeholder (`it`'s long thousand, `mille`) gets one, which FormatJS requires; the
// package's formatters then print the word alone, as ICU prints it, and a direct `Intl.NumberFormat` the number too.
installCompactWord(Intl.NumberFormat as object);
// Every PluralRules built after this, FormatJS's own formatters' included, resolves its locale by lookup, a tag with no
// rules loaded to CLDR root's (`other` for every count), and every locale's rules, loaded before or after, select a
// count by its operand as ICU rounds it (1.5, never FormatJS's `1.0.5`; 1.10 at two fraction digits, never 1.1; 1K as
// 1000 in compact notation).
installPluralRulesLookup(Intl);
