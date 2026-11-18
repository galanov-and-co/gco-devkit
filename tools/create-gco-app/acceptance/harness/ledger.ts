/**
 * The acceptance run ledger: what each test file actually did.
 *
 * Each worker fork records, per file, the CI steps `run-ci-execution` discovered
 * and executed, the scaffold copies it made and the time they took (per file and
 * per test that copied) and the tests that passed, and
 * writes that as a part file when the file ends (`harness/setup.ts`). The
 * run's teardown (`global-setup.ts`) merges the parts into
 * `acceptance/.out/ledger-<shard>.json`. `acceptance:ledger:check` reads one or
 * more ledgers and checks their UNION, so a run split into shards is checked
 * as one run.
 *
 * A green run proves each test's assertions held; it does not prove a CI-step
 * slot executed anything. An empty slot passes by design (the slot count is
 * static), so the ledger is what turns "a required step went missing" or "a
 * discovered step ran in no shard" into a failure.
 *
 * Imports nothing from vitest: the check runs from a plain script.
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { AcceptanceLane } from './lanes.js';

/** A CI step other coverage in this suite depends on, keyed `<kind>:<check>:<dir>`. */
export interface RequiredCiStep {
  readonly key: string;
  readonly why: string;
  /** The acceptance file, package-relative, whose run executes and pins it: a run that selected it must execute it. */
  readonly pinnedBy: string;
}

/** The file that discovers and executes every CI step of the full-stack scaffold. */
export const CI_EXECUTION_FILE = 'acceptance/tests/run-ci-execution.acceptance.test.ts';

/**
 * CI steps this suite DEPENDS ON being discovered and executed, pinned by
 * MEMBERSHIP. `run-ci-execution` fails when discovery stops producing one; the
 * parity inventory lists them; the ledger check fails when no run executed one.
 *
 * The §6.7 halving deleted go instance 2's `fmt-check`, `lint` and `test-cover`
 * POSITIVES against exactly one surviving cover — `make quality` @
 * `server/worker`, whose target chains all three. That cover could disappear
 * without anything else going red.
 */
export const REQUIRED_CI_STEPS: readonly RequiredCiStep[] = [
  {
    key: 'make:quality:server/worker',
    why:
      "the SOLE cover for go instance 2's deleted fmt-check / lint / " +
      'test-cover positives (phase-4-prune-coverage.md §C, rows G1/G3/G5) — ' +
      'instance-specific to `server/worker`',
    pinnedBy: CI_EXECUTION_FILE,
  },
  {
    key: 'make:quality:server/server',
    why: "the first Go instance's aggregate quality target",
    pinnedBy: CI_EXECUTION_FILE,
  },
];

/** Scaffold copies made, and the milliseconds `copyScaffold` spent making them. */
export interface CopyTally {
  readonly copies: number;
  readonly copyMs: number;
}

/** What one test file did in one run. */
export interface LedgerEntry {
  readonly ciStepsDiscovered: readonly string[];
  readonly ciStepsExecuted: readonly string[];
  readonly copies: number;
  readonly copyMs: number;
  /**
   * Each test that made a copy, by its suite-qualified name. Copies a `beforeAll` or
   * `afterAll` hook made count only in the file totals; a `beforeEach` or `afterEach` copy
   * counts toward the test it ran for.
   */
  readonly copiesByTest: Readonly<Record<string, CopyTally>>;
  readonly testsPassed: number;
}

/** A run's ledger, keyed by test file relative to the package root. */
export type Ledger = Record<string, LedgerEntry>;

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');
/** Where ledgers are written; gitignored. */
export const LEDGER_DIR = path.join(PACKAGE_ROOT, 'acceptance', '.out');
/** One directory of part files per run, named by the run's main process id. */
export const LEDGER_PARTS_ROOT = path.join(LEDGER_DIR, 'ledger-parts');
/**
 * The run id the worker forks write their parts under. `startLedgerRun` sets it
 * in the main process, and the forks inherit it, so two runs in one checkout (a
 * suite run and an inventory check's listing) never touch each other's parts.
 */
export const LEDGER_RUN_ENV = 'GCO_ACCEPTANCE_LEDGER_RUN';

