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
    const full = rowGate('website', testApi, { battery: 'full', rows: ROWS });
    full('build:positive').skipIf(false)('positive', () => undefined);
    full('build:negative').skipIf(false)('negative', () => undefined);
    expect(() => full.assertComplete()).not.toThrow();
    expect(registered).toEqual(['positive', 'negative']);

    registered.length = 0;
    const later = rowGate('website', testApi, { battery: 'per-instance', rows: ROWS });
    later('build:positive').skipIf(false)('positive', () => undefined);
    later('build:negative').skipIf(false)('negative', () => undefined);
    expect(() => later.assertComplete()).not.toThrow();
    // The later instance registers its later-instance row and nothing for the other.
    expect(registered).toEqual(['positive']);
    expect(rowGate('website', testApi, { battery: 'per-instance', rows: ROWS }).runs('build:negative')).toBe(false);
  });

  it("registers no HTTP worker's row for a host, and the rest by battery as for any worker", () => {
    const rows: readonly RunRow[] = [
      { key: 'openapi:positive', check: 'openapi', laterInstances: true, http: true },
      { key: 'shared:positive', check: 'shared', laterInstances: true },
    ];
    const host = rowGate('worker', testApi, { battery: 'per-instance', role: 'durable-object', rows });
    expect(host.runs('openapi:positive')).toBe(false);
    expect(host.runs('shared:positive')).toBe(true);
    const http = rowGate('worker', testApi, { battery: 'per-instance', role: 'http', rows });
    expect(http.runs('openapi:positive')).toBe(true);
    // A family without roles leaves `role` out: every row runs as an HTTP worker's would.
    expect(rowGate('worker', testApi, { battery: 'per-instance', rows }).runs('openapi:positive')).toBe(true);
  });

  it('refuses a table that declares a key twice', () => {
    expect(() => rowGate('website', testApi, { battery: 'full', rows: [...ROWS, ROWS[0]!] })).toThrow(
      'RUN_ROWS.website declares build:positive more than once',
    );
  });

  it('refuses a key the table does not declare', () => {
    const rows = rowGate('website', testApi, { battery: 'full', rows: ROWS });
    expect(() => rows('build:unknown')).toThrow(
      'run row "website/build:unknown" is registered but not declared',
    );
  });

  it('refuses a key registered twice', () => {
    const rows = rowGate('website', testApi, { battery: 'full', rows: ROWS });
    rows('build:positive');
    expect(() => rows('build:positive')).toThrow('run row "website/build:positive" is registered twice');
  });

  it('refuses a declared row the file never registers', () => {
    const rows = rowGate('website', testApi, { battery: 'full', rows: ROWS });
    rows('build:positive');
    expect(() => rows.assertComplete()).toThrow(
      'RUN_ROWS.website declares 1 row(s) this file never registers: build:negative',
    );
  });

  it('splits one table between files: each registers its scope and is complete on it', () => {
    registered.length = 0;
    const visual = rowGate('website', testApi, { battery: 'full', only: ['build:negative'], rows: ROWS });
    visual('build:negative').skipIf(false)('negative', () => undefined);
    expect(() => visual.assertComplete()).not.toThrow();
    const checks = rowGate('website', testApi, { battery: 'full', except: ['build:negative'], rows: ROWS });
    checks('build:positive').skipIf(false)('positive', () => undefined);
    expect(() => checks.assertComplete()).not.toThrow();
    expect(registered).toEqual(['negative', 'positive']);
  });

  it('refuses a declared key outside the file scope', () => {
    const rows = rowGate('website', testApi, { battery: 'full', except: ['build:negative'], rows: ROWS });
    expect(() => rows('build:negative')).toThrow(
      'run row "website/build:negative" is registered outside this file\'s scope',
    );
  });

  it('still refuses a row in scope the file never registers', () => {
    const rows = rowGate('website', testApi, { battery: 'full', only: ['build:positive', 'build:negative'], rows: ROWS });
    rows('build:positive');
    expect(() => rows.assertComplete()).toThrow('declares 1 row(s) this file never registers: build:negative');
  });

  it('refuses a scope with both only and except', () => {
    expect(() =>
      rowGate('website', testApi, { battery: 'full', only: ['build:positive'], except: ['build:negative'], rows: ROWS }),
    ).toThrow('takes `only` or `except`, not both');
  });
});
