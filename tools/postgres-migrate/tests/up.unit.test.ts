import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GOOSE_VERSION, gooseCommand, gooseFailure, systemGoose } from '../src/goose.js';
import { selectSchemas, upSection } from '../src/schemas.js';
import { parseUpArgs, readMigrationUrl, status, up } from '../src/up.js';

let root: string;

function schemaDir(name: string, migrations: Record<string, string> = {}): void {
  mkdirSync(path.join(root, name, 'migrations'), { recursive: true });
  writeFileSync(path.join(root, name, 'schema.sql'), '');
  for (const [file, sql] of Object.entries(migrations)) {
    writeFileSync(path.join(root, name, 'migrations', file), sql);
  }
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'postgres-migrate-test-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('readMigrationUrl', () => {
  it('reads the URL from MIGRATION_DB_URL in the secrets directory, trimmed', () => {
    writeFileSync(path.join(root, 'MIGRATION_DB_URL'), 'postgres://m@db:5432/app\n');
    expect(readMigrationUrl(root)).toBe('postgres://m@db:5432/app');
  });

  it('refuses a missing file by its path', () => {
    expect(() => readMigrationUrl(root)).toThrow(
      `${path.join(root, 'MIGRATION_DB_URL')} could not be read (ENOENT)`,
    );
  });

  it('refuses an empty file by its path', () => {
    writeFileSync(path.join(root, 'MIGRATION_DB_URL'), '\n');
    expect(() => readMigrationUrl(root)).toThrow(`${path.join(root, 'MIGRATION_DB_URL')} is empty`);
  });

  it('reads /run/secrets by default', () => {
    expect(() => readMigrationUrl()).toThrow('/run/secrets/MIGRATION_DB_URL could not be read');
  });
});

describe('parseUpArgs', () => {
  it('takes --schemas a,b and --schemas=a,b', () => {
    expect(parseUpArgs(['--schemas', 'a,b'])).toBe('a,b');
    expect(parseUpArgs(['--schemas=a'])).toBe('a');
  });

  it('refuses up without --schemas, and any other argument', () => {
    expect(() => parseUpArgs([])).toThrow('up needs --schemas a,b');
    expect(() => parseUpArgs(['--schemas'])).toThrow('--schemas needs a value');
    expect(() => parseUpArgs(['production'])).toThrow('unknown argument "production"');
  });
});

describe('selectSchemas', () => {
  it('returns the named schemas in the order given', () => {
    schemaDir('billing');
    schemaDir('users');
    expect(selectSchemas(root, 'users,billing')).toEqual(['users', 'billing']);
  });

  it('refuses a name that is not a schema directory, and a repeated name', () => {
    schemaDir('billing');
    mkdirSync(path.join(root, 'node_modules'));
    expect(() => selectSchemas(root, 'billing,ghost')).toThrow(
      '--schemas names "ghost", which is not a schema directory (schema.sql and migrations/) of this database package; it has: billing',
    );
    expect(() => selectSchemas(root, 'billing,billing')).toThrow('names "billing" twice');
    expect(() => selectSchemas(root, 'billing,')).toThrow('comma-separated list');
  });
});

