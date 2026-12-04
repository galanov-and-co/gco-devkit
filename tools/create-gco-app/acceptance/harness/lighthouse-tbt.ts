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
  /** Each URL path's lowest TBT across its runs; a path none of whose runs carried one is absent. */
  readonly bestByPath: ReadonlyMap<string, number>;
  readonly report: string;
}

const show = (v: number | null): string => (v === null ? 'missing' : String(Math.round(v)));
const ms = (v: number | null): string => (v === null ? 'missing' : `${Math.round(v)} ms`);

/** The path the row groups a run under, as it does with `new URL(requestedUrl).pathname`. */
function pathOf(run: LighthouseRun): string {
  try {
    return new URL(run.requestedUrl).pathname;
  } catch {
    return run.requestedUrl;
  }
}

/**
 * Judges the runs the way `lhci assert` judges a `maxNumericValue`: per URL,
 * on the best (lowest) value across that URL's runs, its default `optimistic`
 * aggregation. Every URL's best run must be within the ceiling, so one page's
 * fast run never covers another page. Unlike lhci, a run that carries no TBT
 * fails the verdict: lhci skips a missing value, but here it means the run
 * measured nothing. No runs fail too.
 */
export function fleetTbtVerdict(
  runs: readonly LighthouseRun[],
  ceilingMs: number = FLEET_TBT_CEILING_MS,
): FleetTbtVerdict {
  const perRun = runs
    .map((r) => `${r.file}: TBT ${ms(r.tbtMs)}, benchmarkIndex ${show(r.benchmarkIndex)}`)
    .join('; ');
  const bestByPath = new Map<string, number>();
  for (const run of runs) {
    if (run.tbtMs === null) continue;
    const page = pathOf(run);
    const best = bestByPath.get(page);
    if (best === undefined || run.tbtMs < best) bestByPath.set(page, run.tbtMs);
  }
  const bests = [...bestByPath].map(([page, best]) => `${page} best ${ms(best)}`).join(', ');
  const over = [...bestByPath].filter(([, best]) => best > ceilingMs).map(([page]) => page);
  let problem: string | undefined;
  if (runs.length === 0) problem = 'no Lighthouse runs to judge';
  else if (runs.some((r) => r.tbtMs === null)) problem = 'a run carries no total-blocking-time value';
  else if (over.length > 0) problem = `${over.join(', ')} over ${ceilingMs} ms on every run`;
  const head = problem ?? `every URL's best run within ${ceilingMs} ms`;
  return {
    ok: problem === undefined,
    bestByPath,
    report: `lighthouse TBT: ${head} [${bests || 'no values'}] (${perRun || 'no runs'})`,
  };
}
