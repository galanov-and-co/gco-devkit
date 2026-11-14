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
    // A row registrar gated on the registration.
    "const rows = rowGate('worker', battery, it); rows('k').skipIf(gate.skip)('t', async () => { await run(); });",
    // Gate conditions the suite uses: a name that says skip, gate or has.
    "it.skipIf(boundSkip)('x', () => {}); it.skipIf(buildGate.skip)('y', () => {}); it.runIf(hasDocker)('z', () => {});",
    "describe.runIf(gate.missing.length === 0)('d', () => {});",
    // A named function that is not a test body may return on a gate.
    "function helper() { if (gate.skip) return; } it('x', () => { helper(); });",
    // `.skipIf` on something that is not a test API.
    'rollout.skipIf(true);',
    // The right way round: run where the capability is present.
    "it.runIf(!gate.skip)('x', () => {}); it.skipIf(!hasDocker)('y', () => {});",
    // A name that says neither absence nor presence, and a call's own literal argument.
    "it.runIf(noSkip)('x', () => {}); it.skipIf(need(gate, { strict: true }) && gate.skip)('y', () => {});",
    "it.skipIf(gate.skip || rows.length === 0)('x', () => {});",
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
      code: "it.skipIf(gate.skip)('builds', function () { if (!docker || skipDocker) { return; } });",
      errors: [{ messageId: 'gateReturn' }],
    },
    // A row registrar: the gate return, and a banned modifier, on `rows(...)`.
    {
      code: "const rows = rowGate('worker', battery, it); rows('k').skipIf(gate.skip)('t', () => { if (gate.skip) return; });",
      errors: [{ messageId: 'gateReturn' }],
    },
    {
      code: "const rows = rowGate('worker', battery, it); rows('k').skip('t', () => {});",
      errors: [{ messageId: 'banned', data: { name: 'it.skip' } }],
    },
    // The `.runIf` forms.
    {
      code: "it.runIf(hasDocker)('t', () => { if (!hasDocker) return; });",
      errors: [{ messageId: 'gateReturn' }],
    },
    // A gate condition that turns the test off on every capable host.
    {
      code: "it.skipIf(!gate.skip)('x', () => {});",
      errors: [{ messageId: 'inverted', data: { name: 'skipIf' } }],
    },
    {
      code: "it.runIf(dockerGate.skip)('x', () => {});",
      errors: [{ messageId: 'inverted', data: { name: 'runIf' } }],
    },
    {
      code: "it.skipIf(gate.skip || true)('x', () => {});",
      errors: [{ messageId: 'constant', data: { name: 'skipIf' } }],
    },
    ...[
      "it.skipIf(gate.skip || 1)('x', () => {});",
      "it.skipIf(gate.skip || !0)('x', () => {});",
    ].map((code) => ({ code, errors: [{ messageId: 'constant', data: { name: 'skipIf' } }] })),
    ...[
      "it.skipIf(hasDocker)('x', () => {});",
      "it.skipIf(!gate.skip && ready)('x', () => {});",
    ].map((code) => ({ code, errors: [{ messageId: 'inverted', data: { name: 'skipIf' } }] })),
    ...[
      "it.runIf(!hasDocker)('x', () => {});",
      "it.runIf(gate.missing.length > 0)('x', () => {});",
    ].map((code) => ({ code, errors: [{ messageId: 'inverted', data: { name: 'runIf' } }] })),
    ...[
      "it.skipIf(gate.missing.length === 0)('x', () => {});",
      "it.skipIf(gate.missing.length == 0)('x', () => {});",
      "it.skipIf(gate.missing.length < 1)('x', () => {});",
    ].map((code) => ({ code, errors: [{ messageId: 'inverted', data: { name: 'skipIf' } }] })),
    // skipIf and runIf whose condition reads no gate.
    {
      code: "it.skipIf(true)('builds', () => {});",
      errors: [{ messageId: 'ungated', data: { name: 'skipIf' } }],
    },
    {
      code: "describe.runIf(false)('docker', () => {});",
      errors: [{ messageId: 'ungated', data: { name: 'runIf' } }],
    },
    {
      code: "it.skipIf(process.env['CI'] === 'true')('x', () => {});",
      errors: [{ messageId: 'ungated', data: { name: 'skipIf' } }],
    },
    {
      code: "const rows = rowGate('worker', battery, it); rows('k').skipIf(x)('t', () => {});",
      errors: [{ messageId: 'ungated', data: { name: 'skipIf' } }],
    },
    // Gates whose names do not say skip, and the else branch.
    {
      code: "it('t', () => { if (gate.missing.length > 0) return; run(); });",
      errors: [{ messageId: 'gateReturn' }],
    },
    {
      code: "it('t', () => { if (!gate.skip) { run(); } else { return; } });",
      errors: [{ messageId: 'gateReturn' }],
    },
    // A named body, a const body, and an aliased test API.
    {
      code: "function body() { if (gate.skip) return; run(); } it('t', body);",
      errors: [{ messageId: 'gateReturn' }],
    },
    {
      code: "const body = async () => { if (skip) return; }; test('t', body);",
      errors: [{ messageId: 'gateReturn' }],
    },
    {
      code: "const t = it; t.skip('x', () => {}); t('y', () => { if (gate.skip) return; });",
      errors: [
        { messageId: 'banned', data: { name: 'it.skip' } },
        { messageId: 'gateReturn' },
      ],
    },
  ],
});
