/**
 * The acceptance skip lint (`acceptance/harness/skip-lint.ts`): what it bans
 * and the capability gates it lets through.
 */

import { RuleTester } from 'eslint';
import { describe, it } from 'vitest';
import { noAcceptanceSkips } from '../harness/skip-lint.js';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
});

tester.run('acceptance/no-skips', noAcceptanceSkips, {
  valid: [
    // The capability gate on the registration: a visible skip.
    "it.skipIf(gate.skip)('builds', async () => { await build(); });",
    "it.runIf(hasDocker)('starts', () => { expect(start()).toBe(0); });",
    "describe.skipIf(gate.skip)('docker', () => { it('runs', () => {}); });",
    // A gate early return in a hook: the gated tests still report as skipped.
    'beforeAll(async () => { if (gate.skip) return; scaffold = await generate(); });',
    // A return that is not on a gate: an empty CI-step slot.
    "it('slot', () => { if (i >= steps.length) { expect(i).toBe(i); return; } run(i); });",
    // A gate early return in a helper the test calls, not in the test.
    "it('x', () => { const f = () => { if (gate.skip) return; }; f(); });",
    // `.skip` on something that is not a test API.
    "it.skipIf(caps.skip)('x', () => { expect(gate.skip).toBe(false); });",
  ],
  invalid: [
    {
      code: "it.skip('builds', () => {});",
      errors: [{ messageId: 'banned', data: { name: 'it.skip' } }],
    },
    {
      code: "describe.only('docker', () => {});",
      errors: [{ messageId: 'banned', data: { name: 'describe.only' } }],
    },
    {
      code: "test.todo('lint the bundle');",
      errors: [{ messageId: 'banned', data: { name: 'test.todo' } }],
    },
    {
      code: "it.concurrent.skip('builds', () => {});",
      errors: [{ messageId: 'banned', data: { name: 'it.skip' } }],
    },
    {
      code: "it('builds', async () => { if (gate.skip) return; await build(); });",
      errors: [{ messageId: 'gateReturn' }],
    },
    {
      code: "it.skipIf(x)('builds', function () { if (!docker || skipDocker) { return; } });",
      errors: [{ messageId: 'gateReturn' }],
    },
  ],
});
