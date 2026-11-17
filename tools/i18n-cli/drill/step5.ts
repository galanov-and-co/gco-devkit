/**
 * Step 5's bar run (phase-12-drill.md Design "Bar runs", step 5): right after the arms, the error-report bar, the
 * plants' bar, M and each arm's limbs (a)–(c) are judged and written down, and only then may the qualification effect
 * run, for an arm that cleared (a)–(c). An arm that failed any of them, or arms M left unjudged, makes no effect call.
 *
 * - `bars --products <root,…> --template <en.json> (--sample <tag,…> | --seed <n>) [--arms <json,…>] [--arm3 <json,…>]
 *   [--arm3-ran] [--lid-rates <json>] [--passes <json>] --out <bar-run.json>`: writes the bar run. With `--seed`, the arms' sample is drawn
 *   under it and extended by 18 while M reads "extend" (`mSteps`), and every step is recorded. `--lid-rates` is
 *   `lid-rates.ts`' output (its `rates`), `--passes` maps each tag to whether step 8's threshold passes it.
 * - `effect-arms --bar-run <bar-run.json>`: prints the arms the effect may run for, one per line.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { errorReportBar, evaluate, missedPlants, mState } from './bars.js';
import type { BarInput, MState, Verdict, Verdicts } from './bars.js';

/** The bar run's record: what was judged, when, and which arms the effect may run for. */
export interface BarRun {
  readonly at: string;
  readonly verdicts: Verdicts;
  /** M at each size of the arms' sample, when the run extended it. */
  readonly mSteps?: readonly MStep[];
  /** The arms that cleared limbs (a)–(c) at this run. */
  readonly effectArms: readonly ('arm2' | 'arm3')[];
}

const cleared = (v: Verdict | undefined): boolean => v?.kept === true;

/** One step of the arms' sample: M over it, its top language and that language's share, and the state it reads. */
export interface MStep extends MState {
  readonly top: string | null;
  readonly topShare: number;
}

/**
 * M at each size of the arms' sample, from `sampleAt(0)` (the first 36) through each extension of 18, stopping at the
 * first size whose state is not "extend" (Design "Arms"): judged, or unmeasurable with the sample at all of L23.
 * `sampleAt(k)` is the sample after `k` extensions; it must grow until it holds every L23 language.
 */
export function mSteps(input: BarInput, sampleAt: (extensions: number) => readonly string[]): MStep[] {
  const kept = errorReportBar(input).kept;
  const steps: MStep[] = [];
  for (let k = 0; ; k += 1) {
    const sample = sampleAt(k);
    const state = mState(input, kept, sample);
    const counts = new Map<string, number>();
    for (const p of missedPlants(input, sample, kept)) counts.set(p.tag, (counts.get(p.tag) ?? 0) + 1);
    const max = Math.max(0, ...counts.values());
    const top = max === 0 ? null : (sample.find((t) => counts.get(t) === max) ?? null);
    steps.push({ ...state, top, topShare: max });
    if (state.state !== 'extend') return steps;
    if (k > 0 && sampleAt(k).length === sampleAt(k - 1).length) throw new Error('the arms\' sample stopped growing before reaching all of L23');
  }
}

/** Judges `input` without the effect and writes the record to `out` before returning it. */
export function barRun(input: BarInput, out: string, now: () => string = () => new Date().toISOString(), steps?: readonly MStep[]): BarRun {
  const verdicts = evaluate({ ...input, effect: undefined }, { withEffect: false });
  const effectArms = (['arm2', 'arm3'] as const).filter((arm) => cleared(verdicts[arm]));
  const record: BarRun = { at: now(), verdicts, ...(steps === undefined ? {} : { mSteps: steps }), effectArms };
  writeFileSync(out, `${JSON.stringify(record, null, 1)}\n`);
  return record;
}

/**
 * Runs the qualification effect for each arm the written bar run cleared, and for no other.
 * @throws when no bar run is written at `barRunFile`: the effect never starts before it.
 */
