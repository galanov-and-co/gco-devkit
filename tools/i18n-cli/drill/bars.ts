/**
 * The quality checks' bars (phase-12-drill.md Design "Quality checks", "Bars, written before any measurement"; results.md
 * Phase 12 step 12 holds them verbatim). Each check is judged limb by limb over the drill's data; a check is kept only
 * if every limb holds, and the verdict names each limb that failed. The bars are evaluated in the plan's order: error
 * reports first, since their verdict fixes the catch definition the plants and M use; then the plants; then M and each
 * arm.
 *
 * Nothing here calls a model or reads a file: `drill/evidence.ts` builds a `BarInput` from the quality reports, the
 * locks and the arms' records, and `drill/step5.ts` runs the bar run before the qualification effect.
 *
 * Choices the bars leave open, fixed here so a run is deterministic:
 * - Ranks are average ranks over ties; Spearman's rho is Pearson's correlation of the ranks.
 * - Quartiles interpolate linearly between closest ranks (Hyndman and Fan's type 7, numpy's default).
 * - McNemar's exact test is two-sided: twice the binomial(b + c, 1/2) tail at min(b, c), capped at 1.
 * - Arm 3's binomial test is one-sided: P(X ≥ catches) for X ~ binomial(|M|, decoy rate).
 * - A plant is judged when its first-pass batch was reviewed and was not `cannot`: `drill/evidence.ts` `plantsOf`.
 */

/** One sample unit's first review, as the quality report records it. */
export interface UnitScore {
  /** 1-based position in the sample's catalog order: odd and even halves split on it. */
  readonly index: number;
  readonly words: number;
  /** Severity-weighted points of its first-review spans (minor 1, major 5, critical 10). */
  readonly points: number;
}

/** One plant's first review. */
export interface PlantResult {
  /** 1-based position in the pool: plants 1–10 against 11–20. */
  readonly position: number;
  readonly id: string;
  readonly judged: boolean;
  /** A correction or a `major` or `critical` span. */
  readonly caught: boolean;
  /** A correction alone. */
  readonly caughtByCorrection: boolean;
}

/** One language's drill data. */
export interface LanguageData {
  readonly tag: string;
  readonly tier: number;
  /** Error reports' first-review units (Tiers 1–3). */
  readonly units: readonly UnitScore[];
  /** Disputed keys after the option-C retry over keys run. */
  readonly disputeRate: number;
  /** Language-ID failures over keys labelled, Tiers 2–3 with `lid: on`; null where none is measured. */
  readonly lidRate: number | null;
  /** Under the qualification threshold and no `cannot`: the existing signals pass it. */
  readonly passesSignals: boolean;
  /** Tiers 2–3. */
  readonly plants: readonly PlantResult[];
}

/** One arm item's outcome, a plant or a decoy, in a sampled language. */
export interface ArmItemResult {
  readonly source: 'plant' | 'decoy';
  /** The plant's pool id or the decoy's sample key. */
  readonly id: string;
  /** Arm 2 flagged it (a correction). */
  readonly arm2: boolean;
  /** The control flagged it. */
  readonly control: boolean;
  /** Arm 3 scored it worse than the cutoff; undefined when arm 3 did not score it. */
  readonly arm3?: boolean;
}

/** An arm's qualification effect over L23. */
export interface EffectResult {
  /** Languages the arm's still-flagged units newly put over the threshold. */
  readonly newlyFailed: readonly string[];
  /** Per language: units still flagged after the retry, of its sentence-length units. */
  readonly stillFlagged: Readonly<Record<string, { readonly still: number; readonly of: number }>>;
}

