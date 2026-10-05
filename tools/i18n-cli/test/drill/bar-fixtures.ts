/** The bars' fixtures (phase-12-drill.md Q2 "Q2 quality checks"), shared by the bar evaluator's and step 5's tests. */
import type { ArmItemResult, BarInput, Costs, EffectResult, LanguageData, PlantResult, UnitScore, Verdict } from '../../drill/bars.js';
import { plantsOf } from '../../drill/evidence.js';
import { RETRY_ROW } from '../../src/translate/route.js';

/** Ten units of ten words; odd-numbered units carry `odd` points, even-numbered `even`. Score: 5 × (odd + even). */
export const units = (odd: number, even: number): UnitScore[] => Array.from({ length: 10 }, (_, k) => ({ index: k + 1, words: 10, points: k % 2 === 0 ? odd : even }));

/** Twenty plants: the first `first` of 1–10 and the first `second` of 11–20 caught; the last `unjudged` not judged. */
export const plantSet = (first: number, second: number, o: { unjudged?: number; byCorrection?: boolean } = {}): PlantResult[] =>
  Array.from({ length: 20 }, (_, k) => {
    const position = k + 1;
    const caught = position <= 10 ? position <= first : position - 10 <= second;
    return { position, id: `p${position}`, judged: position <= 20 - (o.unjudged ?? 0), caught, caughtByCorrection: caught && (o.byCorrection ?? true) };
  });

/**
 * `plantSet(first, second)` read from a quality report through the evidence builder, the last `cannot` plants in a
 * second batch whose review answered with span lists but whose every key the lock shows retried onto the retry row (a
 * `cannot` batch): those are not judged.
 */
export function reportedPlantSet(first: number, second: number, cannot: number): PlantResult[] {
  const set = plantSet(first, second);
  const plant = (p: PlantResult) => ({ type: 'plant', language: 'x', key: `p.${p.position}`, id: p.id, translation: 't', characters: 1, caught: p.caught, caughtByCorrection: p.caughtByCorrection });
  const batch = (plants: PlantResult[], key: string) => [
    { type: 'call', kind: 'translate', language: 'x' },
    { type: 'call', kind: 'review', language: 'x' },
    ...plants.map(plant),
    { type: 'item', language: 'x', key, words: 1, spans: [] },
  ];
  const report = [...batch(set.slice(0, 20 - cannot), 'k.first'), ...batch(set.slice(20 - cannot), 'k.cannot')];
  const retried = { source: 's', value: 'v', kind: 'model' as const, translator: { row: RETRY_ROW, provider: 'claude', model: 'fable' } };
  return plantsOf(report, 'x', set, { entries: { x: { 'k.cannot': retried } }, languages: {} });
}

export const tagOf = (i: number): string => `l${String(i).padStart(2, '0')}`;
/** 4 Tier 1 languages, then 25 Tier 2 and 25 Tier 3: L1 is 54 languages, L23 50. */
export const tierOf = (i: number): number => (i < 4 ? 1 : i < 29 ? 2 : 3);
export const N = 54;
export const L23 = 50;
/** L23's j-th language. */
export const l23Tag = (j: number): string => tagOf(j + 4);

export const COSTS: Costs = {
  errorReports: { spanTokens: 10, firstReviewTokens: 100 },
  plants: { plantTokens: 10, translateTokens: 100 },
  arm2: { addedPerByte: 45, translateReviewPerByte: 100 },
  arm3: { ranAsRequired: true, templateWallMinutes: 10 },
};

export const OUTLIERS = new Set([5, 20, 40]);

/** Error reports' base: scores 10 × (i mod 10), three outliers at 300, halves equal, disputes and language-ID scrambled. */
export function language(i: number, over: Partial<LanguageData> = {}): LanguageData {
  const p = OUTLIERS.has(i) ? 30 : i % 10;
  return {
    tag: tagOf(i),
    tier: tierOf(i),
    units: units(p, p),
    disputeRate: ((i * 7) % 11) / 100,
    lidRate: tierOf(i) >= 2 ? ((i * 5) % 13) / 100 : null,
    passesSignals: true,
    plants: plantSet(10, 10),
    ...over,
  };
}

export const input = (languages: LanguageData[], over: Partial<BarInput> = {}): BarInput => ({ languages, arms: { sample: [], items: {} }, costs: COSTS, ...over });
export const errorBase = (): LanguageData[] => Array.from({ length: N }, (_, i) => language(i));
export const limb = (v: Verdict, name: string) => v.limbs.find((l) => l.limb.startsWith(name)) as Verdict['limbs'][number];

