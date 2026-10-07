/**
 * The one matcher: a user's preferred tags against a product's declared set, as one algorithm. The
 * numbered steps are decisions.md PD-75 (the orchestrator's decision), verbatim; M1-M3 and S1 are the findings
 * of the Phase 5 review's third cycle.
 *
 * 0. **Normalize.** Every tag, requested, declared or chain entry, goes through the same alias tables (`no → nb`,
 *    the `ku ↔ kmr` reversal, and so on) and is maximized. Compare **locales**, never spellings: language, script,
 *    region after maximization. This fixes M1 (zh-HK = zh-Hant-HK; pt-BR = pt as default content) and S1 (nn's
 *    parent `no` becomes `nb`).
 * 1. **Pass 1, same language, in the user's order.** For each requested tag in order, consider only declared locales
 *    with the same language **and** the same script. A script-less request takes the registry's one script for its
 *    language; there is no any-script fallback, which fixes M2. Among those, pick by: exact region; else the nearest
 *    on CLDR's parent chain, walked as locales (explicit `parentLocales` entry first, then truncation, `root`
 *    excluded); else declared order. The first requested tag with any candidate wins.
 * 2. **Pass 2, cross-language, only when pass 1 found nothing for every requested tag.** Go through the requests
 *    again in order, following each one's CLDR parent chain into another language (hi-Latn → en-IN, ht → fr),
 *    declared-order ties. This fixes M3: a stated preference always beats an inferred parent.
 * 3. **Default:** `en`.
 *
 * Where the code goes beyond that wording, and why:
 * - Step 1's registry script is given in step 0 to every script-less tag, declared and chain entries too, not to
 *   requests alone. Given to requests alone, a request for `kk-CN` (read as `kk-Cyrl-CN`) would not match a
 *   declared `kk-CN` (likely `kk-Arab-CN`), the same spelling on both sides.
 * - Step 2 takes only chain entries in another language: `ku-Arab` is `kmr-Arab`, and its chain cuts to `kmr`,
 *   which step 1 refused for its script.
 * - A parentLocales entry is looked up as a locale: CLDR keys most entries without the script (`pt-AO`), so a
 *   chain entry `pt-Latn-AO` finds CLDR's `pt-AO`.
 *
 * So `zh-TW` takes `zh-Hant`, `pa-PK` takes `pa` (the registry holds Punjabi in Gurmukhi alone), `sr` never
 * takes `sr-Latn`, a bare `mni` takes `mni-Mtei` (the registry holds Meitei in that one script), `pt-AO` takes
 * `pt-PT` then `pt`, `zh-MO` takes `zh-HK`, `pt-US` takes `pt-BR` over `pt-PT`, and `['hi-Latn', 'fr']` takes
 * `fr` before `hi-Latn`'s parent `en-IN`.
 *
 * Maximizing uses the generated likely-subtags table, never `Intl.Locale.prototype.maximize`, which Hermes
 * lacks without a polyfill: one table, so every runtime matches alike. Where the registry reverses a CLDR alias,
 * the table carries CLDR's entries under the registry's code (CLDR's `ku` = `ku-Latn-TR` as `kmr` =
 * `kmr-Latn-TR`), so `kmr` is maximized like any other language.
 *
 * Pseudo-locales (`en-XA`, `ar-XB`) match only their exact tag, in pass 1, and only when `mode` is not
 * `production`; in production a declared pseudo-locale is dropped before matching and a request for one is
 * matched like any other tag (`en-XA` takes `en`). A caller that must not take such a request to a real language
 * (a root's negotiation, a Worker's, a deep link) drops it first, by `isPseudoRequest`.
 */
import { LANGUAGE_ALIASES, LIKELY_SUBTAGS, PARENT_LOCALES } from './data.generated.js';
import { LANGUAGES, PSEUDO_LOCALES, getPseudoLocale } from './languages.js';
import { assertMode } from './mode.js';
import type { Mode } from './mode.js';

export { assertMode };
export type { Mode };

interface Parsed {
  readonly language: string;
  readonly script: string | undefined;
  readonly region: string | undefined;
  /** `language[-Script][-REGION]`, canonically cased: variants and extensions dropped. */
  readonly tag: string;
}

