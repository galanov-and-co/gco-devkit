/**
 * The match table: the registry matcher's answers for one shipped set, tabulated at build time so a browser can
 * reproduce `match()` in production mode with the lean matcher (`src/picker/match.ts`) and none of the registry's
 * data.
 *
 * **Why a table can be exhaustive.** `match()` is the first request's pass-1 hit, else the first pass-2 hit, else `en`,
 * and each request's hits depend on that request alone. A request's hits depend on its language as written (before
 * aliasing), and on its script and region only where those appear in the registry, alias, likely-subtags or parent
 * data for that language: any other script or region is only ever compared or cut, so it behaves exactly like the
 * sentinels `Zzzz` and `ZZ`, which appear nowhere in the data. A language outside the data can only match itself, and
 * every declared language is inside it. So the grid of every language, script and region the data names, with the
 * two sentinels, covers every request.
 *
 * **Format.** `declared|entry;entry;…`, the declared tags comma-separated. An entry is the language as written, the
 * bare row's value, its default script (left out for `Latn`, `!` for none) and `,KEY:value` overrides. A row is a
 * request's script: the bare row for none or the default, a script's own row where it differs from the `*` row, which
 * holds every other script. KEY is the row (a script, or `*`), a region in the bare row, or `row-REGION` in another,
 * and a row's `ZZ` key holds every region the row lists no key for. A value is the declared index of the pass-1 hit,
 * `-1 - index` of the pass-2 hit, or empty for no hit. An entry equal to an earlier one is written `language>earlier`;
 * a language with no hit anywhere is left out. The table checks itself with the lean matcher, the sentinels spelled
 * as a script and region the data never names.
 */
import { leanMatch } from '../picker/match.js';
import { LANGUAGE_ALIASES, LIKELY_SUBTAGS, PARENT_LOCALES } from '../registry/data.generated.js';
import { LANGUAGES } from '../registry/languages.js';
import { productionHits } from '../registry/match.js';
import type { RequestHits } from '../registry/match.js';
import { parseSubtags } from '../registry/subtags.js';
import { I18nError } from '../shared/errors.js';

/** The script and region that stand for every one the data does not name. */
export const SENTINEL_SCRIPT = 'Zzzz';
export const SENTINEL_REGION = 'ZZ';
/** A script and region the data never names either, spelled otherwise: a check that the sentinels stand for them. */
export const UNNAMED_SCRIPT = 'Qaaa';
export const UNNAMED_REGION = 'QM';

/** Per language as written, the scripts and regions its requests can turn on. */
export interface MatchDomain {
  readonly scripts: ReadonlyMap<string, ReadonlySet<string>>;
  readonly regions: ReadonlyMap<string, ReadonlySet<string>>;
}

/**
 * Every language, script and region the registry, alias, likely-subtags and parent data name, per language, an alias
 * inheriting its target's. Throws when a sentinel appears in the data, which would break the domain argument.
 */
export function matchDomain(): MatchDomain {
  readOnce ??= readDomain();
  return readOnce;
}

/** Read once per process: the data is generated and never changes while the build runs. */
let readOnce: MatchDomain | undefined;

function readDomain(): MatchDomain {
  const scripts = new Map<string, Set<string>>();
  const regions = new Map<string, Set<string>>();
  const setOf = (map: Map<string, Set<string>>, language: string): Set<string> => {
    const set = map.get(language) ?? new Set<string>();
    map.set(language, set);
    return set;
  };
  const add = (tag: string): void => {
    const subtags = parseSubtags(tag);
    if (subtags === undefined) return;
    const languageScripts = setOf(scripts, subtags.language);
    const languageRegions = setOf(regions, subtags.language);
    if (subtags.script !== undefined) languageScripts.add(subtags.script);
    if (subtags.region !== undefined) languageRegions.add(subtags.region);
  };
  const tags = [
    ...Object.keys(LIKELY_SUBTAGS),
    ...Object.values(LIKELY_SUBTAGS),
    ...Object.keys(PARENT_LOCALES),
    ...Object.values(PARENT_LOCALES),
    ...Object.keys(LANGUAGE_ALIASES),
    ...Object.values(LANGUAGE_ALIASES),
    ...LANGUAGES.map((language) => language.code),
  ];
  for (const tag of tags) add(tag);
  for (const language of LANGUAGES) add(`${language.code.split('-')[0] ?? ''}-${language.script}`);
  // An alias inherits its target's scripts and regions, until nothing changes.
  for (let changed = true; changed; ) {
    changed = false;
    for (const [alias, value] of Object.entries(LANGUAGE_ALIASES)) {
      const target = parseSubtags(value)?.language;
      if (target === undefined) continue;
      for (const [map, from] of [
        [scripts, scripts.get(target)],
        [regions, regions.get(target)],
      ] as const) {
        const to = setOf(map, alias);
        for (const item of from ?? []) {
          if (!to.has(item)) {
            to.add(item);
            changed = true;
          }
        }
      }
    }
  }
  const all = new Set([...scripts.values(), ...regions.values()].flatMap((set) => [...set]));
  const named = [SENTINEL_SCRIPT, SENTINEL_REGION, UNNAMED_SCRIPT, UNNAMED_REGION].filter((code) => all.has(code));
  if (named.length > 0) {
    throw new I18nError(`The registry data names ${named.join(', ')}, which the match table reads as unnamed`);
  }
  return { scripts, regions };
}

