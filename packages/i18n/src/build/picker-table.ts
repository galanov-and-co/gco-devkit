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
 * **Format.** `declared|entry;entry;…`, the declared tags comma-separated. An entry is the language as written, its
 * value for a bare request, its default script (left out for `Latn`, `!` for none) and `,KEY:value` overrides, where
 * KEY is a script, a region, `Script-REGION`, or `*` for any script not listed. A value is the declared index of the
 * pass-1 hit, `-1 - index` of the pass-2 hit, or empty for no hit. An entry equal to an earlier one is written
 * `language>earlier`. A language with no hit anywhere is left out. The lean matcher looks up `Script-REGION`, then
 * drops the default script, then the script (else `*`, else no hit), else the region, else the bare value.
 */
import { LANGUAGE_ALIASES, LIKELY_SUBTAGS, PARENT_LOCALES } from '../registry/data.generated.js';
import { LANGUAGES } from '../registry/languages.js';
import { productionHits } from '../registry/match.js';
import type { RequestHits } from '../registry/match.js';
import { parseSubtags } from '../registry/subtags.js';
import { I18nError } from '../shared/errors.js';

/** The script and region that stand for every one the data does not name. */
export const SENTINEL_SCRIPT = 'Zzzz';
export const SENTINEL_REGION = 'ZZ';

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
  const all = [...scripts.values(), ...regions.values()].flatMap((set) => [...set]);
  if (all.includes(SENTINEL_SCRIPT) || all.includes(SENTINEL_REGION)) {
    throw new I18nError(`The registry data names ${SENTINEL_SCRIPT} or ${SENTINEL_REGION}, the match table's sentinels`);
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

/** One language's entry while it is built: the value for a bare request under `''`, overrides under their keys. */
interface Draft {
  readonly values: Map<string, Value>;
  script: string | undefined;
}

/** The lean matcher's lookup, on a draft (the same order as `src/picker/match.ts`). */
function lookup(entry: Draft, script: string | undefined, region: string | undefined): Value {
  const { values } = entry;
  const both = script !== undefined && region !== undefined ? `${script}-${region}` : undefined;
  if (both !== undefined && values.has(both)) return values.get(both) ?? null;
  const own = script === entry.script ? undefined : script;
  // `has`, never `??`: an override may hold an explicit null, which must not fall through to `*`.
  if (own !== undefined) return (values.has(own) ? values.get(own) : values.get('*')) ?? null;
  return (region !== undefined && values.has(region) ? values.get(region) : values.get('')) ?? null;
}

/** One language's entry: the fewest keys whose lookups give `value` for every cell of its grid. */
function entryFor(language: string, domain: MatchDomain, value: (tag: string) => Value): Draft | undefined {
  const scripts = [...(domain.scripts.get(language) ?? [])];
  const regions = [...(domain.regions.get(language) ?? []), SENTINEL_REGION];
  const at = (script?: string, region?: string): Value =>
    value([language, script, region].filter((part) => part !== undefined).join('-'));
  const cells: [string | undefined, string | undefined, Value][] = [];
  for (const script of [undefined, ...scripts, SENTINEL_SCRIPT]) {
    for (const region of [undefined, ...regions]) cells.push([script, region, at(script, region)]);
  }
  if (cells.every(([, , v]) => v === null)) return undefined;

  const bare = at();
  const entry: Draft = { values: new Map([['', bare]]), script: undefined };
  for (const region of regions) {
    const v = at(undefined, region);
    if (v !== bare) entry.values.set(region, v);
  }
  // The default script: the one whose every cell equals the same cell without a script.
  entry.script = scripts.find((script) =>
    cells.filter(([s]) => s === script).every(([, region, v]) => v === at(undefined, region)),
  );
  const any = at(SENTINEL_SCRIPT);
  if (any !== null) entry.values.set('*', any);
  for (const script of scripts) {
    if (script === entry.script) continue;
    const v = at(script);
    if (v !== (entry.values.get('*') ?? null)) entry.values.set(script, v);
  }
  for (const [script, region, v] of cells) {
    if (script !== undefined && region !== undefined && lookup(entry, script, region) !== v) {
      entry.values.set(`${script}-${region}`, v);
    }
  }
  for (const [script, region, v] of cells) {
    if (lookup(entry, script, region) !== v) {
      throw new I18nError(`The match table cannot hold ${[language, script, region].filter(Boolean).join('-')}`);
    }
  }
  return entry;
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
  return `${declared.join(',')}|${entries.join(';')}`;
}
