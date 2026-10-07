/**
 * The quality checks' bars (phase-12-drill.md Design "Quality checks", Q2 "Q2 quality checks"): a fixture that clears
 * every limb reads kept, and one fixture per limb, failing only that limb, reads not kept naming it.
 */
import { describe, expect, it } from 'vitest';

import {
  arm2Bar,
  arm3Bar,
  binomialUpper,
  cutoffC,
  errorReportBar,
  evaluate,
  mcnemarExact,
  mState,
  plantsBar,
  quantile,
  spearman,
  spearmanBrown,
  wilson,
} from '../../drill/bars.js';
import type { BarInput, LanguageData, PlantResult, UnitScore, Verdict } from '../../drill/bars.js';
import { ARM_BASE, arms, COSTS, errorBase, input, L23, l23Tag, language, limb, LOW, N, ORDER, OUTLIERS, plantBase, plantSet, quiet, reportedPlantSet, tagOf, units, whole } from './bar-fixtures.js';
import type { ArmSpec, Flags } from './bar-fixtures.js';

// --- statistics

describe('statistics', () => {
  it('ranks ties by their average and reads a constant side as undefined', () => {
    expect(spearman([1, 2, 3, 4], [1, 2, 3, 4])).toBeCloseTo(1);
    expect(spearman([1, 2, 3, 4], [4, 3, 2, 1])).toBeCloseTo(-1);
    expect(spearman([1, 2, 2, 3], [1, 2, 3, 4])).toBeCloseTo(0.9487, 4);
    expect(spearman([1, 1, 1], [1, 2, 3])).toBeUndefined();
    expect(spearmanBrown(0.5)).toBeCloseTo(2 / 3);
  });

  it('interpolates quartiles (type 7), floors C at 5', () => {
    expect(quantile([1, 2, 3, 4], 0.25)).toBeCloseTo(1.75);
    expect(quantile([1, 2, 3, 4], 0.75)).toBeCloseTo(3.25);
    expect(cutoffC([0, 0, 0, 0, 7])).toBe(5);
    expect(cutoffC([1, 2, 3, 4])).toBeCloseTo(3.25 + 1.5 * 1.5);
  });

  it('bounds by Wilson as PD-122 reads it: 0.0861 at 6 of 33, 0.1068 at 7', () => {
    expect(wilson(6, 33).lower).toBeCloseTo(0.0861, 4);
    expect(wilson(7, 33).lower).toBeCloseTo(0.1068, 4);
    expect(wilson(0, 20).upper).toBeCloseTo(0.1611, 4);
  });

  it('tests exactly: McNemar two-sided, binomial upper tail', () => {
    expect(mcnemarExact(9, 0)).toBeCloseTo(2 * 0.5 ** 9);
    expect(mcnemarExact(20, 10)).toBeGreaterThan(0.05);
    expect(mcnemarExact(0, 0)).toBe(1);
    expect(binomialUpper(0, 10, 0.3)).toBeCloseTo(1);
    expect(binomialUpper(10, 10, 0.5)).toBeCloseTo(0.5 ** 10);
  });
});

// --- error reports