describe('up', () => {
  it('runs goose for only the given schemas, in name order, each with its version table inside it', () => {
    schemaDir('billing', { '20260101000000_billing__init.sql': '-- +goose Up\nSELECT 1;\n' });
    schemaDir('users', { '20260101000001_users__init.sql': '-- +goose Up\nSELECT 1;\n' });
    schemaDir('audit', { '20260101000002_audit__init.sql': '-- +goose Up\nSELECT 1;\n' });
    const calls: [string[], string | undefined][] = [];
    up(root, ['users', 'billing'], 'postgres://u', (args, dbUrl) => calls.push([args, dbUrl]));
    expect(calls).toEqual([
      [['-dir', path.join(root, 'billing', 'migrations'), '-table', 'billing.goose_version', 'up'], 'postgres://u'],
      [['-dir', path.join(root, 'users', 'migrations'), '-table', 'users.goose_version', 'up'], 'postgres://u'],
    ]);
  });

  it("applies the schemas in the order the Go migration program does (go/testdata/schema-order.json)", () => {
    const fixture = JSON.parse(
      readFileSync(new URL('../go/testdata/schema-order.json', import.meta.url), 'utf-8'),
    ) as { cases: { given: string[]; applied: string[] }[] };
    expect(fixture.cases.length).toBeGreaterThan(0);
    for (const { given, applied } of fixture.cases) {
      rmSync(root, { recursive: true, force: true });
      for (const schema of given) {
        schemaDir(schema, { [`20260101000000_${schema}__init.sql`]: '-- +goose Up\nSELECT 1;\n' });
      }
      const order: string[] = [];
      up(root, given, 'postgres://u', (args) => order.push(args[3]!.replace(/\.goose_version$/, '')));
      expect(order, `given ${given.join(',')}`).toEqual(applied);
    }
  });

  it('skips a schema with no migration yet, which goose would refuse', () => {
    schemaDir('billing');
    const calls: string[][] = [];
    up(root, ['billing'], 'postgres://u', (args) => calls.push(args));
    expect(calls).toEqual([]);
  });

  it("hands goose the URL in its environment, and a failing goose's error never carries it", () => {
    schemaDir('main', { '20260101000000_main__init.sql': '-- +goose Up\nSELECT 1;\n' });
    const bin = path.join(root, 'bin');
    const seen = path.join(root, 'seen');
    mkdirSync(bin);
    // A goose at the pinned version that answers --version, records what it was given, and fails every command.
    writeFileSync(
      path.join(bin, 'goose'),
      `#!/bin/sh\n[ "$1" = --version ] && { echo "goose version: ${GOOSE_VERSION}"; exit 0; }\nprintf '%s\\n' "argv=$*" "driver=$GOOSE_DRIVER" "dbstring=$GOOSE_DBSTRING" > '${seen}'\nexit 3\n`,
    );
    chmodSync(path.join(bin, 'goose'), 0o755);
    vi.stubEnv('PATH', `${bin}:${process.env['PATH'] ?? ''}`);
    const url = 'postgres://migrator:s3cret-pw@db:5432/app';
    try {
      let message = '';
      try {
        up(root, ['main'], url, systemGoose());
      } catch (err) {
        message = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
      }
      expect(message).toContain('Schema main: goose up failed (exit code 3)');
      expect(message).not.toContain('s3cret-pw');
      const recorded = readFileSync(seen, 'utf-8');
      expect(recorded).toContain(`dbstring=${url}`);
      expect(recorded).toContain('driver=postgres');
      expect(recorded).not.toMatch(/^argv=.*s3cret-pw/m);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('status', () => {
  it('runs goose status per schema in name order, a failure named by its schema', () => {
    schemaDir('main');
    schemaDir('billing');
    const calls: string[] = [];
    expect(() =>
      status(root, ['main', 'billing'], 'postgres://u', (args) => {
        calls.push(args[1]!);
        if (args.includes('main.goose_version')) throw new Error('goose status failed (exit code 4)');
      }),
    ).toThrow('Schema main: goose status failed (exit code 4)');
    expect(calls).toEqual([path.join(root, 'billing', 'migrations'), path.join(root, 'main', 'migrations')]);
  });
});

describe('goose errors', () => {
  it("name goose's command, not its last argument", () => {
    expect(gooseCommand(['-dir', 'd', 'create', 'main__notes', 'sql'])).toBe('create');
    expect(gooseCommand(['-dir', 'd', '-table', 'main.goose_version', 'up'])).toBe('up');
  });

  it('give the exit code, the signal, or why goose did not start, never "signal null"', () => {
    expect(gooseFailure({ status: 3, signal: null })).toBe('exit code 3');
    expect(gooseFailure({ status: null, signal: 'SIGTERM' })).toBe('signal SIGTERM');
    expect(gooseFailure({ status: null, signal: null, code: 'ENOENT' })).toBe('it did not start: ENOENT');
  });
});

describe('upSection', () => {
  it('returns the lines between -- +goose Up and -- +goose Down', () => {
    const file = path.join(root, 'm.sql');
    writeFileSync(file, '-- +goose Up\n-- +goose StatementBegin\nCREATE TABLE t ();\n-- +goose StatementEnd\n-- +goose Down\nDROP TABLE t;\n');
    expect(upSection(file)).toBe('-- +goose StatementBegin\nCREATE TABLE t ();\n-- +goose StatementEnd');
  });

  it('refuses a file with no Up annotation', () => {
    const file = path.join(root, 'm.sql');
    writeFileSync(file, 'CREATE TABLE t ();\n');
    expect(() => upSection(file)).toThrow('no "-- +goose Up" annotation');
  });
});
