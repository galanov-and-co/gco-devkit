/**
 * The test fan-out contract for devkit's own `Build & Test` job (gco-devkit#638).
 *
 * `pnpm -r run test` runs `min(4, availableParallelism())` packages at once, and
 * every vitest among them starts `availableParallelism() - 1` workers. On a fleet
 * slot that reports all four of its host's CPUs, that is twelve workers sharing the
 * one slot, and a case that takes 200 ms alone runs past its timeout. Every workflow
 * and composite action therefore names its package concurrency on every recursive
 * test command, and this module reads it back.
 *
 * A worker count above 1 set by hand is not the lever. Vitest applies
 * `VITEST_MAX_WORKERS` after `fileParallelism: false` has forced `maxWorkers` to 1,
 * so any value above 1 silently parallelises the integration suites that serialise
 * on purpose, and a `--maxWorkers` above 1 undoes the cap from inside each package.
 * A value of 1 stays allowed.
 *
 * KNOWN LIMITS. The reader is a word scanner, not a shell parser. It does not see:
 * a recursive exec that reaches the runner indirectly (`pnpm -r exec pnpm test`,
 * `pnpm -r exec ./node_modules/.bin/vitest`); a command inside `case … esac`, or
 * behind `npx pnpm` or `bash -c "…"`; or a `--fileParallelism` passthrough. It
 * counts `node`/`tsx` as a test runner when `--test` appears anywhere after it,
 * even as the script's own argument: a false alarm on the safe side.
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
const BUILTINS = new Set(['install', 'i', 'add', 'remove', 'update', 'dlx', 'list', 'why']);

/** Test runners this repo's packages use, as `pnpm -r exec` would start them. */
const EXEC_RUNNERS = new Set(['vitest', 'jest', 'playwright']);

