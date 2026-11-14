/**
 * The acceptance run ledger: what each test file actually did.
 *
 * Each worker fork records, per file, the CI steps `t3-ci-execution` discovered
 * and executed, the scaffold copies it made and the tests that passed, and
 * writes that as a part file when the file ends (`harness/setup.ts`). The
 * run's teardown (`global-setup.ts`) merges the parts into
 * `acceptance/.out/ledger-<shard>.json`. `acceptance:ledger:check` reads one or
 * more ledgers and checks their UNION, so a run split into shards is checked
 * as one run.
 *
 * A green run proves each test's assertions held; it does not prove a CI-step
 * slot executed anything. An empty slot passes by design (the slot count is
 * static), so the ledger is what turns "the step list shrank" or "no shard ran
 * the step" into a failure.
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

/** A CI step other coverage in this suite depends on, keyed `<kind>:<check>:<dir>`. */
export interface RequiredCiStep {
  readonly key: string;
  readonly why: string;
}

/**
 * CI steps this suite DEPENDS ON being discovered and executed, pinned by
 * MEMBERSHIP. `t3-ci-execution` fails when discovery stops producing one; the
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
  },
  {
    key: 'make:quality:server/server',
    why: "the first Go instance's aggregate quality target",
  },
];

/** What one test file did in one run. */
export interface LedgerEntry {
  readonly ciStepsDiscovered: readonly string[];
  readonly ciStepsExecuted: readonly string[];
  readonly copies: number;
  readonly testsPassed: number;
}

/** A run's ledger, keyed by test file relative to the package root. */
export type Ledger = Record<string, LedgerEntry>;

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');
/** Where ledgers are written; gitignored. */
export const LEDGER_DIR = path.join(PACKAGE_ROOT, 'acceptance', '.out');
const PARTS_DIR = path.join(LEDGER_DIR, 'ledger-parts');

const current = {
  discovered: new Set<string>(),
  executed: new Set<string>(),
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

/** Write the current file's entry as a part file and reset the recorder. */
export function flushLedgerPart(filepath: string, copies: number): void {
  const file = path.relative(PACKAGE_ROOT, filepath);
  const entry: LedgerEntry = {
    ciStepsDiscovered: [...current.discovered].sort(),
    ciStepsExecuted: [...current.executed].sort(),
    copies,
    testsPassed: current.passed,
  };
  mkdirSync(PARTS_DIR, { recursive: true });
  const name = `${process.pid}-${file.replaceAll(/[^\w.-]/g, '_')}.json`;
  writeFileSync(path.join(PARTS_DIR, name), JSON.stringify({ [file]: entry }));
  current.discovered.clear();
  current.executed.clear();
  current.passed = 0;
}

/** Drop part files a previous run left behind. */
export function clearLedgerParts(): void {
  rmSync(PARTS_DIR, { recursive: true, force: true });
}

/** `ledger-<shard>.json`; a vitest shard `2/4` becomes `2-of-4`, no shard is `all`. */
export function ledgerFileName(shard: string | undefined): string {
  const name = shard ? shard.replace('/', '-of-') : 'all';
  return `ledger-${name.replaceAll(/[^\w-]/g, '_')}.json`;
}

/**
 * Merge the part files into one ledger and remove the parts. Writes nothing
 * when no file ran (a `vitest list` collection), and returns the path written.
 */
export function mergeLedgerParts(shard: string | undefined): string | undefined {
  if (!existsSync(PARTS_DIR)) return undefined;
  const ledger: Ledger = {};
  for (const name of readdirSync(PARTS_DIR).sort()) {
    Object.assign(
      ledger,
      JSON.parse(readFileSync(path.join(PARTS_DIR, name), 'utf8')) as Ledger,
    );
  }
  clearLedgerParts();
  if (Object.keys(ledger).length === 0) return undefined;
  const out = path.join(LEDGER_DIR, ledgerFileName(shard));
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
