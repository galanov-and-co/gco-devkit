/**
 * The worker template's `eslint.config.js` reads its D1 bindings from `src/worker.generated.ts`, so `add binding`
 * reaches the lint rules with no edit to the config. A clean scaffold lints green whether one database or all of them
 * are checked, so only the resolved config shows that every bound D1 reaches `local/schema-ownership`. So it is with
 * `local/keep-objects-asleep` and the lifecycle rules: a clean host breaks none, so only the resolved config shows which
 * files they cover.
 */

import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import { afterAll, describe, expect, it } from 'vitest';
import { renderTemplate, type WorkerRole } from '../engine/template.js';
import { fixtureContext } from '../engine/template-fixture.js';
import { TEMPLATES_DIR } from './templates-dir.js';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');
const TEMPLATE = path.join(TEMPLATES_DIR, 'components', 'worker', 'base', 'eslint.config.js.eta');

const made: string[] = [];

afterAll(async () => {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * The rules that keep a host's lifecycle machinery in its class shell, on for the same files as `keep-objects-asleep`.
 */
const LIFECYCLE_RULES = [
  'local/storage-in-shell',
  'local/no-set-alarm',
  'local/delete-all-in-erase',
  'local/migrate-in-schema-helpers',
] as const;

/** The worker's list of cross-module queries, one entry long. */
const QUERIES = [
  {
    file: 'orders/list.ts',
    function: 'listOrders',
    tables: ['users__profile'],
    reason: 'one read',
  },
];

/** A non-D1 binding row, the shape the generated list gives a Durable Object binding. */
const TENANT_OBJECT = {
  name: 'TENANT',
  kind: 'durable-object',
  to: 'tenant',
  package: '@do/tenant',
} as const;

/**
 * A worker with the template's config rendered for `role` and a generated bindings file binding `databases`, then
 * `others`.
 */
async function worker(
  databases: readonly string[],
  others: readonly object[] = [],
  role: WorkerRole = 'http',
): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'cga-worker-eslint-config-test-')));
  made.push(dir);
  await mkdir(path.join(dir, 'src', 'users'), { recursive: true });
  await writeFile(
    path.join(dir, 'eslint.config.js'),
    await renderTemplate(TEMPLATE, { ...fixtureContext, role }),
  );
  await writeFile(path.join(dir, 'package.json'), '{ "type": "module" }\n');
  await symlink(path.join(PACKAGE_ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  const bindings = [
    ...databases.map((db) => ({
      name: `DB_${db.toUpperCase()}`,
      kind: 'd1',
      to: db,
      package: `@d1/${db}`,
    })),
    ...others,
  ];
  await writeFile(
    path.join(dir, 'src', 'worker.generated.ts'),
    `export const bindings = ${JSON.stringify(bindings)} as const;\n`,
  );
  await mkdir(path.join(dir, 'tests'));
  await writeFile(
    path.join(dir, 'tests', 'cross-module-queries.ts'),
    `export const crossModuleQueries = ${JSON.stringify(QUERIES)};\n`,
  );
  return dir;
}

/** The rules the worker's config gives `file`, a module source file by default. */
async function rulesFor(
  dir: string,
  file = path.join('src', 'users', 'repository.ts'),
): Promise<Record<string, unknown>> {
  const eslint = new ESLint({ cwd: dir });
  const config = (await eslint.calculateConfigForFile(path.join(dir, file))) as {
    rules?: Record<string, unknown>;
  };
  return config.rules ?? {};
}

describe('the worker eslint.config.js template', () => {
  it.each([
    { databases: ['main'], others: [], schemaPaths: ['@d1/main/schema'] },
    // A binding of another kind carries a package too; only the D1s' schema paths reach the rule.
    {
      databases: ['main', 'audit'],
      others: [TENANT_OBJECT],
      schemaPaths: ['@d1/main/schema', '@d1/audit/schema'],
    },
  ])(
    'gives schema-ownership the schema path of every bound D1 and the listed queries: $databases',
    async (row) => {
      const { databases, others, schemaPaths } = row;
      const rules = await rulesFor(await worker(databases, others));
      expect(rules['local/schema-ownership']).toEqual([
        2,
        expect.objectContaining({ schemaPaths, crossModuleQueries: QUERIES }),
      ]);
      expect(rules['local/require-d1-session']).toEqual([2, expect.anything()]);
    },
    30_000,
  );

  // A host of Durable Object classes: its modules import their schema as `#schema/<module>`, so the rule holds with
  // no D1 binding, and `require-d1-session` only with one.
  it.each([
    { databases: [], schemaPaths: ['#schema'], session: false },
    { databases: ['main'], schemaPaths: ['#schema', '@d1/main/schema'], session: true },
  ])(
    'gives a host schema-ownership over #schema and every bound D1: $databases',
    async (row) => {
      const rules = await rulesFor(await worker(row.databases, [], 'durable-object'));
      expect(rules['local/schema-ownership']).toEqual([
        2,
        expect.objectContaining({ schemaPaths: row.schemaPaths, crossModuleQueries: QUERIES }),
      ]);
      if (row.session) expect(rules['local/require-d1-session']).toEqual([2, expect.anything()]);
      else expect(rules).not.toHaveProperty('local/require-d1-session');
    },
    30_000,
  );

  // A host's source but its entry is object code: its classes, their modules and the shell. A timer or a standard
  // WebSocket there keeps an object awake, so `keep-objects-asleep` is on for it, and off for the entry, the stateless
  // Worker's default export, for the host's tests and for every file of an HTTP worker.
  // The lifecycle rules cover the same files: the shell itself included, since each rule knows the shell's allowed
  // places.
  it.each([
    path.join('src', 'tenant.ts'),
    path.join('src', 'users', 'repository.ts'),
    path.join('src', 'object-shell.ts'),
  ])(
    'keeps objects asleep and the lifecycle in the shell in a host source file: %s',
    async (file) => {
      const rules = await rulesFor(await worker([], [], 'durable-object'), file);
      expect(rules['local/keep-objects-asleep']).toEqual([2]);
      for (const rule of LIFECYCLE_RULES) expect(rules[rule]).toEqual([2]);
    },
    30_000,
  );

  it.each([
    { role: 'durable-object', file: path.join('tests', 'tenant.unit.test.ts') },
    { role: 'durable-object', file: path.join('tests', 'helpers', 'test-objects.ts') },
    { role: 'durable-object', file: path.join('src', 'users', 'repository.unit.test.ts') },
    { role: 'durable-object', file: path.join('src', 'index.ts') },
    { role: 'http', file: path.join('src', 'index.ts') },
    { role: 'http', file: path.join('src', 'users', 'repository.ts') },
  ] as const)(
    'leaves keep-objects-asleep and the lifecycle rules off outside object code: $role $file',
    async ({ role, file }) => {
      const rules = await rulesFor(await worker([], [], role), file);
      expect(rules).not.toHaveProperty('local/keep-objects-asleep');
      for (const rule of LIFECYCLE_RULES) expect(rules).not.toHaveProperty(rule);
    },
    30_000,
  );

  it('gives an HTTP worker with no D1 binding neither D1 rule', async () => {
    const rules = await rulesFor(await worker([], [], 'http'));
    expect(rules).not.toHaveProperty('local/schema-ownership');
    expect(rules).not.toHaveProperty('local/require-d1-session');
  }, 30_000);
});
