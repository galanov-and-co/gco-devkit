import type { LighthouseRun } from './run.js';

/**
 * The Total Blocking Time ceiling the acceptance row holds a scaffold's
 * Lighthouse runs to on the shared CI fleet.
 *
 * 600 ms is Lighthouse's mobile score-0.5 point for TBT (its `median` control
 * value), and about 2x the worst best-of-3 TBT the fleet has produced on an
 * unchanged scaffold. The product's own budget (`total-blocking-time` <= 150 in
 * the website `.lighthouserc.cjs`) is the gate, and it runs in each product's
 * CI on the hosted runner it was calibrated on. This ceiling only catches a
 * gross template regression, so a template change that lands between 150 and
 * 600 ms surfaces in product CI, not here.
 */
export const FLEET_TBT_CEILING_MS = 600;

/** What {@link fleetTbtVerdict} decided, with the line the row prints either way. */
export interface FleetTbtVerdict {
  readonly ok: boolean;
  /** The lowest TBT across the runs, or undefined when no run carried one. */
  readonly bestMs: number | undefined;
  readonly report: string;
}

const show = (v: number | null): string => (v === null ? 'missing' : String(Math.round(v)));
const ms = (v: number | null): string => (v === null ? 'missing' : `${Math.round(v)} ms`);

/**
 * Judges the runs the way `lhci assert` judges a `maxNumericValue`: it uses the
 * best (lowest) value across the runs, its default `optimistic` aggregation.
 * Unlike lhci, a run that carries no TBT fails the verdict: lhci skips a
 * missing value, but here it means the run measured nothing. No runs fail too.
 */
export function fleetTbtVerdict(
  runs: readonly LighthouseRun[],
  ceilingMs: number = FLEET_TBT_CEILING_MS,
): FleetTbtVerdict {
  const perRun = runs
    .map((r) => `${r.file}: TBT ${ms(r.tbtMs)}, benchmarkIndex ${show(r.benchmarkIndex)}`)
    .join('; ');
  const values = runs.map((r) => r.tbtMs);
  const measured = values.filter((v): v is number => v !== null);
  const bestMs = measured.length > 0 ? Math.min(...measured) : undefined;
  let problem: string | undefined;
  if (runs.length === 0) problem = 'no Lighthouse runs to judge';
  else if (measured.length !== values.length)
    problem = 'a run carries no total-blocking-time value';
  else if (bestMs !== undefined && bestMs > ceilingMs)
    problem = `best TBT ${ms(bestMs)} exceeds ${ceilingMs} ms`;
  const head = problem ?? `best TBT ${ms(bestMs ?? null)} within ${ceilingMs} ms`;
  return {
    ok: problem === undefined,
    bestMs,
    report: `lighthouse TBT: ${head} (${perRun || 'no runs'})`,
  };
}
