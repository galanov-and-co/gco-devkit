/**
 * Tests for migrate-in-schema-helpers rule
 *
 * An object's first migration creates it, so only the class shell's two schema paths run
 * Drizzle's migrator: `createSchema()`, which `createObject()` alone calls, and `upgradeSchema()`,
 * which migrates an object already set up. Caught: a value read of `migrate` imported from any
 * Drizzle migrator (`drizzle-orm/<driver>/migrator`), named, renamed or through a namespace, and a
 * re-export of it, anywhere but directly in those two module functions of `src/object-shell.ts`.
 * A type (`typeof migrate`) passes. Not traced: a dynamic `import()`. Test files are exempt, so
 * the seeded upgrade test calls the migrator directly.
 *
 * Imports the BUILT rule (dist/) — run `pnpm build` first (quality:local does).
 */

import * as tsParser from '@typescript-eslint/parser';
import { RuleTester } from 'eslint';
import { readFileSync } from 'node:fs';

import rule from '../../dist/plugin/rules/migrate-in-schema-helpers.js';

const tsRuleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

const SHELL = '/host/src/object-shell.ts';
const MODULE = '/host/src/rooms/service.ts';
const IMPORT = "import { migrate } from 'drizzle-orm/durable-sqlite/migrator';\n";

/** The class shell as gco-devkit#1818 generates it: `migrate` in its two schema helpers and one type. */
const shellSource = readFileSync(new URL('../fixtures/object-shell.ts.txt', import.meta.url), 'utf8');

tsRuleTester.run('migrate-in-schema-helpers', rule, {
  valid: [
    { filename: SHELL, code: shellSource },
    // The two schema helpers, exported or not
    {
      filename: SHELL,
      code: `${IMPORT}async function createSchema(state, ctx) { await migrate(drizzle(ctx.storage), state.migrations); }
export async function upgradeSchema(instance, ctx) { await migrate(drizzle(ctx.storage), stateOf(instance).migrations); }`,
    },
    // A type reads no migrator
    { filename: SHELL, code: `${IMPORT}export type ClassMigrations = Parameters<typeof migrate>[1];` },
    { filename: MODULE, code: `${IMPORT}type Migrate = typeof migrate;` },
    // A `migrate` that is not Drizzle's migrator
    { filename: MODULE, code: 'function migrate(rows) { return rows; } migrate([]);' },
    { filename: MODULE, code: "import { migrate } from '#/rooms/legacy.js'; migrate(rows);" },
    { filename: MODULE, code: 'await this.migrate(); await store.migrate();' },
    // A namespace destructured for something else, or a namespace of another module
    {
      filename: MODULE,
      code: "import * as m from 'drizzle-orm/durable-sqlite/migrator'; const { other } = m;",
    },
    { filename: MODULE, code: "import * as m from '#/rooms/legacy.js'; const { migrate } = m; migrate(rows);" },
    // The shell's helpers may destructure it too
    {
      filename: SHELL,
      code: "import * as m from 'drizzle-orm/durable-sqlite/migrator'; async function createSchema(db) { const { migrate } = m; await migrate(db, x); }",
    },
    // Drizzle's other migrator export is not the migrator
    { filename: MODULE, code: "import { readMigrationFiles } from 'drizzle-orm/migrator'; readMigrationFiles(config);" },
    // The seeded upgrade test calls the migrator directly
    {
      filename: '/host/tests/post-step.integration.test.ts',
      code: `${IMPORT}const before = { ...journal, entries: journal.entries.slice(0, -1) };
await migrate(db, { journal: before, migrations });
await migrate(db, { journal, migrations });`,
    },
    { filename: '/host/src/rooms/service.unit.test.ts', code: `${IMPORT}await migrate(db, migrations);` },
  ],

  invalid: [
    // A domain module starting a journal of its own
    {
      filename: MODULE,
      code: `${IMPORT}await migrate(drizzle(ctx.storage), migrations);`,
      errors: [{ messageId: 'migrate' }],
    },
    // Any Drizzle driver's migrator, renamed or through a namespace
    {
      filename: MODULE,
      code: `import { migrate as run } from 'drizzle-orm/d1/migrator';
import * as migrator from 'drizzle-orm/durable-sqlite/migrator';
await run(db, config);
await migrator.migrate(db, migrations);
await migrator['migrate'](db, migrations);`,
      errors: [{ messageId: 'migrate' }, { messageId: 'migrate' }, { messageId: 'migrate' }],
    },
    // Destructured from a namespace import, renamed or not
    {
      filename: MODULE,
      code: `import * as m from 'drizzle-orm/durable-sqlite/migrator';
const { migrate } = m;
const { migrate: run } = m;
await migrate(db, migrations);`,
      errors: [{ messageId: 'migrate' }, { messageId: 'migrate' }],
    },
    // Held, not called: it can still be called later
    {
      filename: MODULE,
      code: `${IMPORT}export const runMigrations = migrate;`,
      errors: [{ messageId: 'migrate' }],
    },
    // A re-export hands the migrator to any module
    {
      filename: MODULE,
      code: "export { migrate } from 'drizzle-orm/durable-sqlite/migrator';",
      errors: [{ messageId: 'migrate' }],
    },
    {
      filename: MODULE,
      code: "export { migrate as run } from 'drizzle-orm/durable-sqlite/migrator';",
      errors: [{ messageId: 'migrate' }],
    },
    {
      filename: MODULE,
      code: "export * from 'drizzle-orm/durable-sqlite/migrator';",
      errors: [{ messageId: 'migrate' }],
    },
    // Elsewhere in the shell: another function, a nested arrow in a helper, a class method
    {
      filename: SHELL,
      code: `${IMPORT}async function setUpObject(state, ctx) { await migrate(drizzle(ctx.storage), state.migrations); }
async function createSchema(state, ctx) { await [1].map(() => migrate(db, state.migrations)); }
class ObjectShell { async upgradeSchema() { await migrate(this.db, migrations); } }`,
      errors: [{ messageId: 'migrate' }, { messageId: 'migrate' }, { messageId: 'migrate' }],
    },
    // Functions of those names outside the shell
    {
      filename: MODULE,
      code: `${IMPORT}async function createSchema(db) { await migrate(db, migrations); }`,
      errors: [{ messageId: 'migrate' }],
    },
  ],
});