export interface Costs {
  /** Error reports (d): over Tier 1–3 first-review calls, the span lists' output tokens and the calls' output tokens. */
  readonly errorReports: { readonly spanTokens: number; readonly firstReviewTokens: number };
  /** Plants (d): at 3 plants per language and step 10's key count, the plants' tokens and a Tier 2–3 language's translate output. */
  readonly plants: { readonly plantTokens: number; readonly translateTokens: number };
  /**
   * Arm 2 (c): its back-translation and the review's added output, and the Tier 2–3 translate and review output, each
   * per English byte: the arms judge sentence-length items, longer than the average key, so a per-key ratio would
   * read their length as cost ("Pricing" prices by byte).
   */
  readonly arm2: { readonly addedPerByte: number; readonly translateReviewPerByte: number };
  /** Arm 3 (b) and (c). */
  readonly arm3: { readonly ranAsRequired: boolean; readonly templateWallMinutes: number };
}

export interface BarInput {
  /** Every drill language with a tier, in `languages.yaml` order (the tie-break order). */
  readonly languages: readonly LanguageData[];
  /** The arms' sample, sampled and extended so far, and each item's outcomes. */
  readonly arms: { readonly sample: readonly string[]; readonly items: Readonly<Record<string, readonly ArmItemResult[]>> };
  readonly costs: Costs;
  readonly effect?: { readonly arm2?: EffectResult; readonly arm3?: EffectResult };
}

export interface Limb {
  readonly limb: string;
  readonly holds: boolean;
  readonly figures: Readonly<Record<string, unknown>>;
}

export interface Verdict {
  readonly check: 'error-reports' | 'plants' | 'arm2' | 'arm3';
  readonly kept: boolean;
  readonly failed: readonly string[];
  readonly limbs: readonly Limb[];
}

const verdict = (check: Verdict['check'], limbs: readonly Limb[]): Verdict => ({ check, kept: limbs.every((l) => l.holds), failed: limbs.filter((l) => !l.holds).map((l) => l.limb), limbs });

// --- statistics

/** Average ranks, 1-based. */
export function ranks(values: readonly number[]): number[] {
  const order = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(values.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && (order[j + 1] as readonly [number, number])[0] === (order[i] as readonly [number, number])[0]) j += 1;
    for (let k = i; k <= j; k += 1) out[(order[k] as readonly [number, number])[1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return out;
}

const constant = (values: readonly number[]): boolean => values.every((v) => v === values[0]);

/** Spearman's rho; undefined when either side is constant or has under two values. */
export function spearman(x: readonly number[], y: readonly number[]): number | undefined {
  if (x.length !== y.length) throw new Error('spearman: unequal lengths');
  if (x.length < 2 || constant(x) || constant(y)) return undefined;
  const rx = ranks(x);
  const ry = ranks(y);
  const mean = (r: readonly number[]): number => r.reduce((n, v) => n + v, 0) / r.length;
  const mx = mean(rx);
  const my = mean(ry);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < rx.length; i += 1) {
    const dx = (rx[i] as number) - mx;
    const dy = (ry[i] as number) - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return sxy / Math.sqrt(sxx * syy);
}

/** Spearman–Brown: the reliability of a test twice the length of the halves correlated at `r`. */
export const spearmanBrown = (r: number): number => (2 * r) / (1 + r);

/** The `q` quantile, linear between closest ranks (type 7). */
export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) throw new Error('quantile of nothing');
  const sorted = [...values].sort((a, b) => a - b);
  const at = q * (sorted.length - 1);
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return (sorted[low] as number) + ((sorted[high] as number) - (sorted[low] as number)) * (at - low);
}

const Z95 = 1.959963984540054;

/** The 95% Wilson score interval of `k` of `n`. */
export function wilson(k: number, n: number): { lower: number; upper: number } {
  if (n === 0) return { lower: 0, upper: 1 };
  const p = k / n;
  const z2 = Z95 * Z95;
  const centre = p + z2 / (2 * n);
  const margin = Z95 * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return { lower: (centre - margin) / (1 + z2 / n), upper: (centre + margin) / (1 + z2 / n) };
}

const logChoose = (n: number, k: number): number => {
  let s = 0;
  for (let i = 1; i <= k; i += 1) s += Math.log(n - k + i) - Math.log(i);
  return s;
};

