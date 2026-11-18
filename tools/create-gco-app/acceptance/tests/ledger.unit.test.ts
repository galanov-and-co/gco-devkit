/**
 * The run ledger's write side (harness/ledger.ts) and the `ledger-check`
 * CLI's exit codes (scripts/acceptance-inventory.ts). `ledgerProblems` itself
 * is covered in inventory.unit.test.ts.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ledgerCheck, runRecord, runRecordMode } from '../../scripts/acceptance-inventory.js';
import { suiteFiles } from '../../scripts/acceptance-shards.mjs';
import {
  flushLedgerPart,
  LEDGER_DIR,
  LEDGER_PARTS_ROOT,
  LEDGER_RUN_ENV,
  ledgerFileName,
  mergeLedgerParts,
  recordCiStepExecuted,
  recordCiStepsDiscovered,
  recordTestCopies,
  recordTestPassed,
  CI_EXECUTION_FILE,
  REQUIRED_CI_STEPS,
  requiredForSelection,
  startLedgerRun,
  type Ledger,
} from '../harness/ledger.js';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');
const SHARD = `unit-${String(process.pid)}/1`;
/** A pid no process holds: above every platform's pid_max. */
const DEAD_PID = '2147483646';

describe('ledgerFileName', () => {
  it('names an unsharded run all and a vitest shard n-of-m', () => {
    expect(ledgerFileName(undefined)).toBe('ledger-all.json');
    expect(ledgerFileName('2/4')).toBe('ledger-2-of-4.json');
  });

  it('prefixes a lane, so the two lanes of one checkout write two ledgers', () => {
    expect(ledgerFileName(undefined, 'private')).toBe('ledger-private-all.json');
    expect(ledgerFileName('2/4', 'shared')).toBe('ledger-shared-2-of-4.json');
  });
});

describe('the ledger parts', () => {
  const previousRun = process.env[LEDGER_RUN_ENV];
  const out = path.join(LEDGER_DIR, ledgerFileName(SHARD));

  beforeEach(() => {
    startLedgerRun();
  });

  afterEach(async () => {
    if (previousRun === undefined) delete process.env[LEDGER_RUN_ENV];
    else process.env[LEDGER_RUN_ENV] = previousRun;
    await rm(out, { force: true });
    await rm(path.join(LEDGER_PARTS_ROOT, String(process.pid)), { recursive: true, force: true });
  });

  it('merges the files of one run into one sorted ledger and removes the parts', () => {
    const file = path.join(PACKAGE_ROOT, 'acceptance/tests/run-ci-execution.acceptance.test.ts');
    recordCiStepsDiscovered(['make:quality:b', 'make:quality:a']);
    recordCiStepExecuted('make:quality:a');
    recordTestPassed();
    recordTestPassed();
    recordTestCopies('copies > twice', { copies: 2, copyMs: 1500 });
    recordTestCopies('copies > nothing', { copies: 0, copyMs: 0 });
    flushLedgerPart(file, { copies: 3, copyMs: 2100 });
    flushLedgerPart(path.join(PACKAGE_ROOT, 'acceptance/tests/structure-a.acceptance.test.ts'), {
      copies: 0,
      copyMs: 0,
    });

    expect(mergeLedgerParts(SHARD)).toBe(out);
    const ledger = JSON.parse(readFileSync(out, 'utf8')) as Ledger;
    expect(Object.keys(ledger)).toEqual([
      'acceptance/tests/run-ci-execution.acceptance.test.ts',
      'acceptance/tests/structure-a.acceptance.test.ts',
    ]);
    expect(ledger['acceptance/tests/run-ci-execution.acceptance.test.ts']).toEqual({
      ciStepsDiscovered: ['make:quality:a', 'make:quality:b'],
      ciStepsExecuted: ['make:quality:a'],
      copies: 3,
      copyMs: 2100,
      copiesByTest: { 'copies > twice': { copies: 2, copyMs: 1500 } },
      testsPassed: 2,
    });
    // The recorder reset after the first flush.
    expect(ledger['acceptance/tests/structure-a.acceptance.test.ts']).toEqual({
      ciStepsDiscovered: [],
      ciStepsExecuted: [],
      copies: 0,
      copyMs: 0,
      copiesByTest: {},
      testsPassed: 0,
    });
    expect(existsSync(path.join(LEDGER_PARTS_ROOT, String(process.pid)))).toBe(false);
  });

  it('writes nothing when no file ran', () => {
    expect(mergeLedgerParts(SHARD)).toBeUndefined();
    expect(existsSync(out)).toBe(false);
  });

  it('names a corrupt part, and still removes the parts', () => {
    const dir = path.join(LEDGER_PARTS_ROOT, String(process.pid));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'broken.json'), '{"acceptance/tests/x');
    expect(() => mergeLedgerParts(SHARD)).toThrow('ledger part broken.json is not JSON');
    expect(existsSync(dir)).toBe(false);
  });

  it("drops a dead run's parts and keeps a live run's", () => {
    const dead = path.join(LEDGER_PARTS_ROOT, DEAD_PID);
    const live = path.join(LEDGER_PARTS_ROOT, String(process.ppid));
    mkdirSync(dead, { recursive: true });
    mkdirSync(live, { recursive: true });
    try {
      startLedgerRun();
      expect(existsSync(dead)).toBe(false);
      expect(existsSync(live)).toBe(true);
      expect(process.env[LEDGER_RUN_ENV]).toBe(String(process.pid));
    } finally {
      rmSync(live, { recursive: true, force: true });
    }
  });
});

