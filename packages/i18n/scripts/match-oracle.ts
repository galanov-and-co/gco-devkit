/**
 * An oracle for the matcher's algorithm (decisions.md PD-75), written apart from `src/registry/match.ts` and
 * reading CLDR's own JSON, and the seeded sample `test/registry/fixtures/match-differential.json` drawn from
 * its sweep.
 *
 * The oracle walks CLDR's parent chain on spellings, as UTS #35 writes it (a `parentLocales` key, else the tag
 * cut), where the matcher looks each step up as a locale; they agree on the whole sweep (results.md "Review
 * cycle 4"). It shares only the tables step 0 names: the registry's aliases (`registryAliases`) and its
 * scripts. It reads CLDR's likely subtags and parents under CLDR's own spelling of a language: CLDR files
 * Kurmanji as `ku` (`ku` = `ku-Latn-TR`), which the registry serves as `kmr`.
 *
 * `node scripts/match-oracle.ts` rewrites the fixture; the differential test reads it and runs the oracle on
 * each sampled row again.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readRegistrySource } from './registry/source.ts';
import { REGISTRY_YAML, readCldrCore, registryAliases } from './registry-build.ts';

/** The step of the algorithm that gave the answer. */
export type Step = '1-region' | '1-chain' | '1-order' | '2-cross' | '3-default';

export interface Answer {
  readonly expected: string;
  readonly step: Step;
}

interface Split {
  readonly lang: string;
  readonly script: string | undefined;
  readonly region: string | undefined;
}

const split = (tag: string): Split => {
  const parts = tag.split('-');
  let i = 1;
  const script = /^[A-Z][a-z]{3}$/.test(parts[i] ?? '') ? parts[i++] : undefined;
  const region = /^(?:[A-Z]{2}|\d{3})$/.test(parts[i] ?? '') ? parts[i] : undefined;
  return { lang: parts[0] ?? tag, script, region };
};

const join = (...parts: readonly (string | undefined)[]): string => parts.filter((p) => p !== undefined).join('-');

export interface Oracle {
  /** The PD-75 answer and the step that gave it; `registryScript: false` leaves step 0's script rule out. */
  answer(requested: readonly string[], declared: readonly string[], registryScript?: boolean): Answer;
  /** The tags the sweep draws from, per single-script registry language whose registry script is its likely one. */
  readonly sweepLanguages: readonly string[];
  /** CLDR's likely subtags and parents, respelled into the registry's languages (`ku` = `ku-Latn-TR` as `kmr`). */
  readonly likely: Readonly<Record<string, string>>;
  readonly parents: Readonly<Record<string, string>>;
  /** Step 0: aliased, given the registry's one script when it has none, and maximized. */
  maximize(tag: string): string;
}

