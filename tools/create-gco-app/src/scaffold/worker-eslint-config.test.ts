/**
 * The worker template's `eslint.config.js` reads its D1 bindings from `src/worker.generated.ts`, so `add binding`
 * reaches the lint rules with no edit to the config. A clean scaffold lints green whether one database or all of them
 * are checked, so only the resolved config shows that every bound D1 reaches `local/schema-ownership`.
 */

import { copyFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import { afterAll, describe, expect, it } from 'vitest';
import { TEMPLATES_DIR } from './templates-dir.js';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');
const TEMPLATE = path.join(TEMPLATES_DIR, 'components', 'worker', 'base', 'eslint.config.js.eta');

const made: string[] = [];

afterAll(async () => {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A worker with the template's config and a generated bindings file binding `databases`. */
async function worker(databases: readonly string[]): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'cga-worker-eslint-config-test-')));
  made.push(dir);
  await mkdir(path.join(dir, 'src', 'users'), { recursive: true });
  await copyFile(TEMPLATE, path.join(dir, 'eslint.config.js'));
  await writeFile(path.join(dir, 'package.json'), '{ "type": "module" }\n');
  await symlink(path.join(PACKAGE_ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  const bindings = databases.map((db) => ({
    name: `DB_${db.toUpperCase()}`,
    kind: 'd1',
    to: db,
    package: `@d1/${db}`,
  }));
  await writeFile(
    path.join(dir, 'src', 'worker.generated.ts'),
    `export const bindings = ${JSON.stringify(bindings)} as const;\n`,
  );
  return dir;
}

/** The rules the worker's config gives a module source file. */
async function rulesFor(dir: string): Promise<Record<string, unknown>> {
  const eslint = new ESLint({ cwd: dir });
  const config = (await eslint.calculateConfigForFile(path.join(dir, 'src', 'users', 'repository.ts'))) as {
    rules?: Record<string, unknown>;
  };
  return config.rules ?? {};
}

describe('the worker eslint.config.js template', () => {
  it.each([
    { databases: ['main'], schemaPaths: ['@d1/main/schema'] },
    { databases: ['main', 'audit'], schemaPaths: ['@d1/main/schema', '@d1/audit/schema'] },
  ])('gives schema-ownership the schema path of every bound D1: $databases', async ({ databases, schemaPaths }) => {
    const rules = await rulesFor(await worker(databases));
    expect(rules['local/schema-ownership']).toEqual([2, expect.objectContaining({ schemaPaths })]);
    expect(rules['local/require-d1-session']).toEqual([2, expect.anything()]);
  }, 30_000);

  it('gives a worker with no D1 binding neither D1 rule', async () => {
    const rules = await rulesFor(await worker([]));
    expect(rules).not.toHaveProperty('local/schema-ownership');
    expect(rules).not.toHaveProperty('local/require-d1-session');
  }, 30_000);
});