/**
 * Parse and canonicalize a tag's language, script and region, or `undefined`
 * for a malformed one (`en_US`, `*`, `english`). Variants and extensions are
 * accepted and dropped: no registry language is told apart by them.
 */
function parse(value: string): Parsed | undefined {
  const subtags = value.trim().split('-');
  const first = subtags[0] ?? '';
  if (!/^[A-Za-z]{2,3}$/.test(first)) return undefined;
  let language = first.toLowerCase();
  let script: string | undefined;
  let region: string | undefined;
  let i = 1;
  if (/^[A-Za-z]{4}$/.test(subtags[i] ?? '')) {
    const s = subtags[i] ?? '';
    script = s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
    i += 1;
  }
  if (/^(?:[A-Za-z]{2}|\d{3})$/.test(subtags[i] ?? '')) {
    region = (subtags[i] ?? '').toUpperCase();
    i += 1;
  }
  for (; i < subtags.length; i += 1) {
    const subtag = subtags[i] ?? '';
    if (/^[0-9A-Za-z]$/.test(subtag)) break; // an extension or private use: the rest is its payload
    if (!/^(?:[0-9A-Za-z]{5,8}|\d[0-9A-Za-z]{3})$/.test(subtag)) return undefined;
  }
  if (i < subtags.length && subtags.slice(i).some((subtag) => !/^[0-9A-Za-z]{1,8}$/.test(subtag))) return undefined;

  const alias = LANGUAGE_ALIASES[language];
  if (alias !== undefined) {
    const [aliasLanguage = language, aliasScript] = alias.split('-');
    language = aliasLanguage;
    script ??= aliasScript;
  }
  const tag = [language, script, region].filter((part) => part !== undefined).join('-');
  return { language, script, region, tag };
}

/** The regions the registry's pseudo-locales carry (`XA`, `XB`): private use, so no real locale has one. */
const PSEUDO_REGIONS = new Set(PSEUDO_LOCALES.map((pseudo) => pseudo.code.split('-')[1]));

/**
 * Whether a requested tag asks for a pseudo-locale: its region, as the matcher parses the tag, is one a pseudo-locale
 * carries (`portfolio/rules/i18n.md` §1). So it holds in any case, padding, script, variant or extension
 * (`AR-xb`, `ar-Arab-XB`, `ar-XB-u-nu-latn`), all of which `match` reads as the language, and never for a tag `match`
 * skips as malformed. The one comparison for every caller that drops such a request before matching.
 */
export function isPseudoRequest(tag: string): boolean {
  const region = parse(tag)?.region;
  return region !== undefined && PSEUDO_REGIONS.has(region);
}

/** A locale's identity after step 0: language, script and region. */
interface Locale {
  readonly language: string;
  readonly script: string | undefined;
  readonly region: string | undefined;
}

const REGISTRY_SCRIPTS = new Map<string, Set<string>>();
for (const language of LANGUAGES) {
  const base = language.code.split('-')[0] ?? language.code;
  REGISTRY_SCRIPTS.set(base, (REGISTRY_SCRIPTS.get(base) ?? new Set()).add(language.script));
}

/** The registry's one script for `language`, or `undefined` when it holds the language in none or several. */
function singleScript(language: string): string | undefined {
  const scripts = REGISTRY_SCRIPTS.get(language);
  return scripts?.size === 1 ? [...scripts][0] : undefined;
}

/**
 * Step 0 for a parsed (so already aliased) tag: a script-less tag of a single-script registry language takes
 * that script, then the likely-subtags table fills what is missing (UTS #35's lookup order).
 */
function normalize(parsed: Parsed): Locale {
  const { language, region } = parsed;
  const script = parsed.script ?? singleScript(language);
  const keys = [
    script !== undefined && region !== undefined ? `${language}-${script}-${region}` : undefined,
    region !== undefined ? `${language}-${region}` : undefined,
    script !== undefined ? `${language}-${script}` : undefined,
    language,
  ];
  let likely: string | undefined;
  for (const key of keys) {
    if (key !== undefined && LIKELY_SUBTAGS[key] !== undefined) {
      likely = LIKELY_SUBTAGS[key];
      break;
    }
  }
  const [, likelyScript, likelyRegion] = likely?.split('-') ?? [];
  return { language, script: script ?? likelyScript, region: region ?? likelyRegion };
}