export function createOracle(): Oracle {
  const core = readCldrCore();
  const source = readRegistrySource(readFileSync(REGISTRY_YAML, 'utf8'));
  const aliases = registryAliases(source, core);
  const likely = core.likelySubtags;
  const parents = core.parentLocales;
  /** The language CLDR files a registry language's data under: `ku` for `kmr`, where CLDR has no `kmr` key. */
  const filed = new Map<string, string>();
  const likelyLanguages = new Set(Object.keys(likely).map((k) => split(k).lang));
  const hasLikely = (lang: string): boolean => likelyLanguages.has(lang);
  for (const [from, to] of Object.entries(aliases)) {
    if (/^[a-z]{2,3}$/.test(from) && /^[a-z]{2,3}$/.test(to) && !hasLikely(to) && hasLikely(from)) filed.set(to, from);
  }
  const respell = (tag: string, lang: string | undefined): string =>
    lang === undefined ? tag : [lang, ...tag.split('-').slice(1)].join('-');
  const unfiled = new Map([...filed].map(([registry, cldrLang]) => [cldrLang, registry]));
  /** A tag in CLDR's spelling, and back. */
  const cldr = (tag: string): string => respell(tag, filed.get(split(tag).lang));
  const registry = (tag: string): string => respell(tag, unfiled.get(split(tag).lang));
  const likelyOf = (tag: string): string | undefined => {
    const hit = likely[cldr(tag)];
    return hit === undefined ? undefined : registry(hit);
  };
  const parentFiled = (tag: string): string | undefined => {
    const hit = parents[cldr(tag)];
    return hit === undefined ? undefined : registry(hit);
  };
  const scripts = new Map<string, Set<string>>();
  for (const { code, script } of source.languages) {
    const lang = code.split('-')[0] ?? code;
    scripts.set(lang, (scripts.get(lang) ?? new Set()).add(script));
  }

  const max = (tag: string, registryScript: boolean): string => {
    const s = split(tag);
    let { lang, script, region } = s;
    const alias = aliases[lang];
    if (alias !== undefined) {
      // The tag's own script and region win over the alias value's (CLDR: prs is fa-AF, prs-IR stays IR).
      const a = split(alias);
      lang = a.lang;
      script ??= a.script;
      region ??= a.region;
    }
    const held = scripts.get(lang);
    if (script === undefined && registryScript && held?.size === 1) script = [...held][0];
    for (const key of [
      script !== undefined && region !== undefined ? join(lang, script, region) : undefined,
      region !== undefined ? join(lang, region) : undefined,
      script !== undefined ? join(lang, script) : undefined,
      lang,
    ]) {
      const hit = key === undefined ? undefined : likelyOf(key);
      if (hit !== undefined) {
        const l = split(hit);
        return join(lang, script ?? l.script, region ?? l.region);
      }
    }
    return join(lang, script, region);
  };

  /** UTS #35's chain from a maximized tag, itself excluded: a parentLocales key, else truncation; root ends it. */
  const chain = (start: string, registryScript: boolean): string[] => {
    const out: string[] = [];
    const { lang, region } = split(start);
    const minimal = region === undefined ? undefined : join(lang, region);
    const parentOf = (tag: string): string | undefined => {
      const explicit = parentFiled(tag);
      if (explicit !== undefined) return explicit === 'und' || explicit === 'root' ? undefined : explicit;
      if (tag === start && minimal !== undefined && parentFiled(minimal) !== undefined && max(minimal, registryScript) === start) {
        const p = parentFiled(minimal);
        return p === 'und' || p === 'root' ? undefined : p;
      }
      const cut = tag.lastIndexOf('-');
      return cut === -1 ? undefined : tag.slice(0, cut);
    };
    for (let p = parentOf(start); p !== undefined && !out.includes(p); p = parentOf(p)) out.push(p);
    return out;
  };

  const answer = (requested: readonly string[], declared: readonly string[], registryScript = true): Answer => {
    const cands = declared.map((d) => ({ d, m: max(d, registryScript) }));
    for (const q of requested) {
      const r = max(q, registryScript);
      const rs = split(r);
      const same = cands.filter((c) => split(c.m).lang === rs.lang && split(c.m).script === rs.script);
      const first = same[0];
      if (first === undefined) continue;
      const exact = same.find((c) => c.m === r);
      if (exact !== undefined) return { expected: exact.d, step: '1-region' };
      for (const p of chain(r, registryScript)) {
        const pm = max(p, registryScript);
        const hit = same.find((c) => c.m === pm);
        if (hit !== undefined) return { expected: hit.d, step: '1-chain' };
      }
      return { expected: first.d, step: '1-order' };
    }
    for (const q of requested) {
      const r = max(q, registryScript);
      const lang = split(r).lang;
      for (const p of chain(r, registryScript)) {
        const pm = max(p, registryScript);
        if (split(pm).lang === lang) continue;
        const hit = cands.find((c) => c.m === pm);
        if (hit !== undefined) return { expected: hit.d, step: '2-cross' };
      }
    }
    return { expected: 'en', step: '3-default' };
  };

  const sweepLanguages = [...scripts]
    .filter(([lang, held]) => held.size === 1 && split(likelyOf(lang) ?? lang).script === [...held][0])
    .map(([lang]) => lang);
  /** CLDR's tables in the registry's spelling, for the sweep's regions and pools. */
  const view = (table: Readonly<Record<string, string>>): Record<string, string> =>
    Object.fromEntries(Object.entries(table).map(([k, v]) => [registry(k), registry(v)]));
  return { answer, sweepLanguages, likely: view(likely), parents: view(parents), maximize: (tag) => max(tag, true) };
}

export interface Row {
  readonly requested: readonly string[];
  readonly declared: readonly string[];
  readonly expected: string;
  readonly step: Step;
  /** The answer changes when step 0 leaves out the registry's one script. */
  readonly registryScript: boolean;
}

export interface Fixture {
  readonly seed: number;
  readonly perStep: number;
  readonly perFlag: number;
  readonly size: number;
  readonly cases: number;
  readonly rows: readonly Row[];
}

export const SEED = 20260928;
export const PER_STEP = 60;
export const PER_FLAG = 60;
export const FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'test',
  'registry',
  'fixtures',
  'match-differential.json',
);

