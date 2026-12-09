/**
 * Tests for storage-in-shell rule
 *
 * Product code reaches an object's storage through `this.db`, or the `db` of the object a hook
 * is given; only the class shell, `src/object-shell.ts`, touches `ctx.storage`. Caught: the
 * `storage` of `ctx` or of any `.ctx` (`this.ctx.storage`, `object.ctx.storage`), written out or
 * destructured, and Drizzle's raw client, `db.$client`, of any `db`. Not traced: storage passed
 * on under another name (`const c = this.ctx; c.storage`), or a `storage` destructured from a
 * parameter. Test files are exempt.
 *
 * Imports the BUILT rule (dist/) — run `pnpm build` first (quality:local does).
 */

import * as tsParser from '@typescript-eslint/parser';
import { RuleTester } from 'eslint';
import { readFileSync } from 'node:fs';

import rule from '../../dist/plugin/rules/storage-in-shell.js';

const tsRuleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

const SHELL = '/host/src/object-shell.ts';
const MODULE = '/host/src/rooms/repository.ts';
const CLASS = '/host/src/room.ts';

/** The class shell as gco-devkit#1818 generates it, every storage access in it. */
const shellSource = readFileSync(new URL('../fixtures/object-shell.ts.txt', import.meta.url), 'utf8');

tsRuleTester.run('storage-in-shell', rule, {
  valid: [
    // The class shell holds every storage access
    { filename: SHELL, code: shellSource },
    { filename: SHELL, code: 'function erase(ctx) { return ctx.storage.deleteAll(); }' },
    // The shell by a relative path, as a lint from the host's folder may give it, and by a Windows path
    { filename: 'src/object-shell.ts', code: 'ctx.storage.deleteAll();' },
    { filename: 'C:\\work\\host\\src\\object-shell.ts', code: 'ctx.storage.deleteAll();' },
    // A class reaches its storage through the shell's Drizzle database
    {
      filename: CLASS,
      code: 'class Room extends ObjectShell { async list() { return listItems(this.db); } }',
    },
    // A hook is given the object and reads its `db`
    { filename: CLASS, code: "const setup = async (object) => addItem(object.db, 'first');" },
    // `ctx` for something other than storage: the hibernation API
    {
      filename: CLASS,
      code: 'class Room extends ObjectShell { fetch() { this.ctx.acceptWebSocket(server); } }',
    },
    { filename: CLASS, code: 'const id = this.ctx.id.toString();' },
    // A `storage` that is not the object's
    { filename: MODULE, code: 'const value = window.localStorage; const s = options.storage;' },
    { filename: MODULE, code: 'const { storage } = options;' },
    // A computed key is a variable, not the property name
    { filename: MODULE, code: 'const s = ctx[key];' },
    // A type names no storage access
    { filename: MODULE, code: 'type Storage = DurableObjectState["storage"];' },
    // Test files drive the machinery directly
    { filename: '/host/src/rooms/repository.unit.test.ts', code: 'ctx.storage.sql.exec("SELECT 1");' },
    { filename: '/host/tests/room.integration.test.ts', code: 'const { storage } = this.ctx;' },
  ],

  invalid: [
    // `ctx.storage` in a domain module
    {
      filename: MODULE,
      code: 'await ctx.storage.deleteAll();',
      errors: [{ messageId: 'storage' }],
    },
    // Through the object's own `ctx`
    {
      filename: CLASS,
      code: "class Room extends ObjectShell { put() { this.ctx.storage.kv.put('k', 1); } }",
      errors: [{ messageId: 'storage' }],
    },
    // Through the object a hook is given
    {
      filename: CLASS,
      code: 'const setup = (object) => object.ctx.storage.sql.exec("SELECT 1");',
      errors: [{ messageId: 'storage' }],
    },
    // Written out as a string key
    {
      filename: MODULE,
      code: "const s = ctx['storage']; const t = this.ctx[`storage`];",
      errors: [{ messageId: 'storage' }, { messageId: 'storage' }],
    },
    // TypeScript value wrappers change nothing
    {
      filename: MODULE,
      code: 'const s = (this.ctx as DurableObjectState).storage; const t = this.ctx!.storage; const u = this.ctx?.storage;',
      errors: [{ messageId: 'storage' }, { messageId: 'storage' }, { messageId: 'storage' }],
    },
    // Destructured from `ctx`, from `this.ctx`, or from `this` in one pattern
    {
      filename: MODULE,
      code: 'const { storage } = ctx; const { storage: s } = this.ctx; const { ctx: { storage: t } } = this;',
      errors: [{ messageId: 'storage' }, { messageId: 'storage' }, { messageId: 'storage' }],
    },
    // Drizzle's raw client is the storage under another name
    {
      filename: CLASS,
      code: 'class Room extends ObjectShell { raw() { return this.db.$client.sql.exec("SELECT 1"); } }',
      errors: [{ messageId: 'client' }],
    },
    {
      filename: MODULE,
      code: 'export const raw = (db) => db.$client; const setup = (object) => object.db.$client;',
      errors: [{ messageId: 'client' }, { messageId: 'client' }],
    },
    {
      filename: CLASS,
      code: 'const { $client } = this.db; const { db: { $client: raw } } = object;',
      errors: [{ messageId: 'client' }, { messageId: 'client' }],
    },
    // A file named like the shell elsewhere is not the shell
    {
      filename: '/host/src/rooms/object-shell.ts',
      code: 'ctx.storage.deleteAll();',
      errors: [{ messageId: 'storage' }],
    },
    // A test-looking name that is not a test file
    {
      filename: '/host/src/rooms/test-helpers.ts',
      code: 'ctx.storage.deleteAll();',
      errors: [{ messageId: 'storage' }],
    },
  ],
});
