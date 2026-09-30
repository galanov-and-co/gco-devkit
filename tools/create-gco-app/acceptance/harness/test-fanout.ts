/**
 * The test fan-out contract for devkit's own `Build & Test` job (gco-devkit#638).
 *
 * `pnpm -r run test` runs `min(4, availableParallelism())` packages at once, and
 * every vitest among them starts `availableParallelism() - 1` workers. On a fleet
 * slot that reports all four of its host's CPUs, that is twelve workers sharing the
 * one slot, and a case that takes 200 ms alone runs past its timeout. The workflow
 * therefore names its package concurrency on every recursive test command, and this
 * module reads it back.
 *
 * A worker count above 1 set by hand is not the lever. Vitest applies
 * `VITEST_MAX_WORKERS` after `fileParallelism: false` has forced `maxWorkers` to 1,
 * so any value above 1 silently parallelises the integration suites that serialise
 * on purpose, and a `--maxWorkers` above 1 undoes the cap from inside each package.
 * A value of 1 stays allowed.
 *
 * Leaf module: `./reusable-contract.js` only, so the owning unit test never pulls in
 * the harness barrel.
 */

import { asRecord } from './reusable-contract.js';

/** pnpm options that take their value as the next word. */
const VALUE_FLAGS = new Set([
  '--workspace-concurrency',
  '--filter',
  '-F',
  '--filter-prod',
  '--dir',
  '-C',
  '--reporter',
  '--test-pattern',
  '--changed-files-ignore-pattern',
  '--resume-from',
]);

/** Commands pnpm handles itself; any other first word is a script name. */
const BUILTINS = new Set(['exec', 'install', 'i', 'add', 'remove', 'update', 'dlx', 'list', 'why']);

export interface FanOutReading {
  /** `<job>#<step name>` of the step whose `run` holds the command. */
  step: string;
  /** The concurrency the command names before its script, or `undefined`. */
  concurrency: string | undefined;
  /** Whether the command passes `--parallel`, which ignores the concurrency. */
  parallel: boolean;
}

/**
 * The simple commands of one shell `run`: line continuations joined, then split on
 * newlines, `&&`, `||`, `|` and `;`. Quoting is not parsed; a separator inside a
 * quoted string splits too, which can only add commands to judge.
 */
function commands(run: string): string[][] {
  return run
    .replace(/\\\n/g, ' ')
    .split(/\n|&&|\|\|?|;/)
    .map((c) => c.trim().split(/\s+/).filter((w) => w !== ''))
    .filter((words) => words.length > 0);
}

/**
 * The reading of one command if it is a recursive pnpm run of a `test*` script,
 * judged only on the options before the script name (pnpm hands later words to the
 * script).
 */
function readPnpmTest(words: string[]): Omit<FanOutReading, 'step'> | undefined {
  let i = 0;
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i] ?? '')) i++;
  if (words[i] !== 'pnpm') return undefined;
  i++;
  const flags: [string, string | undefined][] = [];
  let script: string | undefined;
  let afterRun = false;
  for (; i < words.length; i++) {
    const word = words[i] ?? '';
    if (word.startsWith('-')) {
      const eq = word.indexOf('=');
      if (eq > 0) flags.push([word.slice(0, eq), word.slice(eq + 1)]);
      else if (VALUE_FLAGS.has(word)) flags.push([word, words[++i]]);
      else flags.push([word, undefined]);
      continue;
    }
    if (!afterRun && (word === 'run' || word === 'run-script')) {
      afterRun = true;
      continue;
    }
    if (!afterRun && BUILTINS.has(word)) return undefined;
    script = !afterRun && (word === 't' || word === 'tst') ? 'test' : word;
    break;
  }
  if (!script?.startsWith('test')) return undefined;
  if (!flags.some(([f]) => f === '-r' || f === '--recursive')) return undefined;
  return {
    concurrency: flags.find(([f]) => f === '--workspace-concurrency')?.[1],
    parallel: flags.some(([f]) => f === '--parallel'),
  };
}

/**
 * Every recursive pnpm `test*` command in every step of every job of one parsed
 * workflow, in document order.
 */
export function recursiveTestRuns(doc: unknown): FanOutReading[] {
  const jobs = asRecord(asRecord(doc)?.['jobs']) ?? {};
  const found: FanOutReading[] = [];
  for (const [jobId, rawJob] of Object.entries(jobs)) {
    const steps = asRecord(rawJob)?.['steps'];
    for (const raw of Array.isArray(steps) ? (steps as unknown[]) : []) {
      const step = asRecord(raw);
      const run = step?.['run'];
      if (typeof run !== 'string') continue;
      const name = step?.['name'];
      const label = `${jobId}#${typeof name === 'string' ? name : '(unnamed)'}`;
      for (const words of commands(run)) {
        const reading = readPnpmTest(words);
        if (reading) found.push({ step: label, ...reading });
      }
    }
  }
  return found;
}

/**
 * One problem per recursive test command that does not cap its package concurrency
 * at a positive integer literal no greater than `max`, or that passes `--parallel`;
 * and one if the workflow has no such command at all (a rewritten command must not
 * pass by disappearing).
 */
export function fanOutProblems(doc: unknown, max: number): string[] {
  const runs = recursiveTestRuns(doc);
  if (runs.length === 0) return ['no step runs a recursive pnpm test'];
  const problems: string[] = [];
  for (const { step, concurrency, parallel } of runs) {
    if (parallel) {
      problems.push(`${step}: --parallel runs every package at once`);
      continue;
    }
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

/** `VITEST_MAX_WORKERS`, with the value it is given if any. */
const ENV_LEVER = /VITEST_MAX_WORKERS(?:\s*[:=]\s*(\S*))?/g;

/** vitest's `--maxWorkers` / `--max-workers`, with its value. */
const CLI_LEVER = /--max-?[Ww]orkers(?:=|\s+)(\S*)/g;

/** Whether `value` is the literal 1, quoted or not. */
function isOne(value: string | undefined): boolean {
  return /^["']?1["']?$/.test(value ?? '');
}

/** Whether one line of shell or YAML raises vitest's worker count above 1. */
function raisesWorkers(line: string): boolean {
  if (/^\s*#/.test(line)) return false;
  for (const lever of [ENV_LEVER, CLI_LEVER]) {
    for (const m of line.matchAll(lever)) if (!isOne(m[1])) return true;
  }
  return false;
}

/**
 * The lines of one workflow, action or template file that set a vitest worker
 * count other than the literal 1, as `<file>:<line>`: a `VITEST_MAX_WORKERS` env
 * key, shell assignment, `$GITHUB_ENV` write or bare export, or a `--maxWorkers`
 * passed through to vitest. A YAML or shell comment line is not a setting.
 */
export function workerOverrides(file: string, text: string): string[] {
  return text
    .split('\n')
    .flatMap((line, i) => (raisesWorkers(line) ? [`${file}:${i + 1}`] : []));
}

/**
 * The `test*` scripts of one package.json that set a vitest worker count other than
 * the literal 1, as `<file>#scripts.<name>`, by the same rule as `workerOverrides`.
 */
export function packageTestScriptOverrides(file: string, text: string): string[] {
  const scripts = asRecord(asRecord(JSON.parse(text) as unknown)?.['scripts']) ?? {};
  return Object.entries(scripts).flatMap(([name, value]) =>
    name.startsWith('test') && typeof value === 'string' && raisesWorkers(value)
      ? [`${file}#scripts.${name}`]
      : [],
  );
}
