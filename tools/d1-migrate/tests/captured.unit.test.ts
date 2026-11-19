/**
 * The check on migrations drizzle-kit 0.31.11 wrote (tests/fixtures/captured/capture.ts):
 *
 * - every rebuild trigger in its `sqliteCombineStatements`, alone, with a column added in the
 *   same run, and under a table rename with a column added. The expected fills are the columns
 *   SQLite itself damaged when the capture applied the migration to a row, not the guard's view.
 * - the referenced-table fixtures under each `ON DELETE` action: the integration lane runs
 *   `cascade` only, since the action changes only the key clause, and the verdict here is the same.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { checkMigration, type Snapshot } from '../src/rebuild-guard.js';
import { FIXTURES, PACKAGE_DIR } from './helpers.js';

interface Captured {
  sql: string;
  previousSnapshot: Snapshot;
  newSnapshot: Snapshot;
}
interface TriggerCase extends Captured {
  trigger: string;
  variant: 'alone' | 'add' | 'renamed-add';
  damaged: { table: string; column: string }[] | { fails: string };
}
interface ActionCase extends Captured {
  fixture: string;
  action: string;
}

const read = <T>(name: string): T => JSON.parse(readFileSync(path.join(FIXTURES, 'captured', name), 'utf8')) as T;
const check = (c: Captured): ReturnType<typeof checkMigration> =>
  checkMigration({ sql: c.sql, breakpoints: true, previousSnapshot: c.previousSnapshot, newSnapshot: c.newSnapshot });

/** The statement types `sqliteCombineStatements` rebuilds a table for, in drizzle-kit 0.31.11. */
const TRIGGERS = [
  'set_type',
  'set_default',
  'drop_default',
  'set_notnull',
  'drop_notnull',
  'set_autoincrement',
  'drop_autoincrement',
  'set_pk',
  'drop_pk',
  'create_composite_pk',
  'alter_composite_pk',
  'delete_composite_pk',
  'create_unique_constraint',
  'delete_unique_constraint',
  'create_check_constraint',
  'delete_check_constraint',
  'create_reference',
  'alter_reference',
  'delete_reference',
  'add_column_with_pk',
];

describe('capture', () => {
  it('was written by the pinned drizzle-kit', () => {
    const pkg = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8')) as {
      devDependencies: Record<string, string>;
    };
    const pinned = pkg.devDependencies['drizzle-kit'];
    expect(
      read<{ version: string }>('drizzle-kit.json').version,
      `drizzle-kit is pinned at ${String(pinned)}, but the captured SQL was written by another version. ` +
        'Re-capture from tools/d1-migrate: pnpm exec tsx tests/fixtures/captured/capture.ts, ' +
        "then update TRIGGERS from the new version's sqliteCombineStatements.",
    ).toBe(pinned);
  });
});

describe('rebuild triggers', () => {
  const cases = read<TriggerCase[]>('triggers.json');
  it('the capture covers every trigger in every variant', () => {
    expect(cases.map((c) => `${c.trigger} ${c.variant}`)).toEqual(
      TRIGGERS.flatMap((t) => [`${t} alone`, `${t} add`, `${t} renamed-add`]),
    );
  });
  for (const c of cases) {
    it(`${c.trigger}, ${c.variant}`, () => {
      const result = check(c);
      if ('fails' in c.damaged) {
        // SQLite stops the migration: the fill puts a column's name in an integer key.
        expect(result.unrecognised).toBeUndefined();
        expect(result.drops).toEqual([]);
        expect(result.fills).toContainEqual({ table: c.variant === 'renamed-add' ? 'members' : 'users', column: 'id' });
      } else {
        expect(result).toEqual({ fills: c.damaged, indexes: [], drops: [] });
      }
    });
  }
});

describe('ON DELETE actions', () => {
  const cases = read<ActionCase[]>('actions.json');
  const fixtures = [...new Set(cases.map((c) => c.fixture))];
  for (const fixture of fixtures) {
    it(fixture, () => {
      const [first, ...rest] = cases.filter((c) => c.fixture === fixture);
      if (!first) throw new Error(`no capture for ${fixture}`);
      expect(rest.map((c) => c.action)).toEqual(['set null', 'no action']);
      const keyless = (sql: string): string => sql.replace(/ON DELETE (cascade|set null|no action)/g, 'ON DELETE _');
      for (const c of rest) {
        expect(keyless(c.sql)).toBe(keyless(first.sql));
        expect(check(c)).toEqual(check(first));
      }
    });
  }
});