describe('error reports', () => {
  it('a fixture clearing every limb reads kept', () => {
    const v = errorReportBar(input(errorBase()));
    expect(v.failed).toEqual([]);
    expect(v.kept).toBe(true);
    expect(limb(v, '(c)').figures['separated']).toEqual([tagOf(5), tagOf(20), tagOf(40)]);
  });

  it('(a) fails alone when the halves are uncorrelated', () => {
    const langs = errorBase().map((l, i) => (OUTLIERS.has(i) ? l : { ...l, units: units(i % 10, (i * 3 + 4) % 10) }));
    const v = errorReportBar(input(langs));
    expect(v.failed).toEqual(['(a) reliable']);
    expect(limb(v, '(a)').figures['corrected'] as number).toBeLessThan(0.6);
  });

  it('(a) fails alone when one half scores every language equal (an undefined correlation)', () => {
    const langs = errorBase().map((l, i) => ({ ...l, units: units(4, OUTLIERS.has(i) ? 56 : 2 * (i % 10)) }));
    const v = errorReportBar(input(langs));
    expect(limb(v, '(a)').figures['halves']).toBeNull();
    expect(v.failed).toEqual(['(a) reliable']);
  });

  it('(a) is corrected by Spearman–Brown: halves at 0.5 read 0.67 and hold', () => {
    // 15 languages: 12 whose even half is a permutation at Σd² = 280 of the odd half's ranks, then 3 outliers.
    const perm = [12, 1, 2, 9, 8, 6, 11, 5, 3, 4, 10, 7];
    const langs = Array.from({ length: 15 }, (_, i) =>
      language(i + 4, { tag: tagOf(i), units: i < 12 ? units(i + 1, perm[i] as number) : units(100 + i, 100 + i), disputeRate: ((i * 7) % 11) / 100, lidRate: ((i * 5) % 13) / 100 }),
    );
    const v = errorReportBar(input(langs));
    expect(limb(v, '(a)').figures['halves'] as number).toBeCloseTo(0.5);
    expect(limb(v, '(a)').figures['corrected'] as number).toBeCloseTo(2 / 3);
    expect(v.failed).toEqual([]);
  });

  it('(b) fails alone when the score equals the dispute rate', () => {
    const langs = errorBase().map((l) => ({ ...l, disputeRate: 5 * ((l.units[0] as UnitScore).points + (l.units[1] as UnitScore).points) }));
    expect(errorReportBar(input(langs)).failed).toEqual(['(b) not redundant']);
  });

  it('(a) leaves out a language with an empty half rather than scoring that half 0', () => {
    const langs = errorBase().map((l, i) => (i === 7 ? { ...l, units: units(9, 9).slice(0, 1) } : l));
    const v = errorReportBar(input(langs));
    expect(limb(v, '(a)').figures).toMatchObject({ languages: N - 1, halves: 1 });
    expect(v.failed).toEqual([]);
  });

  it('(b) fails alone when the score ranks in reverse of the dispute rate (rho about -0.9)', () => {
    const score = (l: LanguageData): number => 5 * ((l.units[0] as UnitScore).points + (l.units[1] as UnitScore).points);
    const langs = errorBase().map((l, i) => ({ ...l, disputeRate: (400 - score(l) + 4 * ((i * 7) % 11)) / 1000 }));
    const v = errorReportBar(input(langs));
    expect(limb(v, '(b)').figures['withDisputeRate']).toBeCloseTo(-0.916, 3);
    expect(v.failed).toEqual(['(b) not redundant']);
  });

  it('(b) fails alone when the score equals the language-ID failure rate over L23', () => {
    const langs = errorBase().map((l) => ({ ...l, lidRate: l.tier >= 2 ? 5 * ((l.units[0] as UnitScore).points + (l.units[1] as UnitScore).points) : null }));
    expect(errorReportBar(input(langs)).failed).toEqual(['(b) not redundant']);
  });

  it('(b) passes an undefined correlation', () => {
    const langs = errorBase().map((l) => ({ ...l, lidRate: l.tier >= 2 ? 0.02 : null }));
    const v = errorReportBar(input(langs));
    expect(limb(v, '(b)').figures['withLidRate']).toBeNull();
    expect(v.failed).toEqual([]);
  });

  it('(b) passes an undefined correlation with the dispute rate too', () => {
    const langs = errorBase().map((l) => ({ ...l, disputeRate: 0.02 }));
    const v = errorReportBar(input(langs));
    expect(limb(v, '(b)').figures['withDisputeRate']).toBeNull();
    expect(v.failed).toEqual([]);
  });

  it('(c) fails alone at Q3 = IQR = 0, where the floor of 5 holds C up', () => {
    const langs = errorBase().map((l, i) => ({ ...l, units: OUTLIERS.has(i) ? units(0.7, 0.7) : units(0, 0) }));
    const v = errorReportBar(input(langs));
    expect(limb(v, '(c)').figures['cutoff']).toBe(5);
    expect(v.failed).toEqual(['(c) separates']);
  });

  it('(c) fails alone when the outliers sit over C but under C + 5', () => {
    const c = limb(errorReportBar(input(errorBase())), '(c)').figures['cutoff'] as number;
    const p = (c + 2.5) / 10;
    const langs = errorBase().map((l, i) => (OUTLIERS.has(i) ? { ...l, units: units(p, p) } : l));
    const v = errorReportBar(input(langs));
    expect(limb(v, '(c)').figures['cutoff']).toBeCloseTo(c);
    expect(v.failed).toEqual(['(c) separates']);
  });

  it('(c) counts only languages the existing signals pass', () => {
    const langs = errorBase().map((l, i) => (i === 40 ? { ...l, passesSignals: false } : l));
    expect(errorReportBar(input(langs)).failed).toEqual(['(c) separates']);
  });

  it('(d) fails alone with span lists at 30% of first-review output', () => {
    const v = errorReportBar(input(errorBase(), { costs: { ...COSTS, errorReports: { spanTokens: 30, firstReviewTokens: 100 } } }));
    expect(v.failed).toEqual(['(d) cost']);
  });
});