/** P(X = k) for X ~ binomial(n, p). */
export function binomialPmf(k: number, n: number, p: number): number {
  if (p === 0) return k === 0 ? 1 : 0;
  if (p === 1) return k === n ? 1 : 0;
  return Math.exp(logChoose(n, k) + k * Math.log(p) + (n - k) * Math.log(1 - p));
}

/** P(X ≥ k) for X ~ binomial(n, p). */
export function binomialUpper(k: number, n: number, p: number): number {
  let s = 0;
  for (let i = Math.max(0, k); i <= n; i += 1) s += binomialPmf(i, n, p);
  return Math.min(1, s);
}

/** McNemar's exact two-sided p over `b` and `c` discordant pairs. */
export function mcnemarExact(b: number, c: number): number {
  const n = b + c;
  if (n === 0) return 1;
  let tail = 0;
  for (let i = 0; i <= Math.min(b, c); i += 1) tail += binomialPmf(i, n, 0.5);
  return Math.min(1, 2 * tail);
}

// --- error reports

/** Points per 100 English words over `units`; undefined when they hold no words. */
export const scoreOf = (units: readonly UnitScore[]): number | undefined => {
  const words = units.reduce((n, u) => n + u.words, 0);
  return words === 0 ? undefined : (100 * units.reduce((n, u) => n + u.points, 0)) / words;
};

const l1 = (input: BarInput): LanguageData[] => input.languages.filter((l) => l.tier >= 1 && scoreOf(l.units) !== undefined);
const l23 = (input: BarInput): LanguageData[] => input.languages.filter((l) => l.tier >= 2);

/** The cutoff C: the larger of Q3 + 1.5 × IQR of L1's scores and 5. */
export function cutoffC(scores: readonly number[]): number {
  const q1 = quantile(scores, 0.25);
  const q3 = quantile(scores, 0.75);
  return Math.max(q3 + 1.5 * (q3 - q1), 5);
}

export function errorReportBar(input: BarInput): Verdict {
  const langs = l1(input);
  // A language with an empty half has no split-half score: it is left out of (a), not scored 0 there.
  const split = langs
    .map((l) => [scoreOf(l.units.filter((u) => u.index % 2 === 1)), scoreOf(l.units.filter((u) => u.index % 2 === 0))] as const)
    .filter((pair): pair is readonly [number, number] => pair[0] !== undefined && pair[1] !== undefined);
  const halves = spearman(split.map((h) => h[0]), split.map((h) => h[1]));
  const reliability = halves === undefined ? undefined : spearmanBrown(halves);
  const scores = langs.map((l) => scoreOf(l.units) as number);
  const withDisputes = spearman(scores, langs.map((l) => l.disputeRate));
  const lidLangs = langs.filter((l) => l.tier >= 2 && l.lidRate !== null);
  const withLid = spearman(lidLangs.map((l) => scoreOf(l.units) as number), lidLangs.map((l) => l.lidRate as number));
  const c = scores.length === 0 ? 5 : cutoffC(scores);
  const separated = langs.filter((l) => l.passesSignals && (scoreOf(l.units) as number) >= c + 5).map((l) => l.tag);
  const share = input.costs.errorReports.firstReviewTokens === 0 ? 0 : input.costs.errorReports.spanTokens / input.costs.errorReports.firstReviewTokens;
  return verdict('error-reports', [
    { limb: '(a) reliable', holds: reliability !== undefined && reliability >= 0.6, figures: { languages: split.length, halves: halves ?? null, corrected: reliability ?? null } },
    {
      limb: '(b) not redundant',
      holds: (withDisputes === undefined || Math.abs(withDisputes) < 0.8) && (withLid === undefined || Math.abs(withLid) < 0.8),
      figures: { withDisputeRate: withDisputes ?? null, withLidRate: withLid ?? null, lidLanguages: lidLangs.length },
    },
    { limb: '(c) separates', holds: separated.length >= 3, figures: { cutoff: c, needed: c + 5, separated } },
    { limb: '(d) cost', holds: share <= 0.25, figures: { spanShare: share, ...input.costs.errorReports } },
  ]);
}

// --- plants

