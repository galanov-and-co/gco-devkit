/**
 * The one matcher: a user's preferred tags against a product's declared set.
 *
 * Both sides are canonicalized (casing, CLDR's language aliases: `iw` → `he`,
 * `tl` → `fil`, `sh` → `sr-Latn`, `mo` → `ro`; the reverse of CLDR's alias from
 * a registry language, `ku` → `kmr`; and the registry's macrolanguage choice
 * `no` → `nb`: `registryAliases` in `scripts/registry-build.ts`) and maximized
 * with CLDR's likely subtags, then matched on language plus script: `zh-TW` is
 * `zh-Hant-TW` and takes `zh-Hant`; `pa-PK` is `pa-Arab-PK` and takes
 * `pa-Arab`; `sr` is `sr-Cyrl-RS` and never takes `sr-Latn`. Among declared
 * tags matching on language and script, one whose region matches the
 * request's wins (`pt-PT` over `pt` for a Portuguese request); then one that
 * is the request's CLDR parent locale, nearest first (`pt-AO` takes `pt-PT`,
 * `en-AU` takes `en-001`, `es-MX` takes `es-419`), whatever the declared
 * order; else the first declared. A request nothing matches falls to the
 * next; when none matches, `en`.
 *
 * Maximizing uses the generated likely-subtags table, never
 * `Intl.Locale.prototype.maximize`, which Hermes lacks without a polyfill: one
 * table, so every runtime matches alike.
 *
 * A request with no script subtag also matches its language's only registry
 * script: the registry declares Meitei as `mni-Mtei`, and a bare `mni`
 * maximizes to Bengali script, so without this rule no request for Meitei a
 * device sends would ever reach it. Where the registry holds a language in two
 * scripts (`sr`, `pa`, `uz`, `zh`), a script-less request matches only its
 * likely script.
 *
 * Pseudo-locales (`en-XA`, `ar-XB`) match only their exact tag, and only when
 * `mode` is not `production`; in production a declared pseudo-locale is
 * dropped before matching and a request for one matches like any other tag
 * (`en-XA` takes `en`).
 */
import { I18nError } from '../shared/errors.js';
import { LANGUAGE_ALIASES, LIKELY_SUBTAGS, PARENT_LOCALES } from './data.generated.js';
import { LANGUAGES, getLanguage, getPseudoLocale } from './languages.js';

/** Where the product runs. Only `production` hides the pseudo-locales. */
export type Mode = 'production' | 'staging' | 'development';

const MODES: readonly Mode[] = ['production', 'staging', 'development'];

/** Refuse a mode outside {@link Mode}: a misspelt `prod` would otherwise read as not production. */
export function assertMode(mode: string): asserts mode is Mode {
  if (!(MODES as readonly string[]).includes(mode)) {
    throw new I18nError(`Unknown mode "${mode}"; expected one of ${MODES.join(', ')}`);
  }
}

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

interface Maximized extends Parsed {
  /** Whether the script was given, not inferred. */
  readonly explicitScript: boolean;
}

/** Fill script and region from the likely-subtags table (UTS #35's lookup order). */
function maximize(parsed: Parsed): Maximized {
  const { language, script, region } = parsed;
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
  return {
    ...parsed,
    script: script ?? likelyScript,
    region: region ?? likelyRegion,
    explicitScript: script !== undefined,
  };
}

/** A declared tag, maximized; a registry code takes its registry script. */
function maximizeDeclared(parsed: Parsed): Maximized {
  const maximized = maximize(parsed);
  const registryScript = getLanguage(parsed.tag)?.script;
  return registryScript === undefined ? maximized : { ...maximized, script: registryScript };
}

const REGISTRY_SCRIPTS = new Map<string, Set<string>>();
for (const language of LANGUAGES) {
  const base = language.code.split('-')[0] ?? language.code;
  REGISTRY_SCRIPTS.set(base, (REGISTRY_SCRIPTS.get(base) ?? new Set()).add(language.script));
}

/** Whether the registry holds `language` in exactly one script. */
function singleScript(language: string): boolean {
  return REGISTRY_SCRIPTS.get(language)?.size === 1;
}

interface Candidate {
  readonly declared: string;
  readonly max: Maximized;
}

/**
 * The request's CLDR parent locales, nearest first, looked up with its maximized script and region:
 * `pt-AO` → [`pt-PT`]; `en-AU` → [`en-001`]; `zh-MO` (`zh-Hant-MO`) → [`zh-Hant-HK`].
 */
function parentLocales(request: Parsed): string[] {
  const { language, script, region } = request;
  if (region === undefined) return [];
  const parents: string[] = [];
  let tag: string | undefined =
    (script !== undefined ? PARENT_LOCALES[`${language}-${script}-${region}`] : undefined) ??
    PARENT_LOCALES[`${language}-${region}`];
  while (tag !== undefined && !parents.includes(tag)) {
    parents.push(tag);
    tag = PARENT_LOCALES[tag];
  }
  return parents;
}

/** Among candidates matching on language and script: same region, then nearest CLDR parent, then first declared. */
function tieBreak(matches: readonly Candidate[], request: Maximized): Candidate | undefined {
  const sameRegion = matches.find((c) => c.max.region === request.region);
  if (sameRegion !== undefined) return sameRegion;
  for (const parent of parentLocales(request)) {
    const hit = matches.find((c) => c.max.tag === parent);
    if (hit !== undefined) return hit;
  }
  return matches[0];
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
    candidates.push({ declared: tag, max: maximizeDeclared(parsed) });
  }

  for (const tag of requested) {
    const parsed = parse(tag);
    if (parsed === undefined) continue;
    const exactPseudo = pseudo.get(parsed.tag);
    if (exactPseudo !== undefined) return exactPseudo;

    const request = maximize(parsed);
    const sameLanguage = candidates.filter((c) => c.max.language === request.language);
    let matches = sameLanguage.filter(
      (c) => c.max.script === undefined || request.script === undefined || c.max.script === request.script,
    );
    if (matches.length === 0 && !request.explicitScript && singleScript(request.language)) matches = sameLanguage;
    const best = tieBreak(matches, request);
    if (best !== undefined) return best.declared;
  }
  return 'en';
}