// --- plants

describe('plants', () => {
  it('a fixture clearing every limb reads kept, under either catch definition', () => {
    expect(plantsBar(input(plantBase()), true).failed).toEqual([]);
    expect(plantsBar(input(plantBase()), false).failed).toEqual([]);
  });

  it('(a) fails alone with 8% of L23 at 17 judged, a cannot batch among them', () => {
    const v = plantsBar(input(plantBase((j) => (LOW.has(j) ? plantSet(0, 0) : j === 0 || j === 2 ? plantSet(6 + (j % 5), 6 + (j % 5), { unjudged: 3 }) : j === 3 || j === 4 ? reportedPlantSet(6 + (j % 5), 6 + (j % 5), 3) : plantSet(6 + (j % 5), 6 + (j % 5))))), true);
    expect(limb(v, '(a)').figures['withAtLeast18Judged']).toBe(46);
    expect(v.failed).toEqual(['(a) measurable']);
  });

  it('(b) fails alone when plants 1–10 catch at one rate in every language', () => {
    const v = plantsBar(input(plantBase((j) => plantSet(8, LOW.has(j) ? 0 : 6 + (j % 5)))), true);
    expect(limb(v, '(b)').figures['halves']).toBeNull();
    expect(v.failed).toEqual(['(b) stable']);
  });

  it('(c) fails alone when every Wilson upper bound sits above the pooled rate', () => {
    const v = plantsBar(input(plantBase((j) => plantSet(7 + (j % 3), 7 + (j % 3)))), true);
    expect(limb(v, '(c)').figures['belowPooled']).toEqual([]);
    expect(v.failed).toEqual(['(c) ranks']);
  });

  it('(d) fails alone with plants at 25% of translate output', () => {
    const v = plantsBar(input(plantBase(), { costs: { ...COSTS, plants: { plantTokens: 25, translateTokens: 100 } } }), true);
    expect(v.failed).toEqual(['(d) cost']);
  });

  it('catches only as major spans read kept with error reports kept, not kept with them removed', () => {
    const pick = (j: number): PlantResult[] => (LOW.has(j) ? plantSet(0, 0) : plantSet(6 + (j % 5), 6 + (j % 5), { byCorrection: false }));
    expect(plantsBar(input(plantBase(pick)), true).kept).toBe(true);
    expect(plantsBar(input(plantBase(pick)), false).kept).toBe(false);
  });
});

// --- M

describe('M and the extension', () => {
  /** L23 of 60 (or `l23`): language 0 misses 6, the next `ones` miss one each. */
  const mInput = (ones: number, l23 = 60): BarInput => arms({ l23, sample: Math.min(36, l23), missed: (j) => (j === 0 ? 6 : j <= ones ? 1 : 0), outcome: () => ({}) });

  it('M of 35 with one language holding 6 is 29 less that share: the sample extends to 54 before any verdict', () => {
    const i = mInput(29);
    const m = mState(i, true, i.arms.sample);
    expect(m).toMatchObject({ state: 'extend', m: 35, mLessTop: 29, sample: 36 });
    const v = evaluate(i, { withEffect: true });
    expect(v.arm2).toBeUndefined();
    expect(v.arm3).toBeUndefined();
  });

  it('M of 36 with the same share reads no extension', () => {
    const i = mInput(30);
    expect(mState(i, true, i.arms.sample)).toMatchObject({ state: 'judge', m: 36, mLessTop: 30 });
  });

  it('the same shortfall with the sample at all of L23 leaves both arms off', () => {
    const i = mInput(29, 36);
    expect(mState(i, true, i.arms.sample)).toMatchObject({ state: 'unmeasurable', mLessTop: 29, sample: 36, l23: 36 });
    const v = evaluate(i, { withEffect: true });
    expect(v.arm2).toBeUndefined();
    expect(v.arm3).toBeUndefined();
  });
});

