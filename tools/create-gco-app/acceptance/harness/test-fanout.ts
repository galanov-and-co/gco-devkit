/**
 * The test fan-out contract for devkit's own `Build & Test` job (gco-devkit#638).
 *
 * `pnpm -r run test` runs `min(4, availableParallelism())` packages at once, and
 * every vitest among them starts `availableParallelism() - 1` workers. On a fleet
 * slot that reports all four of its host's CPUs, that is twelve workers sharing the
 * one slot, and a case that takes 200 ms alone runs past its timeout. The job
 * therefore names its package concurrency on the command line, and this module
 * reads it back.
 *
 * `VITEST_MAX_WORKERS` is not the lever. Vitest applies it after `fileParallelism:
 * false` has forced `maxWorkers` to 1, so any value above 1 silently parallelises
 * the integration suites that serialise on purpose. No workflow or composite
 * action may set it.
 *
 * Leaf module: node built-ins, `reusable-contract.js` and `yaml` only, so the owning
 * unit test never pulls in the harness barrel.
 */

import { asRecord } from './reusable-contract.js';

/** A `pnpm` recursive `run test` invocation, with or without `--if-present`. */
const RECURSIVE_TEST = /\bpnpm\s+(?:-r|--recursive)\b[^\n]*\brun\s+test\b/;

/** `--workspace-concurrency=N`, `--workspace-concurrency N`, or `--workspace-concurrency=-N`. */
const WORKSPACE_CONCURRENCY = /--workspace-concurrency(?:=|\s+)(\S+)/;

export interface FanOutReading {
  /** `<job>#<step name>` of the step that runs the recursive test. */
  step: string;
  /** The concurrency the command names, or `undefined` when it names none. */
  concurrency: string | undefined;
}

/**
 * Every step of `jobId` in one parsed workflow whose `run` invokes a recursive
 * `pnpm run test`, with the package concurrency it names.
 */
export function recursiveTestSteps(doc: unknown, jobId: string): FanOutReading[] {
  const job = asRecord(asRecord(asRecord(doc)?.['jobs'])?.[jobId]);
  const steps = Array.isArray(job?.['steps']) ? (job['steps'] as unknown[]) : [];
  const found: FanOutReading[] = [];
  for (const raw of steps) {
    const step = asRecord(raw);
    const run = step?.['run'];
    if (typeof run !== 'string' || !RECURSIVE_TEST.test(run)) continue;
    const line = RECURSIVE_TEST.exec(run)?.[0] ?? '';
    const name = step?.['name'];
    found.push({
      step: `${jobId}#${typeof name === 'string' ? name : '(unnamed)'}`,
      concurrency: WORKSPACE_CONCURRENCY.exec(line)?.[1],
    });
  }
  return found;
}

/**
 * One problem per recursive test step that does not cap its package concurrency
 * at a positive integer literal no greater than `max`, and one if the job has no
 * such step at all (a renamed job or a rewritten command must not pass by
 * disappearing).
 */
export function fanOutProblems(doc: unknown, jobId: string, max: number): string[] {
  const steps = recursiveTestSteps(doc, jobId);
  if (steps.length === 0) return [`${jobId}: no step runs a recursive pnpm test`];
  const problems: string[] = [];
  for (const { step, concurrency } of steps) {
    if (concurrency === undefined) {
      problems.push(`${step}: names no --workspace-concurrency`);
      continue;
    }
    const n = /^[1-9]\d*$/.test(concurrency) ? Number(concurrency) : Number.NaN;
    if (!(n <= max)) {
      problems.push(
        `${step}: --workspace-concurrency must be a positive integer literal <= ${max}, got ${concurrency}`,
      );
    }
  }
  return problems;
}

/**
 * The lines of one workflow or action file that set `VITEST_MAX_WORKERS`, as
 * `<file>:<line>`. A YAML comment line may name it (to say why it is not used); any
 * other line that names it is counted, whether an `env:` key, a shell assignment
 * or a `$GITHUB_ENV` write.
 */
export function vitestMaxWorkersSettings(file: string, text: string): string[] {
  return text
    .split('\n')
    .flatMap((line, i) =>
      line.includes('VITEST_MAX_WORKERS') && !/^\s*#/.test(line) ? [`${file}:${i + 1}`] : [],
    );
}
