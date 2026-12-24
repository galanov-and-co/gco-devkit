/**
 * Tests for no-set-alarm rule
 *
 * The scheduler package owns an object's one alarm, so no host code sets it: not a class, a
 * domain module or the class shell, which only deletes it in its erase. Caught: any `setAlarm`
 * read, written out (`storage.setAlarm(…)`, `storage['setAlarm']`) or destructured
 * (`const { setAlarm } = storage`), whatever it is read from. Test files are exempt.
 *
 * Imports the BUILT rule (dist/) — run `pnpm build` first (quality:local does).
 */

import * as tsParser from '@typescript-eslint/parser';
import { RuleTester } from 'eslint';
import { readFileSync } from 'node:fs';

import rule from '../../dist/plugin/rules/no-set-alarm.js';

const tsRuleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

const SHELL = '/host/src/object-shell.ts';
const MODULE = '/host/src/rooms/service.ts';

/** The class shell as gco-devkit#1818 generates it: it deletes the alarm and never sets it. */
const shellSource = readFileSync(new URL('../fixtures/object-shell.ts.txt', import.meta.url), 'utf8');

tsRuleTester.run('no-set-alarm', rule, {
  valid: [
    { filename: SHELL, code: shellSource },
    // Deleting or reading the alarm is not setting it
    { filename: SHELL, code: 'await ctx.storage.deleteAlarm(); await ctx.storage.getAlarm();' },
    // Work in the future goes through the scheduler
    { filename: MODULE, code: "await scheduleTask(object, 'expire', { at: Date.now() + 60_000 });" },
    // A computed key is a variable, not the method name
    { filename: MODULE, code: 'storage[method](Date.now());' },
    // Test files may arm the alarm to drive the scheduler
    {
      filename: '/host/src/rooms/service.unit.test.ts',
      code: 'await state.storage.setAlarm(Date.now());',
    },
    { filename: '/host/tests/scheduler.unit.test.js', code: 'const { setAlarm } = storage;' },
  ],

  invalid: [
    // In a domain module
    {
      filename: MODULE,
      code: 'await this.ctx.storage.setAlarm(Date.now() + 1000);',
      errors: [{ messageId: 'setAlarm' }],
    },
    // In the class shell too: the scheduler is the one owner
    {
      filename: SHELL,
      code: 'async function erase(state, ctx) { await ctx.storage.setAlarm(Date.now()); }',
      errors: [{ messageId: 'setAlarm' }],
    },
    // Whatever it is read from, and written as a string key
    {
      filename: MODULE,
      code: "const storage = this.ctx.storage; storage.setAlarm(at); storage['setAlarm'](at); this.db.$client.setAlarm(at);",
      errors: [{ messageId: 'setAlarm' }, { messageId: 'setAlarm' }, { messageId: 'setAlarm' }],
    },
    // Optional call and TypeScript wrappers
    {
      filename: MODULE,
      code: 'await storage?.setAlarm(at); await (storage as DurableObjectStorage).setAlarm(at);',
      errors: [{ messageId: 'setAlarm' }, { messageId: 'setAlarm' }],
    },
    // Held, not called: it can still be called later
    {
      filename: MODULE,
      code: 'const arm = storage.setAlarm.bind(storage); const { setAlarm } = storage; const { setAlarm: set } = ctx.storage;',
      errors: [{ messageId: 'setAlarm' }, { messageId: 'setAlarm' }, { messageId: 'setAlarm' }],
    },
  ],
});