function partsDir(): string {
  return path.join(LEDGER_PARTS_ROOT, process.env[LEDGER_RUN_ENV] ?? String(process.pid));
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists but is not ours.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const current = {
  discovered: new Set<string>(),
  executed: new Set<string>(),
  byTest: {} as Record<string, CopyTally>,
  passed: 0,
};

/** Record the CI steps a file discovered. */
export function recordCiStepsDiscovered(keys: Iterable<string>): void {
  for (const key of keys) current.discovered.add(key);
}

/** Record that a CI step ran and exited 0. */
export function recordCiStepExecuted(key: string): void {
  current.executed.add(key);
}

/** Record one passed test. */
export function recordTestPassed(): void {
  current.passed += 1;
}

/** Record the copies one test made; a test that made none is not recorded. */
export function recordTestCopies(test: string, tally: CopyTally): void {
  if (tally.copies > 0) current.byTest[test] = tally;
}

/** Write the current file's entry as a part file and reset the recorder. */
export function flushLedgerPart(filepath: string, tally: CopyTally): void {
  const file = path.relative(PACKAGE_ROOT, filepath);
  const entry: LedgerEntry = {
    ciStepsDiscovered: [...current.discovered].sort(),
    ciStepsExecuted: [...current.executed].sort(),
    copies: tally.copies,
    copyMs: tally.copyMs,
    copiesByTest: current.byTest,
    testsPassed: current.passed,
  };
  const dir = partsDir();
  mkdirSync(dir, { recursive: true });
  const name = `${process.pid}-${file.replaceAll(/[^\w.-]/g, '_')}.json`;
  writeFileSync(path.join(dir, name), JSON.stringify({ [file]: entry }));
  current.discovered.clear();
  current.executed.clear();
  current.byTest = {};
  current.passed = 0;
}

/**
 * Start this process's run: key the parts by its pid, and drop the parts of
 * runs whose process is gone (an interrupted run). A run still in progress
 * keeps its parts.
 */
export function startLedgerRun(): void {
  process.env[LEDGER_RUN_ENV] = String(process.pid);
  if (!existsSync(LEDGER_PARTS_ROOT)) return;
  for (const name of readdirSync(LEDGER_PARTS_ROOT)) {
    const pid = Number(name);
    if (pid === process.pid || !Number.isInteger(pid) || pid <= 0 || !isRunning(pid)) {
      rmSync(path.join(LEDGER_PARTS_ROOT, name), { recursive: true, force: true });
    }
  }
}

/**
 * `ledger-<shard>.json`; a vitest shard `2/4` becomes `2-of-4`, no shard is `all`.
 * A lane (`harness/lanes.ts`) prefixes it, `ledger-private-all.json`: the two
 * lanes of one checkout run at once, and on one name the second to finish
 * would overwrite the first's ledger.
 */
export function ledgerFileName(shard: string | undefined, lane?: AcceptanceLane): string {
  const name = `${lane ? `${lane}-` : ''}${shard ? shard.replace('/', '-of-') : 'all'}`;
  return `ledger-${name.replaceAll(/[^\w-]/g, '_')}.json`;
}

/**
 * Merge the part files into one ledger and remove the parts. Writes nothing
 * when no file ran (a `vitest list` collection), and returns the path written.
 */
export function mergeLedgerParts(shard: string | undefined, lane?: AcceptanceLane): string | undefined {
  const dir = partsDir();
  if (!existsSync(dir)) return undefined;
  const ledger: Ledger = {};
  try {
    for (const name of readdirSync(dir).sort()) {
      const text = readFileSync(path.join(dir, name), 'utf8');
      try {
        Object.assign(ledger, JSON.parse(text) as Ledger);
      } catch (err) {
        throw new Error(`ledger part ${name} is not JSON: ${(err as Error).message}`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (Object.keys(ledger).length === 0) return undefined;
  const out = path.join(LEDGER_DIR, ledgerFileName(shard, lane));
  writeFileSync(out, `${JSON.stringify(sortedLedger(ledger), null, 2)}\n`);
  return out;
}

function sortedLedger(ledger: Ledger): Ledger {
  return Object.fromEntries(
    Object.keys(ledger)
      .sort()
      .map((file) => [file, ledger[file]!]),
  );
}

/**
 * The required CI steps a run that selected `selected` (package-relative acceptance files) must execute: those whose
 * pinning file it selected. A key `steps` does not know stays required, so an inventory ahead of the code still checks.
 */
export function requiredForSelection(
  keys: readonly string[],
  selected: readonly string[],
  steps: readonly RequiredCiStep[] = REQUIRED_CI_STEPS,
): string[] {
  return keys.filter((key) => {
    const step = steps.find((s) => s.key === key);
    return step === undefined || selected.includes(step.pinnedBy);
  });
}

/**
 * Check the union of one or more ledgers: every required CI step executed, and
 * every discovered CI step executed by some file. Returns one line per problem.
 */
export function ledgerProblems(
  ledgers: readonly Ledger[],
  requiredSteps: readonly string[],
): string[] {
  const discovered = new Set<string>();
  const executed = new Set<string>();
  for (const ledger of ledgers) {
    for (const entry of Object.values(ledger)) {
      for (const key of entry.ciStepsDiscovered) discovered.add(key);
      for (const key of entry.ciStepsExecuted) executed.add(key);
    }
  }
  const problems = requiredSteps
    .filter((key) => !executed.has(key))
    .map((key) => `required CI step ${key} was executed by no run`);
  for (const key of [...discovered].sort()) {
    if (!executed.has(key) && !requiredSteps.includes(key)) {
      problems.push(`CI step ${key} was discovered but no slot executed it`);
    }
  }
  return problems;
}