/** The catch definition that ships: with error reports kept a span counts, removed only a correction. */
export const caughtUnder = (plant: PlantResult, errorReportsKept: boolean): boolean => (errorReportsKept ? plant.caught : plant.caughtByCorrection);

const rate = (plants: readonly PlantResult[], kept: boolean): number | undefined => {
  const judged = plants.filter((p) => p.judged);
  return judged.length === 0 ? undefined : judged.filter((p) => caughtUnder(p, kept)).length / judged.length;
};

export function plantsBar(input: BarInput, errorReportsKept: boolean): Verdict {
  const langs = l23(input);
  const measurable = langs.filter((l) => l.plants.filter((p) => p.judged).length >= 18);
  const share = langs.length === 0 ? 0 : measurable.length / langs.length;
  const halves = langs
    .map((l) => [rate(l.plants.filter((p) => p.position <= 10), errorReportsKept), rate(l.plants.filter((p) => p.position > 10), errorReportsKept)] as const)
    .filter((pair): pair is readonly [number, number] => pair[0] !== undefined && pair[1] !== undefined);
  const r = spearman(halves.map((h) => h[0]), halves.map((h) => h[1]));
  const stable = r === undefined ? undefined : spearmanBrown(r);
  const judged = langs.flatMap((l) => l.plants.filter((p) => p.judged));
  const pooled = judged.length === 0 ? 0 : judged.filter((p) => caughtUnder(p, errorReportsKept)).length / judged.length;
  const below = langs.filter((l) => {
    const j = l.plants.filter((p) => p.judged);
    return j.length > 0 && wilson(j.filter((p) => caughtUnder(p, errorReportsKept)).length, j.length).upper < pooled;
  });
  const cost = input.costs.plants.translateTokens === 0 ? Infinity : input.costs.plants.plantTokens / input.costs.plants.translateTokens;
  return verdict('plants', [
    { limb: '(a) measurable', holds: share >= 0.95, figures: { languages: langs.length, withAtLeast18Judged: measurable.length, share } },
    { limb: '(b) stable', holds: stable !== undefined && stable >= 0.6, figures: { languages: halves.length, halves: r ?? null, corrected: stable ?? null } },
    { limb: '(c) ranks', holds: langs.length > 0 && below.length / langs.length >= 0.05, figures: { pooledRate: pooled, belowPooled: below.map((l) => l.tag), share: langs.length === 0 ? 0 : below.length / langs.length } },
    { limb: '(d) cost', holds: cost <= 0.2, figures: { share: cost, ...input.costs.plants } },
  ]);
}

// --- M and the arms

/** One plant of M: a plant of a sampled language the reviewer missed, with the arms' outcomes on it. */
export interface MPlant {
  readonly tag: string;
  readonly id: string;
  readonly arm2: boolean;
  readonly control: boolean;
  readonly arm3: boolean;
}

/** M over `sample`: each sampled language's judged plants the reviewer missed under the shipped catch definition. */
export function missedPlants(input: BarInput, sample: readonly string[], errorReportsKept: boolean): { tag: string; id: string }[] {
  const byTag = new Map(input.languages.map((l) => [l.tag, l]));
  return sample.flatMap((tag) => (byTag.get(tag)?.plants ?? []).filter((p) => p.judged && !caughtUnder(p, errorReportsKept)).map((p) => ({ tag, id: p.id })));
}

/** M's size less the largest share any one language holds. */
export function mLessTop(m: readonly { tag: string }[]): number {
  const counts = new Map<string, number>();
  for (const p of m) counts.set(p.tag, (counts.get(p.tag) ?? 0) + 1);
  return m.length - Math.max(0, ...counts.values());
}

/** M with each arm's outcome on its plants, from the arms' items. */
export function mWithOutcomes(input: BarInput, errorReportsKept: boolean): MPlant[] {
  return missedPlants(input, input.arms.sample, errorReportsKept).map(({ tag, id }) => {
    const item = (input.arms.items[tag] ?? []).find((i) => i.source === 'plant' && i.id === id);
    return { tag, id, arm2: item?.arm2 === true, control: item?.control === true, arm3: item?.arm3 === true };
  });
}

