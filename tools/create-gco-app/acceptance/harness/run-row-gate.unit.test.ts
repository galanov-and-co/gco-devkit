/**
 * `rowGate` (harness/run.ts): which rows each battery registers, and its
 * collection-time refusals: a key declared twice, a key registered but not
 * declared, a key outside the file's scope, a key registered twice, and a
 * declared row in scope the file never registers.
 */

import { describe, expect, it } from 'vitest';
import { rowGate, type RowRegistrar, type RunRow } from './run.js';

const ROWS: readonly RunRow[] = [
  { key: 'build:positive', check: 'build', laterInstances: true },
  { key: 'build:negative', check: 'build', laterInstances: false },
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
    const full = rowGate('frontend', testApi, { battery: 'full', rows: ROWS });
    full('build:positive').skipIf(false)('positive', () => undefined);
    full('build:negative').skipIf(false)('negative', () => undefined);
    expect(() => full.assertComplete()).not.toThrow();
    expect(registered).toEqual(['positive', 'negative']);

    registered.length = 0;
    const later = rowGate('frontend', testApi, { battery: 'per-instance', rows: ROWS });
    later('build:positive').skipIf(false)('positive', () => undefined);
    later('build:negative').skipIf(false)('negative', () => undefined);
    expect(() => later.assertComplete()).not.toThrow();
    // The later instance registers its later-instance row and nothing for the other.
    expect(registered).toEqual(['positive']);
    expect(rowGate('frontend', testApi, { battery: 'per-instance', rows: ROWS }).runs('build:negative')).toBe(false);
  });

  it('refuses a table that declares a key twice', () => {
    expect(() => rowGate('frontend', testApi, { battery: 'full', rows: [...ROWS, ROWS[0]!] })).toThrow(
      'RUN_ROWS.frontend declares build:positive more than once',
    );
  });

  it('refuses a key the table does not declare', () => {
    const rows = rowGate('frontend', testApi, { battery: 'full', rows: ROWS });
    expect(() => rows('build:unknown')).toThrow(
      'run row "frontend/build:unknown" is registered but not declared',
    );
  });

  it('refuses a key registered twice', () => {
    const rows = rowGate('frontend', testApi, { battery: 'full', rows: ROWS });
    rows('build:positive');
    expect(() => rows('build:positive')).toThrow('run row "frontend/build:positive" is registered twice');
  });

  it('refuses a declared row the file never registers', () => {
    const rows = rowGate('frontend', testApi, { battery: 'full', rows: ROWS });
    rows('build:positive');
    expect(() => rows.assertComplete()).toThrow(
      'RUN_ROWS.frontend declares 1 row(s) this file never registers: build:negative',
    );
  });

  it('splits one table between files: each registers its scope and is complete on it', () => {
    registered.length = 0;
    const visual = rowGate('frontend', testApi, { battery: 'full', only: ['build:negative'], rows: ROWS });
    visual('build:negative').skipIf(false)('negative', () => undefined);
    expect(() => visual.assertComplete()).not.toThrow();
    const checks = rowGate('frontend', testApi, { battery: 'full', except: ['build:negative'], rows: ROWS });
    checks('build:positive').skipIf(false)('positive', () => undefined);
    expect(() => checks.assertComplete()).not.toThrow();
    expect(registered).toEqual(['negative', 'positive']);
  });

  it('refuses a declared key outside the file scope', () => {
    const rows = rowGate('frontend', testApi, { battery: 'full', except: ['build:negative'], rows: ROWS });
    expect(() => rows('build:negative')).toThrow(
      'run row "frontend/build:negative" is registered outside this file\'s scope',
    );
  });

  it('still refuses a row in scope the file never registers', () => {
    const rows = rowGate('frontend', testApi, { battery: 'full', only: ['build:positive', 'build:negative'], rows: ROWS });
    rows('build:positive');
    expect(() => rows.assertComplete()).toThrow('declares 1 row(s) this file never registers: build:negative');
  });

  it('refuses a scope with both only and except', () => {
    expect(() =>
      rowGate('frontend', testApi, { battery: 'full', only: ['build:positive'], except: ['build:negative'], rows: ROWS }),
    ).toThrow('takes `only` or `except`, not both');
  });
});