describe('acceptance:ledger:check exit codes', () => {
  let dir: string;
  const required = REQUIRED_CI_STEPS.map((step) => step.key);
  const ledgerOf = (executed: readonly string[]): Ledger => ({
    'acceptance/tests/run-ci-execution.acceptance.test.ts': {
      ciStepsDiscovered: required,
      ciStepsExecuted: executed,
      copies: 1,
      copyMs: 10,
      copiesByTest: {},
      testsPassed: 1,
    },
  });

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'cga-ledger-check-'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  function write(name: string, value: unknown): string {
    const file = path.join(dir, name);
    writeFileSync(file, JSON.stringify(value));
    return file;
  }

  const ciExecution = ['--selected', `${CI_EXECUTION_FILE} acceptance/tests/run-go-checks.acceptance.test.ts`];

  it('exits 2 when no ledger is named, or no selection', async () => {
    expect(await ledgerCheck([])).toBe(2);
    expect(await ledgerCheck(['--selected', CI_EXECUTION_FILE])).toBe(2);
    expect(await ledgerCheck([write('ok.json', ledgerOf(required))])).toBe(2);
  });

  it('exits 2 when the inventory lists no requiredCiSteps', async () => {
    const ledger = write('ledger.json', ledgerOf(required));
    expect(await ledgerCheck([...ciExecution, ledger], write('inventory.json', { tests: {} }))).toBe(2);
  });

  it('exits 0 on a ledger that ran every step, and 1 when one did not run', async () => {
    const inventory = write('inventory.json', { requiredCiSteps: required });
    expect(await ledgerCheck([...ciExecution, write('ok.json', ledgerOf(required))], inventory)).toBe(0);
    expect(
      await ledgerCheck([...ciExecution, write('short.json', ledgerOf(required.slice(1)))], inventory),
    ).toBe(1);
  });

  it('reads the committed inventory by default', async () => {
    expect(await ledgerCheck([...ciExecution, write('ok.json', ledgerOf(required))])).toBe(0);
  });

  it('a run that selected no ci-execution file requires no pinned step; one that did still fails an emptied slot', async () => {
    const workerOnly: Ledger = {
      'acceptance/tests/run-worker-checks.acceptance.test.ts': {
        ciStepsDiscovered: [],
        ciStepsExecuted: [],
        copies: 0,
        copyMs: 0,
        copiesByTest: {},
        testsPassed: 1,
      },
    };
    const selected = ['--selected', 'acceptance/tests/run-worker-checks.acceptance.test.ts'];
    expect(await ledgerCheck([...selected, write('worker.json', workerOnly)])).toBe(0);
    // ci-execution selected, one required slot emptied: still red.
    expect(await ledgerCheck([...ciExecution, write('emptied.json', ledgerOf(required.slice(1)))])).toBe(1);
    // A run that selected ci-execution but has no ledger of it fails: the pinned steps ran nowhere.
    expect(await ledgerCheck(['--selected', CI_EXECUTION_FILE, write('worker2.json', workerOnly)])).toBe(1);
  });

  it('every pinning file is an acceptance file on disk', () => {
    const suite = suiteFiles(PACKAGE_ROOT);
    expect(REQUIRED_CI_STEPS.filter((step) => !suite.includes(step.pinnedBy))).toEqual([]);
  });

  it('requiredForSelection keeps a step it does not know', () => {
    expect(requiredForSelection(['unknown:step:x', ...required], [])).toEqual(['unknown:step:x']);
    expect(requiredForSelection(required, [CI_EXECUTION_FILE])).toEqual(required);
  });
});