/** The language earliest in `order` among those holding `count`'s maximum; undefined when none counts above 0. */
export function topContributor(count: ReadonlyMap<string, number>, order: readonly string[]): string | undefined {
  const max = Math.max(0, ...count.values());
  if (max === 0) return undefined;
  return order.find((tag) => count.get(tag) === max);
}

const tally = <T>(items: readonly T[], tagOf: (t: T) => string, counts: (t: T) => boolean): Map<string, number> => {
  const out = new Map<string, number>();
  for (const item of items) if (counts(item)) out.set(tagOf(item), (out.get(tagOf(item)) ?? 0) + 1);
  return out;
};

function arm2LimbA(m: readonly MPlant[]): { holds: boolean; figures: Record<string, unknown> } {
  const n = m.length;
  const a = m.filter((p) => p.arm2).length;
  const c = m.filter((p) => p.control).length;
  const b10 = m.filter((p) => p.arm2 && !p.control).length;
  const b01 = m.filter((p) => !p.arm2 && p.control).length;
  const diff = n === 0 ? 0 : (a - c) / n;
  const p = mcnemarExact(b10, b01);
  return { holds: n > 0 && diff >= 0.1 && p < 0.05, figures: { m: n, arm2Caught: a, controlCaught: c, difference: diff, discordant: [b10, b01], p } };
}

/** The decoys of the arms' sample, each with every arm's flag. */
const decoysOf = (input: BarInput, sample: readonly string[]): (ArmItemResult & { tag: string })[] =>
  sample.flatMap((tag) => (input.arms.items[tag] ?? []).filter((i) => i.source === 'decoy').map((i) => ({ ...i, tag })));

const flagRate = (items: readonly ArmItemResult[], pick: (i: ArmItemResult) => boolean): number => (items.length === 0 ? 0 : items.filter(pick).length / items.length);

/** Each arm's effect limb (d): at most 5% of L23 newly failed, and at most 5% with a still-flagged Wilson lower bound ≥ 0.10. */
function effectLimb(effect: EffectResult | undefined, l23Count: number): Limb {
  if (effect === undefined) return { limb: '(d) qualification effect', holds: false, figures: { run: false } };
  const wilsonOver = Object.entries(effect.stillFlagged).filter(([, s]) => wilson(s.still, s.of).lower >= 0.1).map(([tag]) => tag);
  const newly = effect.newlyFailed.length / l23Count;
  const over = wilsonOver.length / l23Count;
  return { limb: '(d) qualification effect', holds: newly <= 0.05 && over <= 0.05, figures: { newlyFailed: effect.newlyFailed, newlyShare: newly, wilsonAtLeast010: wilsonOver, wilsonShare: over } };
}

/** Arm 2's verdict; limb (d) only when `withEffect`. */
export function arm2Bar(input: BarInput, errorReportsKept: boolean, order: readonly string[], withEffect: boolean): Verdict {
  const m = mWithOutcomes(input, errorReportsKept);
  const all = arm2LimbA(m);
  const top = topContributor(tally(m, (p) => p.tag, (p) => p.arm2 !== p.control), order);
  const dropped = arm2LimbA(m.filter((p) => p.tag !== top));
  const decoys = decoysOf(input, input.arms.sample);
  const arm2Rate = flagRate(decoys, (i) => i.arm2);
  const controlRate = flagRate(decoys, (i) => i.control);
  const cost = input.costs.arm2.translateReviewPerByte === 0 ? Infinity : input.costs.arm2.addedPerByte / input.costs.arm2.translateReviewPerByte;
  const limbs: Limb[] = [
    { limb: '(a) catches what the reviewer missed', holds: all.holds && dropped.holds, figures: { all: all.figures, topContributor: top ?? null, withoutTop: dropped.figures } },
    { limb: '(b) false flags', holds: arm2Rate <= controlRate + 0.05, figures: { decoys: decoys.length, arm2: arm2Rate, control: controlRate } },
    { limb: '(c) cost', holds: cost <= 0.6, figures: { share: cost, ...input.costs.arm2 } },
  ];
  if (withEffect) limbs.push(effectLimb(input.effect?.arm2, l23(input).length));
  return verdict('arm2', limbs);
}

