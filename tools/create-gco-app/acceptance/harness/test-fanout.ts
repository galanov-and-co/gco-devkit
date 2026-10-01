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
 * behind `npx pnpm` or `bash -c "…"`; a command inside a substitution
 * (`$(pnpm -r test)`, `out=$(pnpm -r test)`, `echo "$(pnpm -r test)"`); a quoted
 * argument with spaces or separators before the command (`xvfb-run -s "-screen 0
 * 1280x1024x24" pnpm -r test`) or inside it (`--filter "a;b" test` is cut at the
 * `;`); or a `--fileParallelism` passthrough. A recursive command whose script word
 * is not a plain name is refused rather than ignored, which closes most of these
 * gaps inside a pnpm command but not before one. It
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

/** A script or program word this reader can judge. */
const READABLE_SCRIPT = /^[\w:.@/-]+$/;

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
  /**
   * Why a recursive command cannot be judged: the script or program word this guard
   * cannot read, or `null` when the command ends before any script word.
   */
  unreadable?: string | null;
}

/**
 * The words of one simple command, with parentheses counted across the whole
 * command rather than per word. A `(` that opens a word outside any substitution
 * is a subshell and becomes its own word; a trailing `)` becomes its own word only
 * when it closes more than the in-word `(` opened before it. A word that leaves a
 * substitution open (`$(nproc`, `$((`) is joined with the words after it until the
 * substitution closes, so `$(nproc --all)`, `$(( 2*2 ))` and `"!(foo)"` stay one
 * word.
 */
function words(command: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let joining = false;
  for (const raw of command.trim().split(/\s+/)) {
    if (raw === '') continue;
    let rest = raw;
    if (depth === 0) {
      while (rest.length > 0 && rest.startsWith('(')) {
        out.push('(');
        rest = rest.slice(1);
      }
    }
    let body = '';
    let closes = 0;
    for (const ch of rest) {
      if (ch === '(') depth++;
      if (ch === ')') {
        if (depth > 0) depth--;
        else {
          closes++;
          continue;
        }
      }
      body += ')'.repeat(closes) + ch;
      closes = 0;
    }
    if (body !== '') {
      if (joining) out[out.length - 1] += ` ${body}`;
      else out.push(body);
    }
    for (let k = 0; k < closes; k++) out.push(')');
    joining = depth > 0;
  }
  return out;
}

/**
 * The simple commands of one shell `run`: line continuations joined, then split on
 * newlines, `&&`, `||`, `|` and `;`. Quoting is not parsed, so a separator inside a
 * quoted string splits the command there: that can add a command to judge, or cut a
 * recursive test command in two (`--filter "a;b" test`), which KNOWN LIMITS lists.
 */
function commands(run: string): string[][] {
  return run
    .replace(/\\\n/g, ' ')
    .split(/\n|&&|\|\|?|;/)
    .map(words)
    .filter((w) => w.length > 0);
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
  let scriptWord: string | undefined;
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
    scriptWord = word;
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
  const recursive = flags.some(([f]) => f === '-r' || f === '--recursive');
  // Fail closed: a recursive command with no script word, or one that is not a plain
  // name, may be a test run this reader cannot see, so it is refused rather than
  // ignored. A command ends early when a separator inside a substitution or quotes
  // cut it (`=$(nproc || echo 4) test`), or an unclosed `(` swallowed the rest.
  if (recursive && (scriptWord === undefined || !READABLE_SCRIPT.test(scriptWord))) {
    return { concurrency: undefined, parallel: false, unreadable: scriptWord ?? null };
  }
  if (!script?.startsWith('test')) return undefined;
  if (!recursive) return undefined;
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
  for (const { step, concurrency, parallel, unreadable } of recursiveTestRuns(doc)) {
    if (unreadable === null) {
      problems.push(
        `${step}: a recursive pnpm command ends before its script name; write it so this guard can judge it`,
      );
      continue;
    }
    if (unreadable !== undefined) {
      problems.push(
        `${step}: cannot read the script name in a recursive pnpm command (got ${unreadable}); write it so this guard can judge it`,
      );
      continue;
    }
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
  return text.split('\n').flatMap((line, i) => (raisesWorkers(line) ? [`${file}:${i + 1}`] : []));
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