describe('acceptance:run:record', () => {
  const TREE = 'a'.repeat(40);
  const entry = {
    ciStepsDiscovered: [],
    ciStepsExecuted: [],
    copies: 0,
    copyMs: 0,
    copiesByTest: {},
    testsPassed: 1,
  };
  const ledgerOf = (...files: string[]): Ledger => Object.fromEntries(files.map((f) => [f, entry]));
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'cga-run-record-'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it('is full when the union of the ledgers has an entry for every expected file', () => {
    expect(runRecord([ledgerOf('a'), ledgerOf('b', 'c')], ['a', 'b'], TREE)).toEqual({
      full: true,
      tree: TREE,
      missing: [],
    });
  });

  it('is partial, naming each file without an entry, when a shard ran nothing', () => {
    expect(runRecord([ledgerOf('a')], ['c', 'a', 'b'], TREE)).toEqual({
      full: false,
      tree: TREE,
      missing: ['b', 'c'],
    });
  });

  it('writes the record and exits 0, full or not', async () => {
    const ledger = path.join(dir, 'ledger-shared-1.json');
    writeFileSync(ledger, JSON.stringify(ledgerOf('a')));
    const out = path.join(dir, 'record.json');
    expect(await runRecordMode(['--tree', TREE, '--out', out, ledger], ['a', 'b'])).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({
      full: false,
      tree: TREE,
      missing: ['b'],
    });
  });

  it('exits 2 on a missing ledger list, a tree that is not a sha, or no --out', async () => {
    const out = path.join(dir, 'record.json');
    expect(await runRecordMode(['--tree', TREE, '--out', out], ['a'])).toBe(2);
    expect(await runRecordMode(['--tree', 'HEAD', '--out', out, 'l.json'], ['a'])).toBe(2);
    expect(await runRecordMode(['--tree', TREE, 'l.json'], ['a'])).toBe(2);
    expect(existsSync(out)).toBe(false);
  });

  it('defaults to the real suite, where a single ledger is partial', async () => {
    const ledger = path.join(dir, 'ledger-shared-1.json');
    writeFileSync(
      ledger,
      JSON.stringify(ledgerOf('acceptance/tests/run-ci-execution.acceptance.test.ts')),
    );
    const out = path.join(dir, 'record.json');
    expect(await runRecordMode(['--tree', TREE, '--out', out, ledger])).toBe(0);
    const record = JSON.parse(readFileSync(out, 'utf8')) as { full: boolean; missing: string[] };
    expect(record.full).toBe(false);
    expect(record.missing).toContain('acceptance/tests/run-website-visual.acceptance.test.ts');
    expect(record.missing).not.toContain('acceptance/tests/run-ci-execution.acceptance.test.ts');
  });
});
