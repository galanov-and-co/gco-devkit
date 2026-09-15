// The key derivation rule (D14), one case per shape, locked so a refactor cannot move it.

import { describe, expect, it } from 'vitest';

import { deriveKey, KEY_PATTERN, keyOf } from '../src/schema/key.js';
import { SchemaError } from '../src/schema/load.js';
import { mutatedSchema, rawStatus } from './schema-fixtures.js';

describe('deriveKey', () => {
  it.each([
    ['In Progress', 'in-progress'],
    ['P0', 'p0'],
    ['XS', 'xs'],
    ['Start date', 'start-date'],
    ['needs-triage', 'needs-triage'],
    ['autorelease: pending', 'autorelease-pending'],
  ])('%s → %s', (name, key) => {
    expect(deriveKey(name)).toBe(key);
    expect(key).toMatch(KEY_PATTERN);
  });

  it('collapses a run of separators and trims both ends', () => {
    expect(deriveKey('  --Linked  pull   requests!! ')).toBe('linked-pull-requests');
  });

  it('lets an explicit key override the derivation', () => {
    expect(keyOf({ name: 'In Progress', key: 'doing' })).toBe('doing');
    expect(keyOf({ name: 'In Progress' })).toBe('in-progress');
  });
});

describe('keys in a loaded schema', () => {
  it('derives an absent key, and keeps an explicit one', () => {
    const schema = mutatedSchema((raw) => {
      const status = rawStatus(raw);
      delete status.options[2]?.['key'];
      if (status.options[5] !== undefined) status.options[5]['key'] = 'finished';
    });
    const status = schema.fields.find((field) => field.key === 'status');
    expect(status?.options?.map((option) => option.key)).toEqual([
      'inbox',
      'ready',
      'in-progress',
      'blocked',
      'watch',
      'finished',
    ]);
  });

  it('refuses a derived key colliding with an explicit one, at load', () => {
    const load = (): unknown =>
      mutatedSchema((raw) => {
        const status = rawStatus(raw);
        delete status.options[2]?.['key']; // `In Progress` derives `in-progress`
        if (status.options[3] !== undefined) status.options[3]['key'] = 'in-progress'; // `Blocked`, explicitly
      });
    expect(load).toThrow(SchemaError);
    expect(load).toThrow(/\/fields\/0\/options has two entries sharing the key `in-progress`: `In Progress` and `Blocked`/);
  });
});