// --- arm 2

describe('arm 2', () => {
  const bar = (spec: Partial<ArmSpec>, order = ORDER, withEffect = false): Verdict => arm2Bar(arms({ ...ARM_BASE, ...spec }), true, order, withEffect);

  it('a fixture clearing every limb reads kept, with its qualification effect', () => {
    expect(bar({}, ORDER, true).failed).toEqual([]);
    expect(bar({}, ORDER, true).limbs).toHaveLength(4);
  });

  it('(a) fails alone at 9 points over the control', () => {
    const missed = (j: number): number => (j < 28 ? 3 : j < 36 ? 2 : 0);
    const v = bar({ missed, outcome: (j, k) => ({ arm2: k === 0 && j < 9 }) });
    expect(limb(v, '(a)').figures['all']).toMatchObject({ m: 100, difference: 0.09 });
    expect(v.failed).toEqual(['(a) catches what the reviewer missed']);
  });

  it('(a) fails alone at 10 points with McNemar p above 0.05', () => {
    const missed = (j: number): number => (j < 28 ? 3 : j < 36 ? 2 : 0);
    const outcome = (j: number, k: number): Partial<Flags> => (j === 0 && k < 2 ? { control: true } : k === 0 && j >= 1 && j <= 8 ? { control: true } : k === 0 && j >= 9 && j <= 28 ? { arm2: true } : {});
    const v = bar({ missed, outcome });
    const figures = limb(v, '(a)').figures as { all: { difference: number; p: number }; withoutTop: { p: number }; topContributor: string };
    expect(figures.all.difference).toBe(0.1);
    expect(figures.all.p).toBeGreaterThan(0.05);
    expect(figures.topContributor).toBe(l23Tag(0));
    expect(figures.withoutTop.p).toBeLessThan(0.05);
    expect(v.failed).toEqual(['(a) catches what the reviewer missed']);
  });

  it('(a) fails alone when a pass on all of M rests on its top contributor', () => {
    const missed = (j: number): number => (j === 0 ? 20 : j <= 10 ? 3 : j < 36 ? 2 : 0);
    const outcome = (j: number, k: number): Partial<Flags> => (j === 0 ? { arm2: true } : k === 0 && j <= 5 ? { arm2: true } : k === 0 && j <= 10 ? { control: true } : {});
    const v = bar({ missed, outcome });
    const figures = limb(v, '(a)').figures as { all: { m: number; difference: number; p: number }; withoutTop: { difference: number } };
    expect(figures.all).toMatchObject({ m: 100, difference: 0.2 });
    expect(figures.all.p).toBeLessThan(0.05);
    expect(figures.withoutTop.difference).toBe(0);
    expect(v.failed).toEqual(['(a) catches what the reviewer missed']);
  });

  it('(a) drops the earlier of two tied top contributors: it fails, and with the order swapped it holds', () => {
    const missed = (j: number): number => (j <= 1 ? 15 : j <= 3 ? 3 : j < 36 ? 2 : 0);
    const outcome = (j: number, k: number): Partial<Flags> =>
      j === 0 ? { arm2: true } : j === 1 ? (k < 8 ? { arm2: true } : { control: true }) : k === 0 && j <= 4 ? { arm2: true } : k === 0 && j <= 7 ? { control: true } : {};
    const v = bar({ missed, outcome });
    expect(limb(v, '(a)').figures['topContributor']).toBe(l23Tag(0));
    expect(v.failed).toEqual(['(a) catches what the reviewer missed']);
    const swapped = [l23Tag(1), l23Tag(0), ...ORDER.filter((t) => t !== l23Tag(0) && t !== l23Tag(1))];
    const w = bar({ missed, outcome }, swapped);
    expect(limb(w, '(a)').figures['topContributor']).toBe(l23Tag(1));
    expect(w.failed).toEqual([]);
  });

  it('(b) fails alone for an arm flagging every decoy', () => {
    const v = bar({ decoy: (_j, d) => ({ arm2: true, control: d === 0, arm3: d === 0 }) });
    expect(limb(v, '(b)').figures).toMatchObject({ arm2: 1, control: 0.1 });
    expect(v.failed).toEqual(['(b) false flags']);
  });

  it('(c) fails alone with added output at 70%', () => {
    expect(bar({ costs: { arm2: { addedPerByte: 70, translateReviewPerByte: 100 } } }).failed).toEqual(['(c) cost']);
  });

  it('(d) fails alone with 6% of L23 newly failed', () => {
    const effect = { arm2: { ...quiet(), newlyFailed: [l23Tag(0), l23Tag(1), l23Tag(2)] } };
    expect(bar({ effect }, ORDER, true).failed).toEqual(['(d) qualification effect']);
  });

  it('(d) fails alone with 6% of L23 at 7 of 33 still flagged, and holds at 6 of 33', () => {
    const at = (still: number) => ({ arm2: quiet(L23, Object.fromEntries([0, 1, 2].map((j) => [l23Tag(j), { still, of: 33 }]))) });
    expect(bar({ effect: at(7) }, ORDER, true).failed).toEqual(['(d) qualification effect']);
    expect(bar({ effect: at(6) }, ORDER, true).failed).toEqual([]);
  });

  it('(d) fails alone when no qualification effect was measured for the arm', () => {
    const v = bar({ effect: {} }, ORDER, true);
    expect(v.failed).toEqual(['(d) qualification effect']);
    expect(limb(v, '(d)').figures).toEqual({ run: false });
  });
});

