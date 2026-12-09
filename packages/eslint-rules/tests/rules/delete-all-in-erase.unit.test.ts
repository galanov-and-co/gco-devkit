/**
 * Tests for delete-all-in-erase rule
 *
 * `deleteAll()` wipes an object, and only the class shell's erase deletes the external data and
 * the alarm first, then the storage, then marks the object not set up. So `deleteAll` may sit
 * only directly in the module function `erase` of `src/object-shell.ts`. Caught: any `deleteAll`
 * read, written out or destructured, whatever it is read from. A nested function or arrow inside
 * `erase` is not `erase`. Test files are exempt.
 *
 * Imports the BUILT rule (dist/) — run `pnpm build` first (quality:local does).
 */

import * as tsParser from '@typescript-eslint/parser';
import { RuleTester } from 'eslint';
import { readFileSync } from 'node:fs';

import rule from '../../dist/plugin/rules/delete-all-in-erase.js';

const tsRuleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

const SHELL = '/host/src/object-shell.ts';
const MODULE = '/host/src/rooms/service.ts';

/** The class shell as gco-devkit#1818 generates it: its one `deleteAll()` sits in `erase`. */
const shellSource = readFileSync(new URL('../fixtures/object-shell.ts.txt', import.meta.url), 'utf8');

tsRuleTester.run('delete-all-in-erase', rule, {
  valid: [
    { filename: SHELL, code: shellSource },
    // The erase helper, exported or not, through any name for the storage
    {
      filename: SHELL,
      code: 'async function erase(state, ctx) { await ctx.storage.deleteAlarm(); await ctx.storage.deleteAll(); }',
    },
    { filename: SHELL, code: 'export async function erase(ctx) { const { deleteAll } = ctx.storage; }' },
    // Deleting one key, or the alarm, is not wiping the object
    { filename: MODULE, code: "await this.ctx.storage.delete('k'); await storage.deleteAlarm();" },
    // A computed key is a variable, not the method name
    { filename: MODULE, code: 'storage[method]();' },
    // Test files may wipe an object
    {
      filename: '/host/src/rooms/service.unit.test.ts',
      code: 'await state.storage.deleteAll();',
    },
  ],

  invalid: [
    // A domain module wiping storage
    {
      filename: MODULE,
      code: 'await ctx.storage.deleteAll();',
      errors: [{ messageId: 'deleteAll' }],
    },
    // A class method, even named `erase`
    {
      filename: '/host/src/room.ts',
      code: 'class Room extends ObjectShell { async erase() { await this.ctx.storage.deleteAll(); } }',
      errors: [{ messageId: 'deleteAll' }],
    },
    // A function named `erase` outside the shell
    {
      filename: MODULE,
      code: 'async function erase(ctx) { await ctx.storage.deleteAll(); }',
      errors: [{ messageId: 'deleteAll' }],
    },
    // Elsewhere in the shell: another function, a nested arrow in `erase`, module level
    {
      filename: SHELL,
      code: [
        'async function eraseSetUp(state, ctx) { await ctx.storage.deleteAll(); }',
        'async function erase(state, ctx) { await Promise.all([1].map(() => ctx.storage.deleteAll())); }',
        'const wipe = (ctx) => ctx.storage.deleteAll();',
        'class ObjectShell { async eraseObject() { await this.ctx.storage.deleteAll(); } }',
      ].join('\n'),
      errors: [
        { messageId: 'deleteAll' },
        { messageId: 'deleteAll' },
        { messageId: 'deleteAll' },
        { messageId: 'deleteAll' },
      ],
    },
    // Inside a block function declared in `erase`
    {
      filename: SHELL,
      code: 'async function erase(ctx) { async function inner() { await ctx.storage.deleteAll(); } }',
      errors: [{ messageId: 'deleteAll' }],
    },
    // Written as a string key, destructured, or held
    {
      filename: MODULE,
      code: "storage['deleteAll'](); const { deleteAll } = storage; const wipe = storage.deleteAll.bind(storage);",
      errors: [{ messageId: 'deleteAll' }, { messageId: 'deleteAll' }, { messageId: 'deleteAll' }],
    },
    // Optional call and TypeScript wrappers
    {
      filename: MODULE,
      code: 'await storage?.deleteAll(); await (storage as DurableObjectStorage).deleteAll();',
      errors: [{ messageId: 'deleteAll' }, { messageId: 'deleteAll' }],
    },
  ],
});