/** Shell words that may stand before a command without changing what it runs. */
const PREFIX_WORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{', '(']);

/**
 * Commands that run the rest of their words as a command, each with the options that
 * take the next word as their value.
 */
const WRAPPER_VALUE_FLAGS: Record<string, Set<string>> = {
  env: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string']),
  time: new Set(['-f', '--format', '-o', '--output']),
  timeout: new Set(['-k', '--kill-after', '-s', '--signal']),
  'xvfb-run': new Set(['-e', '-f', '-n', '-p', '-s', '-w']),
  nice: new Set(['-n', '--adjustment']),
  nohup: new Set(),
  stdbuf: new Set(['-i', '-o', '-e', '--input', '--output', '--error']),
  command: new Set(),
  exec: new Set(['-a']),
};

export interface FanOutReading {
  /** `<job>#<step name>` of the step whose `run` holds the command. */
  step: string;
  /** The concurrency the command names before its script, or `undefined`. */
  concurrency: string | undefined;
  /** Whether the command passes `--parallel`, which ignores the concurrency. */
  parallel: boolean;
}

/**
 * One word with a subshell's parentheses split off: every `(` that opens the word,
 * and every `)` that closes it without a partner inside it. `$(nproc)`, `$((2*2))`
 * and `"!(foo)"` stay whole.
 */
function splitParens(word: string): string[] {
  const out: string[] = [];
  let rest = word;
  while (rest.length > 1 && rest.startsWith('(')) {
    out.push('(');
    rest = rest.slice(1);
  }
  const closes: string[] = [];
  const count = (c: string): number => rest.split(c).length - 1;
  while (rest.length > 1 && rest.endsWith(')') && count(')') > count('(')) {
    closes.push(')');
    rest = rest.slice(0, -1);
  }
  return [...out, rest, ...closes];
}

/**
 * The simple commands of one shell `run`: line continuations joined, then split on
 * newlines, `&&`, `||`, `|` and `;`, with a subshell's parentheses split off the
 * words they touch. Quoting is not parsed; a separator inside a quoted string
 * splits too, which can only add commands to judge.
 */
function commands(run: string): string[][] {
  return run
    .replace(/\\\n/g, ' ')
    .split(/\n|&&|\|\|?|;/)
    .map((c) => c.trim().split(/\s+/).filter((w) => w !== '').flatMap(splitParens))
    .filter((words) => words.length > 0);
}

/**
 * The index of the command word in `words`, past assignments, the shell's compound
 * keywords, `!`, `{`, `(`, and the wrappers in `WRAPPER_VALUE_FLAGS` with their
 * options (and `timeout`'s duration).
 */
function commandStart(words: string[]): number {
  let i = 0;
  for (;;) {
    const word = words[i] ?? '';
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || PREFIX_WORDS.has(word)) {
      i++;
      continue;
    }
    const valueFlags = WRAPPER_VALUE_FLAGS[word];
    if (valueFlags === undefined) return i;
    i++;
    while ((words[i] ?? '').startsWith('-')) {
      const flag = words[i] ?? '';
      i += valueFlags.has(flag) ? 2 : 1;
      if (flag === '--') break;
    }
    if (word === 'timeout' && i < words.length) i++;
  }
}

/**
 * The reading of one command if it is a recursive pnpm run of a `test*` script, or
 * a recursive `pnpm exec` of a test runner, judged only on the options before the
 * script or program name (pnpm hands later words to it).
 */
function readPnpmTest(words: string[]): Omit<FanOutReading, 'step'> | undefined {
  let i = commandStart(words);
  if (words[i] !== 'pnpm') return undefined;
  i++;
  const flags: [string, string | undefined][] = [];
  let script: string | undefined;
  let afterRun = false;
  let afterExec = false;
  for (; i < words.length; i++) {
    const word = words[i] ?? '';
    if (word.startsWith('-')) {
      const eq = word.indexOf('=');
      if (eq > 0) flags.push([word.slice(0, eq), word.slice(eq + 1)]);
      else if (VALUE_FLAGS.has(word)) flags.push([word, words[++i]]);
      else flags.push([word, undefined]);
      continue;
    }
    if (!afterRun && !afterExec && (word === 'run' || word === 'run-script')) {
      afterRun = true;
      continue;
    }
    if (!afterRun && !afterExec && word === 'exec') {
      afterExec = true;
      continue;
    }
    if (afterExec) {
      const runsTests =
        EXEC_RUNNERS.has(word) ||
        ((word === 'node' || word === 'tsx') && words.slice(i + 1).includes('--test'));
      script = runsTests ? 'test' : undefined;
      break;
    }
    if (!afterRun && BUILTINS.has(word)) return undefined;
    script = !afterRun && (word === 't' || word === 'tst') ? 'test' : word;
    break;
  }
  if (!script?.startsWith('test')) return undefined;
  if (!flags.some(([f]) => f === '-r' || f === '--recursive')) return undefined;
  return {
    // pnpm takes the last of a repeated option.
    concurrency: flags.filter(([f]) => f === '--workspace-concurrency').at(-1)?.[1],
    parallel: flags.some(([f]) => f === '--parallel'),
  };
}

/**
 * Every recursive pnpm `test*` command in every step of every job of one parsed
 * workflow, or in the `runs.steps` of one composite action, in document order.
 */
export function recursiveTestRuns(doc: unknown): FanOutReading[] {
  const jobs: Record<string, unknown> = { ...asRecord(asRecord(doc)?.['jobs']) };
  // A composite action's steps sit under `runs`; they are labelled `runs#<step>`.
  const runs = asRecord(asRecord(doc)?.['runs']);
  if (runs && Array.isArray(runs['steps'])) jobs['runs'] = runs;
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
 * `uncappedProblems`, plus one problem if the workflow has no recursive test command
 * at all: for the workflow that must run one, a rewritten command must not pass by
 * disappearing.
 */
export function fanOutProblems(doc: unknown, max: number): string[] {
  if (recursiveTestRuns(doc).length === 0) return ['no step runs a recursive pnpm test'];
  return uncappedProblems(doc, max);
}

/**
 * One problem per recursive test command in one parsed workflow that does not cap
 * its package concurrency at a positive integer literal no greater than `max`, or
 * that passes `--parallel`. A workflow with no such command has none.
 */
export function uncappedProblems(doc: unknown, max: number): string[] {
  const problems: string[] = [];
  for (const { step, concurrency, parallel } of recursiveTestRuns(doc)) {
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
 * passed through to vitest. A YAML or shell comment line is not a setting. A line
 * that only reads `VITEST_MAX_WORKERS` is flagged too: a false alarm on the safe side.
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