// --- arm 3

describe('arm 3', () => {
  const bar = (spec: Partial<ArmSpec>, withEffect = false): Verdict => arm3Bar(arms({ ...ARM_BASE, ...spec }), true, ORDER, withEffect);

  it('a fixture clearing every limb reads kept, with its qualification effect', () => {
    expect(bar({}, true).failed).toEqual([]);
  });

  it('(a) fails alone for a random-score stand-in catching M near its decoy rate', () => {
    const v = bar({ outcome: (_j, _k, g) => ({ arm3: g % 10 === 0 }) });
    expect(v.failed).toEqual(['(a) catches what the reviewer missed']);
  });

  it('(a) fails alone under 20%, though 10 points over the decoys at p below 0.05', () => {
    const v = bar({ outcome: (_j, _k, g) => ({ arm3: g % 6 === 0 }), decoy: (j, d) => ({ arm3: d === 0 && j % 2 === 0 }) });
    const figures = limb(v, '(a)').figures as { all: { catchRate: number; decoyRate: number; p: number }; withoutTop: { catchRate: number; p: number } };
    expect(figures.all.catchRate).toBeCloseTo(18 / 108);
    expect(figures.all.decoyRate).toBeCloseTo(0.05);
    expect(figures.all.p).toBeLessThan(0.05);
    expect(v.failed).toEqual(['(a) catches what the reviewer missed']);
  });

  it('(a) fails alone under 10 points over the decoys, though at 20% and p below 0.05', () => {
    const v = bar({ outcome: (j, k) => ({ arm3: k === 0 && j < 26 }), decoy: (j, d) => ({ arm3: d === 0 || (d === 1 && j % 2 === 0) }) });
    const figures = limb(v, '(a)').figures as { all: { catchRate: number; decoyRate: number; p: number }; withoutTop: { catchRate: number; p: number } };
    expect(figures.all.catchRate).toBeCloseTo(26 / 108);
    expect(figures.all.decoyRate).toBeCloseTo(0.15);
    expect(figures.all.p).toBeLessThan(0.05);
    expect(figures.withoutTop.catchRate).toBeGreaterThanOrEqual(0.2);
    expect(figures.withoutTop.p).toBeLessThan(0.05);
    expect(v.failed).toEqual(['(a) catches what the reviewer missed']);
  });

  it('(a) fails alone at over 20% with binomial p above 0.05, though the drop holds', () => {
    // 30 of M, 7 caught; the top contributor's 10 decoys all flagged, 32 more of 350.
    const v = bar({
      missed: (j) => (j < 30 ? 1 : 0),
      outcome: (j) => ({ arm3: j < 7 }),
      decoy: (j, d) => ({ arm3: j === 0 || (j <= 32 && d === 0) }),
    });
    const figures = limb(v, '(a)').figures as { all: { catchRate: number; p: number }; withoutTop: { p: number } };
    expect(figures.all.catchRate).toBeGreaterThanOrEqual(0.2);
    expect(figures.all.p).toBeGreaterThan(0.05);
    expect(figures.withoutTop.p).toBeLessThan(0.05);
    expect(v.failed).toEqual(['(a) catches what the reviewer missed']);
  });

  it('(a) fails alone when a pass on all of M rests on its top contributor, its plants and decoys', () => {
    const missed = (j: number): number => (j === 0 ? 20 : j <= 10 ? 3 : j < 36 ? 2 : 0);
    const v = bar({ missed, outcome: (j, k) => ({ arm3: j === 0 || (k === 0 && j <= 10) }) });
    const figures = limb(v, '(a)').figures as { all: { catchRate: number; p: number }; withoutTop: { catchRate: number } };
    expect(figures.all.catchRate).toBeCloseTo(0.3);
    expect(figures.withoutTop.catchRate).toBeCloseTo(0.125);
    expect(v.failed).toEqual(['(a) catches what the reviewer missed']);
  });

  it('(b) fails alone for a probe where no variant loads', () => {
    expect(bar({ costs: { arm3: { ranAsRequired: false, templateWallMinutes: 10 } } }).failed).toEqual(['(b) runs as PD-86 requires']);
  });

  it('(c) fails alone at 25 minutes', () => {
    expect(bar({ costs: { arm3: { ranAsRequired: true, templateWallMinutes: 25 } } }).failed).toEqual(['(c) cost']);
  });

  it("(d) fails alone on arm 2's two fixtures", () => {
    expect(bar({ effect: { arm3: { ...quiet(), newlyFailed: [l23Tag(0), l23Tag(1), l23Tag(2)] } } }, true).failed).toEqual(['(d) qualification effect']);
    const at = (still: number) => ({ arm3: quiet(L23, Object.fromEntries([0, 1, 2].map((j) => [l23Tag(j), { still, of: 33 }]))) });
    expect(bar({ effect: at(7) }, true).failed).toEqual(['(d) qualification effect']);
    expect(bar({ effect: at(6) }, true).failed).toEqual([]);
  });
});

