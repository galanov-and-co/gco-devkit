import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MIGRATION_TEMPLATE, newMigration, nextVersion } from '../src/new.js';

let root: string;
const at = new Date('2026-10-17T12:34:56.789Z');

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'postgres-migrate-new-'));
  mkdirSync(path.join(root, 'billing', 'migrations'), { recursive: true });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const migrations = (): string[] => readdirSync(path.join(root, 'billing', 'migrations')).sort();

describe('newMigration', () => {
  it('names the file <version>_<schema>__<description>.sql, keeping the double underscore', () => {
    const file = newMigration(root, 'billing', ['create', 'invoices'], at);
    expect(file).toBe(path.join(root, 'billing', 'migrations', '20261017123456_billing__create_invoices.sql'));
    // gco-doctor's db-structure rule, for this schema.
    expect(migrations()).toEqual(['20261017123456_billing__create_invoices.sql']);
    expect(migrations()[0]).toMatch(/^\d+_billing__.+\.sql$/);
  });

  it("writes goose's sql template", () => {
    const file = newMigration(root, 'billing', ['create_invoices'], at);
    expect(readFileSync(file, 'utf-8')).toBe(MIGRATION_TEMPLATE);
    expect(MIGRATION_TEMPLATE).toMatch(/^-- \+goose Up\n[\s\S]*\n-- \+goose Down\n/);
  });

  it('gives a second migration in the same second the next version, and overwrites nothing', () => {
    newMigration(root, 'billing', ['a'], at);
    newMigration(root, 'billing', ['b'], at);
    expect(migrations()).toEqual(['20261017123456_billing__a.sql', '20261017123457_billing__b.sql']);
  });

  it('sorts after an existing migration whose version is newer than the clock', () => {
    writeFileSync(path.join(root, 'billing', 'migrations', '20991231000000_billing__later.sql'), '');
    newMigration(root, 'billing', ['next'], at);
    expect(migrations()).toEqual(['20991231000000_billing__later.sql', '20991231000001_billing__next.sql']);
  });

  it('refuses a description with anything but letters, digits and _', () => {
    for (const parts of [['add-index'], ['x/y'], ['..'], ['a b']]) {
      expect(() => newMigration(root, 'billing', parts, at)).toThrow(
        `new billing: the description "${parts.join(' ')}" may hold only letters, digits and _`,
      );
    }
    expect(migrations()).toEqual([]);
  });

  it('refuses a schema argument that is not a schema name, and writes nothing', () => {
    for (const schema of ['Billing', '1billing', '_billing', 'bill-ing', '../billing', 'billing/x', 'bil ling', '']) {
      expect(() => newMigration(root, schema, ['x'], at), JSON.stringify(schema)).toThrow(
        `new: schema "${schema}" is not a schema name: lowercase letters, digits and _, starting with a letter`,
      );
    }
    expect(migrations()).toEqual([]);
  });

  it('refuses a schema with no migrations directory, by its path', () => {
    expect(() => newMigration(root, 'audit', ['x'], at)).toThrow(
      `new audit: ${path.join(root, 'audit', 'migrations')} does not exist. Add the schema first (create-gco-app add schema).`,
    );
  });
});

describe('nextVersion', () => {
  it('takes one past the newest of several versions, wherever it sits in the listing', () => {
    const listing = ['20991231000005_billing__b.sql', '20991231000009_billing__c.sql', '20991231000001_billing__a.sql'];
    expect(nextVersion(listing, at)).toBe('20991231000010');
    expect(nextVersion([...listing].sort(), at)).toBe('20991231000010');
    expect(nextVersion([...listing].sort().reverse(), at)).toBe('20991231000010');
  });

  it('ignores files that are not versioned migrations', () => {
    expect(nextVersion(['.gitkeep', 'notes.md', 'x.sql'], at)).toBe('20261017123456');
  });
});
