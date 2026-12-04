/**
 * Reading `registry/languages.yaml`: parse, then validate every field.
 *
 * The generator refuses a source it cannot account for rather than emitting a
 * module with a hole in it. An unknown key is refused as well as a missing one:
 * a misspelt optional key (`formatlocale:`) would otherwise read as "declares
 * none" and ship a language without its proxy.
 *
 * Build-time only. Runtime entry points import the generated modules, never
 * this file, and never parse YAML.
 */

import { parse } from 'yaml';

import { CAPABILITY_SETS, DATA_SETS, ENGINES } from '../../src/registry/sets.ts';
import type { CapabilitySet, DataSet, Engine } from '../../src/registry/sets.ts';
import { formatLocaleRefusals } from './format-resolve.ts';

export { CAPABILITY_SETS, DATA_SETS, ENGINES };
export type { CapabilitySet, DataSet, Engine };

export interface SourceLanguage {
  readonly code: string;
  readonly name: string;
  readonly nativeName: string;
  readonly tier: 0 | 1 | 2 | 3;
  readonly script: string;
  readonly direction: 'ltr' | 'rtl';
  readonly plurals: 'cldr' | 'other';
  readonly formatLocale: string | undefined;
  readonly cldr: Readonly<Record<DataSet, boolean>>;
  readonly capabilities: Readonly<Record<Engine, Readonly<Record<CapabilitySet, boolean>>>>;
  readonly glotlid: string;
  /** `glotlid_accepted`: the labels the drill accepted from native text; undefined until it measures them. */
  readonly glotlidAccepted: readonly string[] | undefined;
  readonly lid: 'on' | 'off';
}

export interface SourcePseudo {
  readonly code: string;
  readonly source: string;
  readonly script: string;
  readonly direction: 'ltr' | 'rtl';
}

export interface SourceExcluded {
  readonly code: string;
  readonly name: string;
  readonly ruled: string;
}

/** One engine build the capabilities were measured on. */
export interface SourceProbedEngine {
  readonly engine: Engine;
  readonly build: string;
  readonly measured: string;
}

export interface RegistrySource {
  readonly languages: readonly SourceLanguage[];
  readonly pseudo: readonly SourcePseudo[];
  readonly excluded: readonly SourceExcluded[];
  readonly probed: readonly SourceProbedEngine[];
}

