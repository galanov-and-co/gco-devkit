// A fixture for `inventory.unit.test.ts`: tests a host gates off still list.
import { describe, expect, it } from 'vitest';

it('runs', () => {
  expect(true).toBe(true);
});
it.skipIf(true)('is gated off (SKIP T3: missing capability — Go toolchain)', () => {
  expect(true).toBe(true);
});
describe.skipIf(true)('a gated block', () => {
  it('is inside it', () => {
    expect(true).toBe(true);
  });
});
