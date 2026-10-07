/**
 * The arms' sample (phase-12-drill.md Design "Arms", "The arms' sample"): a seeded random sample of L23, the drill's
 * Tier 2–3 languages a model translates, stratified by tier (2 or 3) and script group (A: Latin, Cyrillic, Arabic,
 * Japanese; B: every other script, "Pricing"), allocated in proportion to the strata by largest remainder with at
 * least one per stratum. Each stratum's languages, in `languages.yaml` order, are shuffled by one generator seeded
 * from the recorded seed, the strata taken in the order Tier 2 A, Tier 2 B, Tier 3 A, Tier 3 B, so one seed always
 * draws the same tags. The first draw takes 36; each extension takes 18 more, the next languages in each stratum's
 * order by the same allocation, a stratum out of languages passing its share to the next stratum that has some.
 *
 * `pnpm exec tsx drill/arms-sample.ts <seed> <size>` prints the sample of `size` (36, 54, …) as JSON.
 */
import { LANGUAGES } from '@galanov-and-co/i18n/registry';
import { TRANSLITERATED } from '@galanov-and-co/i18n/build';

import { seeded } from './arms.js';

export const GROUP_A = new Set(['Latn', 'Cyrl', 'Arab', 'Jpan']);
export const FIRST = 36;
export const STEP = 18;

export interface Candidate {
  readonly tag: string;
  readonly tier: number;
  readonly script: string;
}

export const STRATA = ['2A', '2B', '3A', '3B'] as const;
export type Stratum = (typeof STRATA)[number];
export const stratumOf = (l: Candidate): Stratum => `${l.tier}${GROUP_A.has(l.script) ? 'A' : 'B'}` as Stratum;

/** L23 as the registry holds it: Tiers 2–3 less the transliterated languages, which no model translates. */
export function l23Candidates(): Candidate[] {
  const derived = new Set(Object.keys(TRANSLITERATED));
  return LANGUAGES.filter((l) => l.tier >= 2 && !derived.has(l.code)).map((l) => ({ tag: l.code, tier: l.tier, script: l.script }));
}

/** `size` split over `counts` by largest remainder, each nonempty stratum at least one; ties go to the earlier stratum. */
export function allocate(size: number, counts: readonly number[]): number[] {
  const total = counts.reduce((n, c) => n + c, 0);
  const exact = counts.map((c) => (size * c) / total);
  const out = exact.map(Math.floor);
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0, left = size - out.reduce((n, v) => n + v, 0); left > 0; k += 1, left -= 1) {
    const i = (order[k % order.length] as readonly [number, number])[1];
    out[i] = (out[i] as number) + 1;
  }
  for (let i = 0; i < out.length; i += 1) {
    if ((out[i] as number) > 0 || (counts[i] as number) === 0) continue;
    const donor = out.indexOf(Math.max(...out));
    out[donor] = (out[donor] as number) - 1;
    out[i] = 1;
  }
  return out;
}

/** Each stratum's languages in the order the seed shuffles them. */
export function strataOrder(seed: number, candidates: readonly Candidate[]): Record<Stratum, string[]> {
  const random = seeded(seed);
  const out = {} as Record<Stratum, string[]>;
  for (const s of STRATA) {
    const tags = candidates.filter((c) => stratumOf(c) === s).map((c) => c.tag);
    for (let i = tags.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [tags[i], tags[j]] = [tags[j] as string, tags[i] as string];
    }
    out[s] = tags;
  }
  return out;
}

/** The sample after `extensions` extensions: the first 36, then 18 at a time; each step's tags in stratum order. */
export function armsSample(seed: number, candidates: readonly Candidate[], extensions = 0): { tags: string[]; steps: string[][] } {
  const order = strataOrder(seed, candidates);
  const counts = STRATA.map((s) => order[s].length);
  const taken = STRATA.map(() => 0);
  const steps: string[][] = [];
  for (let step = 0; step <= extensions; step += 1) {
    const want = allocate(step === 0 ? FIRST : STEP, counts);
    let carry = 0;
    const drawn: string[] = [];
    STRATA.forEach((s, i) => {
      const room = order[s].length - (taken[i] as number);
      const n = Math.min(room, (want[i] as number) + carry);
      carry = (want[i] as number) + carry - n;
      drawn.push(...order[s].slice(taken[i], (taken[i] as number) + n));
      taken[i] = (taken[i] as number) + n;
    });
    for (let i = 0; i < STRATA.length && carry > 0; i += 1) {
      const s = STRATA[i] as Stratum;
      const n = Math.min(order[s].length - (taken[i] as number), carry);
      drawn.push(...order[s].slice(taken[i], (taken[i] as number) + n));
      taken[i] = (taken[i] as number) + n;
      carry -= n;
    }
    steps.push(drawn);
  }
  return { tags: steps.flat(), steps };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [seedText, sizeText] = process.argv.slice(2);
  const seed = Number(seedText);
  const size = Number(sizeText ?? FIRST);
  if (!Number.isInteger(seed) || size < FIRST || (size - FIRST) % STEP !== 0) throw new Error('usage: tsx drill/arms-sample.ts <seed> <36 | 54 | …>');
  const candidates = l23Candidates();
  const { tags, steps } = armsSample(seed, candidates, (size - FIRST) / STEP);
  const strata = Object.fromEntries(STRATA.map((s) => [s, candidates.filter((c) => stratumOf(c) === s).length]));
  process.stdout.write(`${JSON.stringify({ seed, size: tags.length, strata, steps: steps.map((t) => ({ tags: t, byStratum: Object.fromEntries(STRATA.map((s) => [s, t.filter((tag) => stratumOf(candidates.find((c) => c.tag === tag) as Candidate) === s).length])) })), tags }, null, 1)}\n`);
}