/** Plants' base: L23 language j catches 6 + (j mod 5) in each half; j = 1, 15, 30 catch none. */
export const LOW = new Set([1, 15, 30]);
export const plantBase = (pick: (j: number) => PlantResult[] = (j) => (LOW.has(j) ? plantSet(0, 0) : plantSet(6 + (j % 5), 6 + (j % 5)))): LanguageData[] =>
  Array.from({ length: N }, (_, i) => language(i, { plants: i < 4 ? [] : pick(i - 4) }));

// --- arms

export interface Flags {
  arm2: boolean;
  control: boolean;
  arm3: boolean;
}
export const NONE: Flags = { arm2: false, control: false, arm3: false };

export interface ArmSpec {
  /** Missed plants of L23 language j (the last `missed` positions); unsampled languages miss none unless given. */
  missed: (j: number) => number;
  /** Flags on L23 language j's k-th missed plant; `g` counts M's plants in sample order. */
  outcome: (j: number, k: number, g: number) => Partial<Flags>;
  /** Flags on L23 language j's decoy d of 10. */
  decoy?: (j: number, d: number) => Partial<Flags>;
  sample?: number;
  costs?: Partial<Costs>;
  effect?: BarInput['effect'];
  /** L23's size; L1 adds 4 Tier 1 languages. */
  l23?: number;
}

export function arms(spec: ArmSpec): BarInput {
  const l23 = spec.l23 ?? L23;
  const sampleSize = spec.sample ?? 36;
  const languages: LanguageData[] = Array.from({ length: 4 + l23 }, (_, i) => {
    if (i < 4) return language(i, { plants: [] });
    const m = spec.missed(i - 4);
    return language(i, { tier: i - 4 < l23 / 2 ? 2 : 3, plants: Array.from({ length: 20 }, (_, k) => ({ position: k + 1, id: `p${k + 1}`, judged: true, caught: k < 20 - m, caughtByCorrection: k < 20 - m })) });
  });
  const sample = Array.from({ length: sampleSize }, (_, j) => l23Tag(j));
  const items: Record<string, ArmItemResult[]> = {};
  let g = 0;
  sample.forEach((tag, j) => {
    const m = spec.missed(j);
    const plants = Array.from({ length: m }, (_, k) => ({ source: 'plant' as const, id: `p${20 - m + k + 1}`, ...NONE, ...spec.outcome(j, k, g++) }));
    const decoys = Array.from({ length: 10 }, (_, d) => ({ source: 'decoy' as const, id: `d${d}`, ...NONE, ...(spec.decoy ?? ((_j, dd) => (dd === 0 ? { arm2: true, control: true, arm3: true } : {})))(j, d) }));
    items[tag] = [...plants, ...decoys];
  });
  return { languages, arms: { sample, items }, costs: { ...COSTS, ...spec.costs }, effect: spec.effect ?? { arm2: quiet(l23), arm3: quiet(l23) } };
}

/** Nothing newly failed; every L23 language at 2 of 33 units still flagged. */
export const quiet = (l23 = L23, over: Record<string, { still: number; of: number }> = {}): EffectResult => ({
  newlyFailed: [],
  stillFlagged: { ...Object.fromEntries(Array.from({ length: l23 }, (_, j) => [l23Tag(j), { still: 2, of: 33 }])), ...over },
});

/** Arms' base: each sampled language misses 3; arm 2 catches the first two, the control the first, arm 3 the first. */
export const ARM_BASE: ArmSpec = { missed: (j) => (j < 36 ? 3 : 0), outcome: (_j, k) => ({ arm2: k < 2, control: k === 0, arm3: k === 0 }) };
export const ORDER = Array.from({ length: 4 + L23 }, (_, i) => tagOf(i));

/**
 * Error reports' and arms' bases together. Odd-numbered sampled languages miss one more plant in each half (in M,
 * caught by no arm), so the halves vary together; three unsampled languages catch none, so the plants rank.
 */
export const whole = (spec: Partial<ArmSpec> = {}): BarInput => {
  const base = arms({ ...ARM_BASE, ...spec });
  const languages = base.languages.map((l, i) =>
    i < 4 ? l : i < 4 + 36 ? { ...l, plants: plantSet(10 - ((i - 4) % 2), 7 - ((i - 4) % 2)) } : { ...l, plants: [44, 45, 46].includes(i) ? plantSet(0, 0) : plantSet(6 + (i % 5), 6 + (i % 5)) },
  );
  return { ...base, languages };
};
