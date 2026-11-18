/**
 * The built CLI (`dist/cli.js generate`) with several schema directories: the exit code, the
 * message's lines, and the stop after a refused schema while an earlier schema keeps its
 * migration. stdin is ignored, as in CI; none of these cases asks drizzle-kit a question.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { cleanupDbs, makeDb, nextSecond, runCli, treeHash, writeSchema, type Db } from './helpers.js';

// Each case spawns drizzle-kit or wrangler, and the concurrent cases share a fleet slot's CPUs.
vi.setConfig({ testTimeout: 300_000 });

afterAll(cleanupDbs);

const count = (db: Db, schema: string): number =>
  readdirSync(db.migrationsDir(schema)).filter((f) => f.endsWith('.sql')).length;

function generateAll(db: Db): ReturnType<typeof runCli> {
  return runCli(db, ['generate']);
}

describe('d1-migrate generate (built CLI)', () => {
  it('exits 0 on acceptance; refuses a schema with the full message and stops there', async () => {
    const db = makeDb({ schemas: ['alpha', 'beta', 'gamma'] });
    writeSchema(db, 'rebuild-not-null-dropped', 1, 'cascade', 'alpha');
    writeSchema(db, 'add-with-rebuild', 1, 'cascade', 'beta');
    writeSchema(db, 'no-rebuild-add', 1, 'cascade', 'gamma');
    const first = generateAll(db);
    expect(first.code, first.stderr).toBe(0);
    expect([count(db, 'alpha'), count(db, 'beta'), count(db, 'gamma')]).toEqual([1, 1, 1]);

    await nextSecond(db);
    writeSchema(db, 'rebuild-not-null-dropped', 2, 'cascade', 'alpha');
    writeSchema(db, 'add-with-rebuild', 2, 'cascade', 'beta');
    writeSchema(db, 'no-rebuild-add', 2, 'cascade', 'gamma');
    const beta = treeHash(db.schemaDir('beta'));
    const gamma = treeHash(db.schemaDir('gamma'));
    const second = generateAll(db);
    expect(second.code).toBe(1);
    const lines = second.stderr.trimEnd().split('\n');
    expect(lines.slice(-3)[0]).toMatch(/^d1-migrate: refused beta\/migrations\/\d{14}_\w+\.sql$/);
    expect(lines.slice(-2)).toEqual([
      '  `users` is rebuilt and fills `x`, which it lacks before this migration',
      'Nothing was written for beta. Undo one of the two changes in schema.ts, run db:generate, redo it, run db:generate again.',
    ]);
    // alpha, generated before the refused schema, keeps its migration; gamma is not generated.
    expect(count(db, 'alpha')).toBe(2);
    expect(treeHash(db.schemaDir('beta'))).toEqual(beta);
    expect(treeHash(db.schemaDir('gamma'))).toEqual(gamma);
    expect(second.stdout).not.toContain('drizzle-kit generate: gamma');
  });

  it('names a refused drop with its referencing table and its way through', async () => {
    const db = makeDb();
    writeSchema(db, 'dropped-still-referenced', 1, 'set null');
    expect(generateAll(db).code).toBe(0);
    await nextSecond(db);
    writeSchema(db, 'dropped-still-referenced', 2, 'set null');
    const result = generateAll(db);
    expect(result.code).toBe(1);
    expect(result.stderr.trimEnd().split('\n').slice(-2)).toEqual([
      '  `parent` is dropped while `child` references it, which in D1 deletes or nulls their rows, or fails',
      "Nothing was written for public. Remove `child`'s key to `parent`, or `child` itself, in one db:generate run and drop `parent` in the next.",
    ]);
  });

  it('names every reason and each distinct way through when a migration is refused for several', async () => {
    const db = makeDb();
    writeSchema(db, 'referenced', 1);
    expect(generateAll(db).code).toBe(0);
    await nextSecond(db);
    // The parent rebuilt under its child, and an added column filled in the same rebuild.
    writeSchema(db, 'referenced', 2);
    const schema = path.join(db.schemaDir(), 'schema.ts');
    writeFileSync(schema, readFileSync(schema, 'utf8').replace("n: text('n').notNull()", "n: text('n').notNull(), x: text('x')"));
    const result = generateAll(db);
    expect(result.code).toBe(1);
    expect(result.stderr.trimEnd().split('\n').slice(-3)).toEqual([
      '  `parent` is rebuilt and fills `x`, which it lacks before this migration',
      '  `parent` is rebuilt while `child` references it, which in D1 deletes or nulls their rows, or fails',
      'Nothing was written for public. Undo one of the two changes in schema.ts, run db:generate, redo it, run db:generate again. See "Referenced tables" in the D1 how-to.',
    ]);
  });
});