// --- the whole run

describe('evaluate', () => {

  it('keeps every check that clears its bar, the arms with their qualification effect', () => {
    const v = evaluate(whole(), { withEffect: true });
    expect([v.errorReports.failed, v.plants.failed, v.arm2?.failed, v.arm3?.failed]).toEqual([[], [], [], []]);
    expect(v.m.state).toBe('judge');
    expect(v.arm2?.limbs).toHaveLength(4);
  });

  it('judges no effect for an arm that fails a limb of (a)–(c)', () => {
    const v = evaluate(whole({ costs: { arm2: { addedPerByte: 70, translateReviewPerByte: 100 } } }), { withEffect: true });
    expect(v.arm2?.failed).toEqual(['(c) cost']);
    expect(v.arm2?.limbs).toHaveLength(3);
    expect(v.arm3?.limbs).toHaveLength(4);
  });

  it('judges plants and M on corrections alone once error reports are removed', () => {
    const i = whole();
    const v = evaluate({ ...i, costs: { ...i.costs, errorReports: { spanTokens: 30, firstReviewTokens: 100 } } }, { withEffect: false });
    expect(v.errorReports.kept).toBe(false);
    const spansOnly = { ...i, costs: { ...i.costs, errorReports: { spanTokens: 30, firstReviewTokens: 100 } }, languages: i.languages.map((l) => ({ ...l, plants: l.plants.map((p) => ({ ...p, caughtByCorrection: false })) })) };
    const w = evaluate(spansOnly, { withEffect: false });
    expect(w.plants.kept).toBe(false);
    expect(w.m.m).toBeGreaterThan(v.m.m);
  });
});
