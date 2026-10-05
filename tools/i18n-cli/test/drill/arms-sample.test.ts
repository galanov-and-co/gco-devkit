/**
 * The arms' sampler (phase-12-drill.md Design "The arms' sample", Q2): over the registry's L23 it draws the same
 * tags twice for one seed and different tags for another, takes 14, 2, 16 and 4 from the four strata, every
 * stratum at least one, and an extension of 18 adds the next tags of each stratum's order, none already drawn. The
 * drill drew 12, 2, 19 and 3 from strata of 47, 7, 73 and 12, before PD-133 excluded 25 languages from the registry.
 */
import { describe, expect, it } from 'vitest';

import { allocate, armsSample, l23Candidates, strataOrder, stratumOf, STRATA } from '../../drill/arms-sample.js';
import type { Candidate } from '../../drill/arms-sample.js';

const candidates = l23Candidates();
const SEED = 2020618208;
const byStratum = (tags: readonly string[]): number[] => STRATA.map((s) => tags.filter((t) => stratumOf(candidates.find((c) => c.tag === t) as Candidate) === s).length);

describe('arms sample', () => {
  it('reads L23 from the registry, less the transliterated languages', () => {
    const tags = candidates.map((c) => c.tag);
    expect(tags).not.toContain('sr-Latn');
    expect(tags).not.toContain('uz-Cyrl');
    expect(candidates.every((c) => c.tier >= 2)).toBe(true);
    expect(STRATA.map((s) => candidates.filter((c) => stratumOf(c) === s).length)).toEqual([44, 7, 52, 11]);
  });

  it('draws the same tags twice for one seed, different tags for another', () => {
    const a = armsSample(SEED, candidates).tags;
    expect(armsSample(SEED, candidates).tags).toEqual(a);
    expect(armsSample(SEED + 1, candidates).tags).not.toEqual(a);
    expect(new Set(a).size).toBe(36);
  });

  it('takes 14, 2, 16 and 4 from the four strata', () => {
    expect(byStratum(armsSample(SEED, candidates).tags)).toEqual([14, 2, 16, 4]);
    expect(allocate(36, [44, 7, 52, 11])).toEqual([14, 2, 16, 4]);
    expect(allocate(36, [47, 7, 73, 12])).toEqual([12, 2, 19, 3]);
  });

  it('gives every nonempty stratum at least one', () => {
    expect(allocate(36, [200, 1, 200, 1])).toEqual([17, 1, 17, 1]);
    expect(allocate(5, [0, 3, 3, 0])).toEqual([0, 3, 2, 0]);
  });

  it('extends by 18: the next tags of each stratum, none already drawn', () => {
    const order = strataOrder(SEED, candidates);
    const { steps, tags } = armsSample(SEED, candidates, 1);
    const [first, second] = steps as [string[], string[]];
    expect(first).toEqual(armsSample(SEED, candidates).tags);
    expect(second).toHaveLength(18);
    expect(second.filter((t) => first.includes(t))).toEqual([]);
    expect(new Set(tags).size).toBe(54);
    const taken = byStratum(first);
    const added = byStratum(second);
    STRATA.forEach((s, i) => expect(second.filter((t) => order[s].includes(t))).toEqual(order[s].slice(taken[i], (taken[i] as number) + (added[i] as number))));
  });

  it('passes a stratum out of languages its share, and runs out at all of L23', () => {
    const small: Candidate[] = [
      ...Array.from({ length: 30 }, (_, i) => ({ tag: `a${i}`, tier: 2, script: 'Latn' })),
      { tag: 'b0', tier: 2, script: 'Deva' },
      ...Array.from({ length: 30 }, (_, i) => ({ tag: `c${i}`, tier: 3, script: 'Latn' })),
      { tag: 'd0', tier: 3, script: 'Ethi' },
    ];
    const { steps, tags } = armsSample(7, small, 1);
    expect(steps.map((s) => s.length)).toEqual([36, 18]);
    expect(new Set(tags).size).toBe(54);
    expect(armsSample(7, small, 2).tags).toHaveLength(62);
  });
});