/** Every request the domain distinguishes: each language bare, with each script, region and both, sentinels included. */
export function matchGrid(domain: MatchDomain = matchDomain()): string[] {
  const grid: string[] = [];
  for (const [language, scripts] of domain.scripts) {
    for (const script of [undefined, ...scripts, SENTINEL_SCRIPT]) {
      for (const region of [undefined, ...(domain.regions.get(language) ?? []), SENTINEL_REGION]) {
        grid.push([language, script, region].filter((part) => part !== undefined).join('-'));
      }
    }
  }
  return grid;
}

type Value = number | null;

/** One language's entry while it is built: the bare row's value under `''`, every other key as the format names it. */
interface Draft {
  readonly values: Map<string, Value>;
  readonly script: string | undefined;
}

/** A row's key for a region: the bare row's is the region alone. */
const keyOf = (row: string, region: string): string => (row === '' ? region : `${row}-${region}`);

/** One language's entry: each row its value, `ZZ` where any other region differs, and each region that differs from that. */
function entryFor(language: string, domain: MatchDomain, value: (tag: string) => Value): Draft | undefined {
  const scripts = [...(domain.scripts.get(language) ?? [])];
  const regions = [...(domain.regions.get(language) ?? [])];
  const at = (script?: string, region?: string): Value =>
    value([language, script, region].filter((part) => part !== undefined).join('-'));
  const rowOf = (script?: string): Value[] => [at(script), at(script, SENTINEL_REGION), ...regions.map((r) => at(script, r))];
  const same = (a: Value[], b: Value[]): boolean => a.every((v, i) => v === b[i]);
  const empty = (row: Value[]): boolean => row.every((v) => v === null);
  const bare = rowOf();
  const any = rowOf(SENTINEL_SCRIPT);
  if (empty(bare) && empty(any) && scripts.every((script) => empty(rowOf(script)))) return undefined;

  const values = new Map<string, Value>();
  const put = (row: string, script?: string): void => {
    const own = at(script);
    const otherRegion = at(script, SENTINEL_REGION);
    values.set(row, own);
    if (otherRegion !== own) values.set(keyOf(row, SENTINEL_REGION), otherRegion);
    for (const region of regions) {
      const v = at(script, region);
      if (v !== otherRegion) values.set(keyOf(row, region), v);
    }
  };
  // The default script: the one whose row is the bare row, so a request may name it or not.
  const script = scripts.find((s) => same(rowOf(s), bare));
  put('');
  if (!empty(any)) put('*', SENTINEL_SCRIPT);
  for (const s of scripts) {
    const row = rowOf(s);
    if (s !== script && !same(row, empty(any) ? row.map(() => null) : any)) put(s, s);
  }
  return { values, script };
}

function encode(entry: Draft): string {
  const show = (v: Value): string => (v === null ? '' : String(v));
  const script = entry.script === undefined ? '!' : entry.script === 'Latn' ? '' : entry.script;
  const overrides = [...entry.values].filter(([key]) => key !== '').map(([key, v]) => `,${key}:${show(v)}`);
  return show(entry.values.get('') ?? null) + script + overrides.join('');
}

const REGISTRY_CODES = new Set(LANGUAGES.map((language) => language.code));

/**
 * The match table for a production shipped set, in declared order: the string the lean matcher reads.
 *
 * @param declared - registry codes as the registry spells them; a pseudo-locale or any other tag throws.
 */
export function writeMatchTable(declared: readonly string[]): string {
  const outside = declared.filter((tag) => !REGISTRY_CODES.has(tag));
  if (outside.length > 0) {
    throw new I18nError(`A match table declares registry languages only, never ${outside.map((t) => `"${t}"`).join(', ')}`);
  }
  const index = new Map(declared.map((tag, i) => [tag, i]));
  const hits = productionHits(declared);
  const value = (tag: string): Value => {
    const { same, across }: RequestHits = hits(tag);
    if (same !== undefined) return index.get(same) ?? null;
    return across === undefined ? null : -1 - (index.get(across) ?? 0);
  };
  const domain = matchDomain();
  const seen = new Map<string, string>();
  const entries: string[] = [];
  for (const language of domain.scripts.keys()) {
    const entry = entryFor(language, domain, value);
    if (entry === undefined) continue;
    const body = encode(entry);
    const earlier = seen.get(body);
    if (earlier === undefined) {
      seen.set(body, language);
      entries.push(language + body);
    } else {
      entries.push(`${language}>${earlier}`);
    }
  }
  const table = `${declared.join(',')}|${entries.join(';')}`;
  // The lean matcher must read every request as match() answers it, a script or region the data never names included.
  const answer = (v: Value): string | undefined => (v === null ? undefined : declared[v < 0 ? -1 - v : v]);
  for (const tag of matchGrid(domain)) {
    const unnamed = tag.replace(`-${SENTINEL_SCRIPT}`, `-${UNNAMED_SCRIPT}`).replace(new RegExp(`-${SENTINEL_REGION}$`), `-${UNNAMED_REGION}`);
    for (const request of new Set([tag, unnamed])) {
      if (leanMatch([request], table) !== answer(value(request))) {
        throw new I18nError(`The match table cannot hold ${request}`);
      }
    }
  }
  return table;
}
