/**
 * `rowGate`'s three collection-time throws (harness/t3.ts): a key declared
 * twice, a key registered but not declared, a key registered twice, and a
 * declared row the file never registers.
 */

import { describe, expect, it } from 'vitest';
import { rowGate, type RowRegistrar, type T3Row } from './t3.js';

const ROWS: readonly T3Row[] = [
  { key: 'build:p2', check: 'build', laterInstances: true },
  { key: 'build:p3', check: 'build', laterInstances: false },
];

const registered: string[] = [];
const testApi: RowRegistrar = {
  skipIf: () => (name: string) => {
    registered.push(name);
  },
};

describe('rowGate', () => {
  it('registers every declared row once under the full battery, and only later-instance rows otherwise', () => {
    registered.length = 0;
    const full = rowGate('frontend', 'full', testApi, ROWS);
    full('build:p2').skipIf(false)('p2', () => undefined);
    full('build:p3').skipIf(false)('p3', () => undefined);
    expect(() => full.assertComplete()).not.toThrow();
    expect(registered).toEqual(['p2', 'p3']);

    const later = rowGate('frontend', 'per-instance', testApi, ROWS);
    expect(later.runs('build:p2')).toBe(true);
    expect(later.runs('build:p3')).toBe(false);
    expect(() => later.assertComplete()).not.toThrow();
  });

  it('refuses a table that declares a key twice', () => {
    expect(() => rowGate('frontend', 'full', testApi, [...ROWS, ROWS[0]!])).toThrow(
      'T3_ROWS.frontend declares build:p2 more than once',
    );
  });

  it('refuses a key the table does not declare', () => {
    const rows = rowGate('frontend', 'full', testApi, ROWS);
    expect(() => rows('build:p4')).toThrow(
      't3 row "frontend/build:p4" is registered but not declared',
    );
  });

  it('refuses a key registered twice', () => {
    const rows = rowGate('frontend', 'full', testApi, ROWS);
    rows('build:p2');
    expect(() => rows('build:p2')).toThrow('t3 row "frontend/build:p2" is registered twice');
  });

  it('refuses a declared row the file never registers', () => {
    const rows = rowGate('frontend', 'full', testApi, ROWS);
    rows('build:p2');
    expect(() => rows.assertComplete()).toThrow(
      'T3_ROWS.frontend declares 1 row(s) this file never registers: build:p3',
    );
  });
});