function arm3LimbA(m: readonly MPlant[], decoyRate: number): { holds: boolean; figures: Record<string, unknown> } {
  const n = m.length;
  const k = m.filter((p) => p.arm3).length;
  const catchRate = n === 0 ? 0 : k / n;
  const p = binomialUpper(k, n, decoyRate);
  return { holds: n > 0 && catchRate >= 0.2 && catchRate >= decoyRate + 0.1 && p < 0.05, figures: { m: n, caught: k, catchRate, decoyRate, p } };
}

/** Arm 3's verdict; limb (d) only when `withEffect`. */
export function arm3Bar(input: BarInput, errorReportsKept: boolean, order: readonly string[], withEffect: boolean): Verdict {
  const m = mWithOutcomes(input, errorReportsKept);
  const decoys = decoysOf(input, input.arms.sample).filter((d) => d.arm3 !== undefined);
  const all = arm3LimbA(m, flagRate(decoys, (i) => i.arm3 === true));
  const top = topContributor(tally(m, (p) => p.tag, (p) => p.arm3), order);
  const dropped = arm3LimbA(
    m.filter((p) => p.tag !== top),
    flagRate(decoys.filter((d) => d.tag !== top), (i) => i.arm3 === true),
  );
  const limbs: Limb[] = [
    { limb: '(a) catches what the reviewer missed', holds: all.holds && dropped.holds, figures: { all: all.figures, topContributor: top ?? null, withoutTop: dropped.figures } },
    { limb: '(b) runs as PD-86 requires', holds: input.costs.arm3.ranAsRequired, figures: { ranAsRequired: input.costs.arm3.ranAsRequired } },
    { limb: '(c) cost', holds: input.costs.arm3.templateWallMinutes <= 15, figures: { templateWallMinutes: input.costs.arm3.templateWallMinutes } },
  ];
  if (withEffect) limbs.push(effectLimb(input.effect?.arm3, l23(input).length));
  return verdict('arm3', limbs);
}

/** M's state over the sample: whether the arms can be judged, or the sample must grow, or both arms are left off. */
export type MState = { readonly state: 'judge' | 'extend' | 'unmeasurable'; readonly m: number; readonly mLessTop: number; readonly sample: number; readonly l23: number };

export function mState(input: BarInput, errorReportsKept: boolean, sample: readonly string[]): MState {
  const m = missedPlants(input, sample, errorReportsKept);
  const less = mLessTop(m);
  const all = l23(input).length;
  const state = less >= 30 ? 'judge' : sample.length >= all ? 'unmeasurable' : 'extend';
  return { state, m: m.length, mLessTop: less, sample: sample.length, l23: all };
}

/** The full verdict, in the plan's order; the arms' limb (d) only for an arm that cleared (a)–(c) and has an effect. */
export interface Verdicts {
  readonly errorReports: Verdict;
  readonly plants: Verdict;
  readonly m: MState;
  readonly arm2?: Verdict;
  readonly arm3?: Verdict;
}

export function evaluate(input: BarInput, options: { readonly withEffect: boolean }): Verdicts {
  const errorReports = errorReportBar(input);
  const kept = errorReports.kept;
  const plants = plantsBar(input, kept);
  const m = mState(input, kept, input.arms.sample);
  if (m.state !== 'judge') return { errorReports, plants, m };
  const order = input.languages.map((l) => l.tag);
  const effect = (bar: (w: boolean) => Verdict): Verdict => {
    const first = bar(false);
    return options.withEffect && first.kept ? bar(true) : first;
  };
  return {
    errorReports,
    plants,
    m,
    arm2: effect((w) => arm2Bar(input, kept, order, w)),
    arm3: effect((w) => arm3Bar(input, kept, order, w)),
  };
}