/** mulberry32: a small seeded generator, so the sample is the same on every machine. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The sweep: (A) the review's pass-1 sweep, one request against two declared tags per single-script language
 * whose registry script is its likely one, over regions CLDR names for it; (B) the cross-language, ordering,
 * alias and default space, one or two requests against one or two declared tags.
 */
export function* sweep(oracle: Oracle): Generator<readonly [readonly string[], readonly string[]]> {
  const GENERIC = ['US', 'GB', 'DE', 'FR', 'CN', 'IN', 'RU', 'BR', 'CH', 'CA', '001', '150', '419'];
  const entries = Object.entries(oracle.parents);
  for (const lang of oracle.sweepLanguages) {
    const regions = new Set(GENERIC);
    for (const v of Object.values(oracle.likely)) {
      const s = split(v);
      if (s.lang === lang && s.region !== undefined) regions.add(s.region);
    }
    for (const [k, v] of entries) {
      for (const t of [k, v]) {
        const s = split(t);
        if (s.lang === lang && s.region !== undefined) regions.add(s.region);
      }
    }
    const pool = new Set([lang]);
    for (const [k, v] of entries) {
      for (const t of [k, v]) if (split(t).lang === lang && split(t).script === undefined) pool.add(t);
    }
    for (const region of regions) if (region.length === 2 || ['001', '150', '419'].includes(region)) pool.add(`${lang}-${region}`);
    const declared = [...pool].slice(0, 40);
    for (const region of regions) {
      for (const a of declared) for (const b of declared) if (a !== b) yield [[`${lang}-${region}`], [a, b]];
    }
  }
  const R = ['hi-Latn', 'hi-Latn-IN', 'ht', 'ht-HT', 'nn', 'nn-NO', 'no', 'iw', 'ku-TR', 'fr', 'fr-CH', 'hi', 'es', 'en-DE', 'ja', 'az-Arab', 'zh-MO', 'pt-US', 'kk-CN', 'mni'];
  const D = ['en', 'en-IN', 'en-US', 'en-GB', 'en-001', 'fr', 'fr-HT', 'fr-CA', 'fr-FR', 'nb', 'no', 'he', 'kmr', 'hi', 'es', 'zh-TW', 'zh-HK', 'pt-PT', 'pt-BR', 'kk-CN', 'mni-Mtei', 'az-Arab', 'de'];
  const requests = [...R.map((a) => [a]), ...R.flatMap((a) => R.filter((b) => b !== a).map((b) => [a, b]))];
  const declareds = [...D.map((a) => [a]), ...D.flatMap((a) => D.filter((b) => b !== a).map((b) => [a, b]))];
  for (const q of requests) for (const d of declareds) yield [q, d];
}

/** Draw the fixture: per step and for the step-0 script flag, a seeded reservoir sample of the sweep. */
export function draw(oracle: Oracle): Fixture {
  const next = random(SEED);
  const reservoirs = new Map<string, { seen: number; rows: Row[]; size: number }>();
  const offer = (key: string, size: number, row: Row): void => {
    const r = reservoirs.get(key) ?? { seen: 0, rows: [], size };
    reservoirs.set(key, r);
    r.seen += 1;
    if (r.rows.length < size) r.rows.push(row);
    else {
      const j = Math.floor(next() * r.seen);
      if (j < size) r.rows[j] = row;
    }
  };
  let cases = 0;
  for (const [requested, declared] of sweep(oracle)) {
    cases += 1;
    const { expected, step } = oracle.answer(requested, declared);
    const registryScript = oracle.answer(requested, declared, false).expected !== expected;
    const row: Row = { requested, declared, expected, step, registryScript };
    offer(step, PER_STEP, row);
    if (registryScript) offer('registryScript', PER_FLAG, row);
  }
  const rows = [...reservoirs.keys()].sort().flatMap((key) => reservoirs.get(key)?.rows ?? []);
  return { seed: SEED, perStep: PER_STEP, perFlag: PER_FLAG, size: rows.length, cases, rows };
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const fixture = draw(createOracle());
  const rows = fixture.rows.map((row) => `    ${JSON.stringify(row)}`).join(',\n');
  const { seed, perStep, perFlag, size, cases } = fixture;
  // `satisfies` fails the build when `Fixture` gains a required field this pick leaves out.
  const head = { seed, perStep, perFlag, size, cases } satisfies Omit<Fixture, 'rows'>;
  const text = `${JSON.stringify(head, null, 2).replace(/\n}$/, `,\n  "rows": [\n${rows}\n  ]\n}`)}\n`;
  writeFileSync(FIXTURE, text);
  console.log(JSON.stringify(head));
}
