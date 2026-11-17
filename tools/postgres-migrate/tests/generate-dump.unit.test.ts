import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { generateFiles } from '../src/generate.js';

// pg_dump fails on nothing a migration can write, so the failure is injected.
vi.mock('@electric-sql/pglite-tools/pg_dump', () => ({
  pgDump: () => Promise.reject(new Error('pg_dump: error: query failed')),
}));

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'postgres-migrate-dump-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it('names the schema and its last migration when pg_dump fails', async () => {
  mkdirSync(path.join(root, 'main', 'migrations'), { recursive: true });
  writeFileSync(path.join(root, 'main', 'schema.sql'), '');
  writeFileSync(
    path.join(root, 'main', 'migrations', '20260101000000_main__a.sql'),
    '-- +goose Up\nCREATE TABLE main.a (id int);\n',
  );
  writeFileSync(
    path.join(root, 'main', 'migrations', '20260102000000_main__b.sql'),
    '-- +goose Up\nCREATE TABLE main.b (id int);\n',
  );
  await expect(generateFiles(root)).rejects.toThrow(
    `${path.join('main', 'schema.sql')}: pg_dump failed, after ${path.join('main', 'migrations', '20260102000000_main__b.sql')}: pg_dump: error: query failed`,
  );
});