export async function effectAfterBars(barRunFile: string, runners: Readonly<Record<'arm2' | 'arm3', () => Promise<void>>>): Promise<readonly string[]> {
  if (!existsSync(barRunFile)) throw new Error(`no bar run at ${barRunFile}: the qualification effect runs only after it is written`);
  const record = JSON.parse(readFileSync(barRunFile, 'utf8')) as BarRun;
  for (const arm of record.effectArms) await runners[arm]();
  return record.effectArms;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { parseArgs } = await import('node:util');
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      products: { type: 'string' },
      template: { type: 'string' },
      sample: { type: 'string' },
      seed: { type: 'string' },
      arms: { type: 'string' },
      arm3: { type: 'string' },
      'arm3-ran': { type: 'boolean' },
      'lid-rates': { type: 'string' },
      passes: { type: 'string' },
      out: { type: 'string' },
      'bar-run': { type: 'string' },
    },
  });
  const list = (v: string | undefined): string[] => (v ?? '').split(',').filter((x) => x !== '');
  const json = (f: string): unknown => JSON.parse(readFileSync(f, 'utf8'));
  if (positionals[0] === 'bars') {
    const { barInput, cannotBatches, readProduct } = await import('./evidence.js');
    const { loadPool } = await import('./plant-pool.js');
    const { PLANTS } = await import('./sizes.js');
    if (values.out === undefined || values.template === undefined) throw new Error('--out and --template are required');
    const { armsSample, l23Candidates } = await import('./arms-sample.js');
    const base = {
      products: list(values.products).map((root) => readProduct(root)),
      pool: loadPool(PLANTS),
      template: json(values.template) as never,
      ...(values.arm3 === undefined ? {} : { arm3: { scores: list(values.arm3).map(json) as never, ranAsRequired: values['arm3-ran'] === true } }),
      ...(values['lid-rates'] === undefined ? {} : { lidRates: (json(values['lid-rates']) as { rates: Record<string, number> }).rates }),
      ...(values.passes === undefined ? {} : { passes: json(values.passes) as Record<string, boolean> }),
    };
    const records = list(values.arms).map(json) as never;
    let sample = list(values.sample);
    let steps: MStep[] | undefined;
    if (values.seed !== undefined) {
      const seed = Number(values.seed);
      const sampleAt = (k: number): string[] => armsSample(seed, l23Candidates(), k).tags;
      steps = mSteps(barInput({ ...base, arms: { sample: [], records } }), sampleAt);
      sample = sampleAt(steps.length - 1);
    }
    const input = barInput({ ...base, arms: { sample, records } });
    writeFileSync(`${values.out}.input.json`, `${JSON.stringify(input, null, 1)}\n`);
    const run = barRun(input, values.out, undefined, steps);
    for (const st of steps ?? []) process.stdout.write(`M at ${st.sample} of ${st.l23}: ${st.m} plants, top ${st.top ?? 'none'} with ${st.topShare}, ${st.mLessTop} less it: ${st.state}\n`);
    const cannot = base.products.flatMap((p) => Object.keys(p.lock.languages).flatMap((tag) => cannotBatches(p.report, tag, p.lock)));
    process.stdout.write(`cannot batches (unjudged): ${cannot.length}, ${cannot.filter((c) => c.proven).length} proven, ${cannot.filter((c) => !c.proven).length} ambiguous\n`);
    const v = run.verdicts;
    process.stdout.write(
      `error reports ${v.errorReports.kept ? 'kept' : `not kept: ${v.errorReports.failed.join(', ')}`}\nplants ${v.plants.kept ? 'kept' : `not kept: ${v.plants.failed.join(', ')}`}\nM ${v.m.state}: ${v.m.m} plants, ${v.m.mLessTop} less the top share, sample ${v.m.sample} of ${v.m.l23}\n` +
        (['arm2', 'arm3'] as const).map((a) => `${a} ${v[a] === undefined ? 'not judged' : v[a]?.kept ? 'cleared (a)-(c)' : `failed: ${v[a]?.failed.join(', ')}`}`).join('\n') +
        `\neffect may run for: ${run.effectArms.join(', ') || 'none'}\n`,
    );
  } else if (positionals[0] === 'effect-arms') {
    if (values['bar-run'] === undefined) throw new Error('--bar-run is required');
    await effectAfterBars(values['bar-run'], {
      arm2: () => Promise.resolve(void process.stdout.write('arm2\n')),
      arm3: () => Promise.resolve(void process.stdout.write('arm3\n')),
    });
  } else {
    throw new Error('usage: tsx drill/step5.ts <bars|effect-arms> …');
  }
}