/** The source failed validation; `problems` lists every one found, not only the first. */
export class RegistrySourceError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`registry/languages.yaml is invalid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'RegistrySourceError';
    this.problems = problems;
  }
}

const LANGUAGE_KEYS = new Set([
  'code',
  'name',
  'native_name',
  'tier',
  'script',
  'direction',
  'plurals',
  'format_locale',
  'cldr',
  'capabilities',
  'glotlid',
  'glotlid_accepted',
  'lid',
  // Research notes carried from the snapshot; not emitted.
  'reach',
  'translation_confidence',
  'summary',
  'variant_note',
]);
const PSEUDO_KEYS = new Set(['code', 'source', 'script', 'direction']);
const EXCLUDED_KEYS = new Set(['code', 'name', 'reason', 'evidence', 'ruled']);
const PROBED_KEYS = new Set(['engine', 'build', 'measured']);
const TOP_KEYS = new Set(['meta', 'languages', 'pseudo', 'excluded', 'probed']);

/** A registry code: a language subtag with an optional script, or a region for `pt-PT`. */
const CODE = /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2})?$/;
const PSEUDO_CODE = /^[a-z]{2}-X[A-Z]$/;
const SCRIPT = /^[A-Z][a-z]{3}$/;
const GLOTLID = /^[a-z]{3}_[A-Z][a-z]{3}$/;
const RULED = /^(?:\d{4}-\d{2}-\d{2}|pre-\d{4}-\d{2}-\d{2})$/;

type Problems = string[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unknownKeys(where: string, record: Record<string, unknown>, allowed: Set<string>, problems: Problems): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) problems.push(`${where}: unknown key "${key}"`);
  }
}

function text(where: string, record: Record<string, unknown>, key: string, problems: Problems): string {
  const value = record[key];
  if (typeof value !== 'string' || value.length === 0) {
    problems.push(`${where}: "${key}" must be a non-empty string`);
    return '';
  }
  return value;
}

function oneOf<T extends string>(
  where: string,
  record: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  problems: Problems,
): T {
  const value = record[key];
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    problems.push(`${where}: "${key}" must be one of ${allowed.join(', ')}, got ${JSON.stringify(value)}`);
    return allowed[0]!;
  }
  return value as T;
}

function flags<K extends string>(
  where: string,
  value: unknown,
  keys: readonly K[],
  problems: Problems,
): Record<K, boolean> {
  const out = {} as Record<K, boolean>;
  if (!isRecord(value)) {
    problems.push(`${where}: must be a map of ${keys.join(', ')} to true or false`);
    for (const key of keys) out[key] = false;
    return out;
  }
  unknownKeys(where, value, new Set<string>(keys), problems);
  for (const key of keys) {
    const flag = value[key];
    if (typeof flag !== 'boolean') problems.push(`${where}.${key}: must be true or false`);
    out[key] = flag === true;
  }
  return out;
}

/** `glotlid_accepted`: absent, or a list of distinct GlotLID labels; never on a `lid: off` language. */
function acceptedLabels(where: string, value: unknown, problems: Problems): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && GLOTLID.test(v))) {
    problems.push(`${where}: "glotlid_accepted" must be a non-empty list of labels like xxx_Scrp`);
    return undefined;
  }
  if (new Set(value).size !== value.length) problems.push(`${where}: "glotlid_accepted" lists a label twice`);
  return value as string[];
}

/** Whether `tag` is a well-formed BCP 47 tag. */
function wellFormed(tag: string): boolean {
  try {
    Intl.getCanonicalLocales(tag);
    return true;
  } catch {
    return false;
  }
}

/** The keys of `tag`'s `-u-` extension: its two-character subtags after the `u` singleton, up to the next singleton. */
function unicodeKeys(tag: string): string[] {
  const subtags = tag.toLowerCase().split('-');
  const start = subtags.indexOf('u');
  if (start === -1) return [];
  const keys: string[] = [];
  for (const subtag of subtags.slice(start + 1)) {
    if (subtag.length === 1) break;
    if (subtag.length === 2) keys.push(subtag);
  }
  return keys;
}

function readLanguage(raw: unknown, index: number, problems: Problems): SourceLanguage | undefined {
  if (!isRecord(raw)) {
    problems.push(`languages[${index}]: must be a map`);
    return undefined;
  }
  const code = typeof raw['code'] === 'string' ? raw['code'] : `#${index}`;
  const where = `languages.${code}`;
  unknownKeys(where, raw, LANGUAGE_KEYS, problems);
  if (!CODE.test(code)) problems.push(`${where}: "code" must look like ll, lll, ll-Scrp or ll-RR`);
  const tier = raw['tier'];
  if (tier !== 0 && tier !== 1 && tier !== 2 && tier !== 3) problems.push(`${where}: "tier" must be 0, 1, 2 or 3`);
  const script = text(where, raw, 'script', problems);
  if (script !== '' && !SCRIPT.test(script)) problems.push(`${where}: "script" must be an ISO 15924 code`);
  const glotlid = text(where, raw, 'glotlid', problems);
  if (glotlid !== '' && !GLOTLID.test(glotlid)) problems.push(`${where}: "glotlid" must look like xxx_Scrp`);
  const glotlidAccepted = acceptedLabels(where, raw['glotlid_accepted'], problems);
  // Language-ID never reads a `lid: off` language's labels, so the drill writes them only for `lid: on` (decisions.md PD-125).
  if (glotlidAccepted !== undefined && raw['lid'] === 'off') problems.push(`${where}: "glotlid_accepted" is written only where "lid" is on`);

  const cldr = flags(`${where}.cldr`, raw['cldr'], DATA_SETS, problems);
  const capabilitiesRaw = raw['capabilities'];
  const capabilities = {} as Record<Engine, Record<CapabilitySet, boolean>>;
  if (!isRecord(capabilitiesRaw)) {
    problems.push(`${where}.capabilities: must be a map of ${ENGINES.join(', ')}`);
  } else {
    unknownKeys(`${where}.capabilities`, capabilitiesRaw, new Set<string>(ENGINES), problems);
  }
  for (const engine of ENGINES) {
    capabilities[engine] = flags(
      `${where}.capabilities.${engine}`,
      isRecord(capabilitiesRaw) ? capabilitiesRaw[engine] : undefined,
      CAPABILITY_SETS,
      problems,
    );
  }

  let formatLocale: string | undefined;
  if (raw['format_locale'] !== undefined) {
    formatLocale = text(where, raw, 'format_locale', problems);
    // A formatting target, not a market tag (decision 78): any BCP 47 tag, whose only Unicode extension key is `nu`.
    if (!wellFormed(formatLocale)) problems.push(`${where}: "format_locale" must be a BCP 47 tag`);
    else if (unicodeKeys(formatLocale).some((key) => key !== 'nu')) problems.push(`${where}: "format_locale" may carry no -u- key but nu`);
  }

  return {
    code,
    name: text(where, raw, 'name', problems),
    nativeName: text(where, raw, 'native_name', problems),
    tier: tier as SourceLanguage['tier'],
    script,
    direction: oneOf(where, raw, 'direction', ['ltr', 'rtl'], problems),
    plurals: oneOf(where, raw, 'plurals', ['cldr', 'other'], problems),
    formatLocale,
    cldr,
    capabilities,
    glotlid,
    glotlidAccepted,
    lid: oneOf(where, raw, 'lid', ['on', 'off'], problems),
  };
}

