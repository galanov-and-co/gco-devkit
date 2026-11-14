/**
 * The acceptance parity guard's records: the inventory diff, the scaffold
 * list's stability, and the run ledger's union check.
 *
 * The CI job `acceptance-parity` runs the real check against the committed
 * files; these tests pin the pieces that check rests on, so a check that would
 * pass whatever the suite did goes red here first.
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  diffLines,
  INVENTORY_PATH,
  type Inventory,
  recordLines,
  SCAFFOLD_LIST_PATH,
  VITEST_CONFIGS,
} from '../../scripts/acceptance-inventory.js';
import { ledgerProblems, type Ledger, type LedgerEntry } from '../harness/ledger.js';
import { generatedFileHashes } from '../harness/structural.js';
import { getScenario } from '../scenarios.js';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');

function committedInventory(): Inventory {
  return JSON.parse(readFileSync(INVENTORY_PATH, 'utf8')) as Inventory;
}

function withDefaultTests(inventory: Inventory, tests: readonly string[]): Inventory {
  return { ...inventory, tests: { ...inventory.tests, default: tests } };
}

describe('the inventory', () => {
  it('reads every vitest config in the package, the contract config included', () => {
    const onDisk = readdirSync(PACKAGE_ROOT)
      .filter((name) => /^vitest(\..+)?\.config\.ts$/.test(name))
      .sort();
    expect(Object.values(VITEST_CONFIGS).sort()).toEqual(onDisk);
    const inventory = committedInventory();
    for (const section of Object.keys(VITEST_CONFIGS) as (keyof typeof VITEST_CONFIGS)[]) {
      expect(inventory.tests[section].length, `tests.${section} is empty`).toBeGreaterThan(0);
    }
  });

  it('shows a deleted test as one removed line', () => {
    const committed = committedInventory();
    const [deleted, ...kept] = committed.tests.default;
    const diff = diffLines(
      recordLines(committed),
      recordLines(withDefaultTests(committed, kept)),
    );
    expect(diff).toEqual([`- tests.default: ${deleted}`]);
  });

  it('shows a renamed test as a removed and an added line', () => {
    const committed = committedInventory();
    const [old, ...rest] = committed.tests.default;
    const renamed = `${old} (renamed)`;
    const diff = diffLines(
      recordLines(committed),
      recordLines(withDefaultTests(committed, [renamed, ...rest])),
    );
    expect(diff).toEqual([`- tests.default: ${old}`, `+ tests.default: ${renamed}`]);
  });

  it('counts a test ID listed twice as its own line', () => {
    expect(diffLines(['a: x'], ['a: x', 'a: x'])).toEqual(['+ a: x']);
  });

  it('matches the committed inventory line for line when nothing changed', () => {
    const lines = recordLines(committedInventory());
    expect(diffLines(lines, [...lines].reverse())).toEqual([]);
  });
});

describe('the scaffold list', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // One scenario, not all 13: `full-multi-stack` renders every component type,
  // database kind and second instance the generator has, so a date reaching
  // any template reaches it, and one scenario costs a thirteenth of the time in
  // the default suite.
  async function generateAt(now: Date): Promise<readonly string[]> {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    try {
      return await generatedFileHashes(getScenario('full-multi-stack'));
    } finally {
      vi.useRealTimers();
    }
  }

  it(
    'is the same with the clock moved a day',
    async () => {
      const today = await generateAt(new Date('2026-11-14T12:00:00Z'));
      const tomorrow = await generateAt(new Date('2026-11-15T12:00:00Z'));
      expect(today.length).toBeGreaterThan(1000);
      expect(diffLines(today, tomorrow)).toEqual([]);
    },
    120_000,
  );

  it('holds no absolute path', () => {
    const text = readFileSync(SCAFFOLD_LIST_PATH, 'utf8');
    expect(text).not.toMatch(/\/(Users|home|private|var|tmp)\//);
    expect(text).not.toContain('link:');
  });
});

describe('the run ledger check', () => {
  const REQUIRED = ['make:quality:server/server', 'make:quality:server/worker'];

  function entry(executed: readonly string[], discovered = executed): LedgerEntry {
    return { ciStepsDiscovered: discovered, ciStepsExecuted: executed, copies: 1, testsPassed: 3 };
  }

  it('passes a ledger that executed every required and discovered step', () => {
    const ledger: Ledger = { 'acceptance/tests/t3-ci-execution.acceptance.test.ts': entry(REQUIRED) };
    expect(ledgerProblems([ledger], REQUIRED)).toEqual([]);
  });

  it('fails a ledger whose CI-step slot executed nothing', () => {
    const ledger: Ledger = {
      'acceptance/tests/t3-ci-execution.acceptance.test.ts': entry(
        ['make:quality:server/server', 'project-script:db:check:.'],
        [...REQUIRED, 'project-script:db:check:.'],
      ),
    };
    expect(ledgerProblems([ledger], REQUIRED)).toEqual([
      'required CI step make:quality:server/worker was executed by no run',
    ]);
  });

  it('fails a discovered step no slot executed', () => {
    const ledger: Ledger = {
      'acceptance/tests/t3-ci-execution.acceptance.test.ts': entry(REQUIRED, [
        ...REQUIRED,
        'project-script:db:check:.',
      ]),
    };
    expect(ledgerProblems([ledger], REQUIRED)).toEqual([
      'CI step project-script:db:check:. was discovered but no slot executed it',
    ]);
  });

  it('checks two ledgers as their union', () => {
    const file = 'acceptance/tests/t3-ci-execution.acceptance.test.ts';
    const shard1: Ledger = { [file]: entry(['make:quality:server/server'], REQUIRED) };
    const shard2: Ledger = { [file]: entry(['make:quality:server/worker'], REQUIRED) };
    expect(ledgerProblems([shard1], REQUIRED)).not.toEqual([]);
    expect(ledgerProblems([shard2], REQUIRED)).not.toEqual([]);
    expect(ledgerProblems([shard1, shard2], REQUIRED)).toEqual([]);
  });

  it('fails a run that holds no CI-step file at all', () => {
    const ledger: Ledger = { 'acceptance/tests/t1-structure.acceptance.test.ts': entry([]) };
    expect(ledgerProblems([ledger], REQUIRED)).toHaveLength(2);
  });
});