/** The key two tags share exactly when they are the same locale. */
function identity(locale: Locale): string {
  return `${locale.language}-${locale.script ?? ''}-${locale.region ?? ''}`;
}

/**
 * CLDR's parentLocales, keyed by locale: CLDR spells most keys without the script (`pt-AO`) and a few with it
 * (`zh-Hant-MO`), and a request is looked up as the locale it is (`pt-Latn-AO` finds `pt-AO`).
 */
const PARENT_BY_LOCALE = new Map<string, string>();
for (const [child, parent] of Object.entries(PARENT_LOCALES)) {
  const parsed = parse(child);
  if (parsed !== undefined) PARENT_BY_LOCALE.set(identity(normalize(parsed)), parent);
}

/**
 * The CLDR parent chain of a locale, itself first (UTS #35, Parent Locales): at each step the locale's
 * parentLocales entry, else the tag with its last subtag cut; CLDR's `und` (root) ends it. `pt-AO` →
 * `pt-PT` → `pt`; `zh-MO` → `zh-Hant-HK` → `zh-Hant`; `hi-Latn` → `en-IN` → `en-001` → `en`.
 */
function chain(start: Locale): Locale[] {
  const locales: Locale[] = [];
  const seen = new Set<string>();
  let tag: string | undefined = [start.language, start.script, start.region].filter((p) => p !== undefined).join('-');
  while (tag !== undefined && !seen.has(tag)) {
    seen.add(tag);
    const parsed = parse(tag);
    if (parsed === undefined) break;
    const locale = normalize(parsed);
    locales.push(locale);
    const explicit = PARENT_BY_LOCALE.get(identity(locale));
    if (explicit !== undefined) {
      tag = explicit === 'und' ? undefined : explicit;
    } else {
      const cut = tag.lastIndexOf('-');
      tag = cut === -1 ? undefined : tag.slice(0, cut);
    }
  }
  return locales;
}

interface Candidate {
  readonly declared: string;
  readonly locale: Locale;
}

/** The first declared candidate that is the nearest locale on `locales`. */
function nearest(candidates: readonly Candidate[], locales: readonly Locale[]): Candidate | undefined {
  for (const locale of locales) {
    const key = identity(locale);
    const hit = candidates.find((c) => identity(c.locale) === key);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/**
 * The declared tag to serve for a user's preferred tags, most preferred first;
 * `en` when none matches.
 *
 * @param requested - the user's tags in preference order: a stored choice, then
 *   `Accept-Language` ranges sorted by quality, or a device's locale list.
 * @param declared - the tags the product serves, as it spells them; the return
 *   value is one of these, or `en`.
 */
export function match(
  requested: readonly string[],
  declared: readonly string[],
  { mode }: { readonly mode: Mode },
): string {
  assertMode(mode);
  const pseudo = new Map<string, string>();
  const candidates: Candidate[] = [];
  for (const tag of declared) {
    const parsed = parse(tag);
    if (parsed === undefined) continue;
    if (getPseudoLocale(parsed.tag) !== undefined) {
      if (mode !== 'production') pseudo.set(parsed.tag, tag);
      continue;
    }
    candidates.push({ declared: tag, locale: normalize(parsed) });
  }

  // Step 0 for the requests; a malformed one is skipped.
  const requests: { readonly tag: string; readonly locale: Locale }[] = [];
  for (const tag of requested) {
    const parsed = parse(tag);
    if (parsed !== undefined) requests.push({ tag: parsed.tag, locale: normalize(parsed) });
  }

  // Step 1: same language and script, in the user's order.
  for (const request of requests) {
    const exactPseudo = pseudo.get(request.tag);
    if (exactPseudo !== undefined) return exactPseudo;
    const same = candidates.filter(
      (c) => c.locale.language === request.locale.language && c.locale.script === request.locale.script,
    );
    const best = nearest(same, chain(request.locale)) ?? same[0];
    if (best !== undefined) return best.declared;
  }

  // Step 2: each request's parent chain into another language, in the user's order.
  for (const request of requests) {
    const across = chain(request.locale).filter((locale) => locale.language !== request.locale.language);
    const hit = nearest(candidates, across);
    if (hit !== undefined) return hit.declared;
  }

  // Step 3.
  return 'en';
}