function readList<T>(
  document: Record<string, unknown>,
  key: string,
  read: (raw: unknown, index: number, problems: Problems) => T | undefined,
  problems: Problems,
): T[] {
  const list = document[key];
  if (!Array.isArray(list)) {
    problems.push(`"${key}" must be a list`);
    return [];
  }
  return list.flatMap((raw: unknown, index) => {
    const item = read(raw, index, problems);
    return item === undefined ? [] : [item];
  });
}

/**
 * Parse and validate the registry source. Cross-entry rules checked here are
 * structural: unique codes, no excluded code among the languages, a pseudo
 * entry's source and every `format_locale` naming a registry language, one
 * `probed` row per engine, and `plurals: other` wherever `cldr.plural` is
 * false. Whether each language resolves every data set (a `format_locale`
 * where CLDR lacks one, with the proxy's own data there) is the registry
 * test's question, not the generator's.
 */
export function readRegistrySource(yamlText: string): RegistrySource {
  const problems: Problems = [];
  const document: unknown = parse(yamlText);
  if (!isRecord(document)) throw new RegistrySourceError(['the document must be a map']);
  unknownKeys('document', document, TOP_KEYS, problems);

  const languages = readList(document, 'languages', readLanguage, problems);

  const pseudo = readList(
    document,
    'pseudo',
    (raw, index, p) => {
      if (!isRecord(raw)) {
        p.push(`pseudo[${index}]: must be a map`);
        return undefined;
      }
      const code = typeof raw['code'] === 'string' ? raw['code'] : `#${index}`;
      const where = `pseudo.${code}`;
      unknownKeys(where, raw, PSEUDO_KEYS, p);
      if (!PSEUDO_CODE.test(code)) p.push(`${where}: "code" must be a pseudo-locale tag such as en-XA`);
      return {
        code,
        source: text(where, raw, 'source', p),
        script: text(where, raw, 'script', p),
        direction: oneOf(where, raw, 'direction', ['ltr', 'rtl'], p),
      };
    },
    problems,
  );

  const excluded = readList(
    document,
    'excluded',
    (raw, index, p) => {
      if (!isRecord(raw)) {
        p.push(`excluded[${index}]: must be a map`);
        return undefined;
      }
      const code = typeof raw['code'] === 'string' ? raw['code'] : `#${index}`;
      const where = `excluded.${code}`;
      unknownKeys(where, raw, EXCLUDED_KEYS, p);
      text(where, raw, 'reason', p);
      text(where, raw, 'evidence', p);
      const ruled = text(where, raw, 'ruled', p);
      if (ruled !== '' && !RULED.test(ruled)) p.push(`${where}: "ruled" must be YYYY-MM-DD or pre-YYYY-MM-DD`);
      return { code, name: text(where, raw, 'name', p), ruled };
    },
    problems,
  );

  const probed = readList(
    document,
    'probed',
    (raw, index, p) => {
      if (!isRecord(raw)) {
        p.push(`probed[${index}]: must be a map`);
        return undefined;
      }
      const where = `probed[${index}]`;
      unknownKeys(where, raw, PROBED_KEYS, p);
      return {
        engine: oneOf(where, raw, 'engine', ENGINES, p),
        build: text(where, raw, 'build', p),
        measured: text(where, raw, 'measured', p),
      };
    },
    problems,
  );

  const codes = new Map<string, SourceLanguage>();
  for (const language of languages) {
    if (codes.has(language.code)) problems.push(`languages.${language.code}: duplicate code`);
    codes.set(language.code, language);
  }
  for (const entry of excluded) {
    if (codes.has(entry.code)) problems.push(`excluded.${entry.code}: also listed under languages`);
  }
  for (const entry of pseudo) {
    if (!codes.has(entry.source)) problems.push(`pseudo.${entry.code}: source "${entry.source}" is not a registry language`);
  }
  for (const engine of ENGINES) {
    const count = probed.filter((row) => row.engine === engine).length;
    if (count !== 1) problems.push(`probed: engine ${engine} must appear exactly once, found ${count}`);
  }
  for (const language of languages) {
    const where = `languages.${language.code}`;
    if (!language.cldr.plural && language.plurals !== 'other') {
      problems.push(`${where}: cldr.plural is false, so "plurals" must be other`);
    }
    if (language.formatLocale !== undefined && !codes.has(language.formatLocale)) {
      const refusals = formatLocaleRefusals(language.formatLocale);
      if (refusals.length > 0) {
        problems.push(
          `${where}: format_locale "${language.formatLocale}" is not a registry language, and the pinned FormatJS does not resolve it exactly (${refusals.join('; ')})`,
        );
      }
    }
  }

  if (problems.length > 0) throw new RegistrySourceError(problems);
  return { languages, pseudo, excluded, probed };
}
