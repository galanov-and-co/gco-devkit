// The key derivation rule, one case per shape, locked so a refactor cannot move it.

import { describe, expect, it } from 'vitest';

import { deriveKey, KEY_PATTERN, keyOf } from '../src/schema/key.js';
import { SchemaError } from '../src/schema/load.js';
import { mutatedSchema, rawSchema, rawStatus } from './schema-fixtures.js';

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

  it('keeps a letter or digit of any script, so a non-ASCII name is not silently mangled', () => {
    expect(deriveKey('Größe')).toBe('größe');
    expect(deriveKey('🚀')).toBe('');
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

  // `2FA` FAILS: its derived key `2fa` starts with a digit, and the pattern is `^[a-z]`. A key
  // is an identifier code names, and the pattern fixes its shape; the name keeps its display form.
  it.each([
    ['2FA', '2fa'],
    ['Größe', 'größe'],
    ['🚀', ''],
  ])('refuses a label named %s, whose derived key %s breaks the key pattern, naming both', (name, derived) => {
    // The pointer is the position the fixture pushes to, read off the shipped file — a label
    // declared ahead of it must not silently re-point this assertion at a different entry.
    const at = rawSchema().labels.length;
    const load = (): unknown =>
      mutatedSchema((raw) => {
        raw.labels.push({ name, scope: 'all', color: 'EDEDED', verify: 'exists' });
      });
    expect(load).toThrow(SchemaError);
    expect(load).toThrow(`/labels/${at} \`${name}\` derives the key \`${derived}\`, which does not match ^[a-z][a-z0-9]*(-[a-z0-9]+)*$`);
  });

  it('checks a derived key on every surface: field, option and issue type', () => {
    const load = (): unknown =>
      mutatedSchema((raw) => {
        raw.fields.push({ name: '2FA', location: 'issue_field', type: 'date', verify: 'exists' });
        delete rawStatus(raw).options[0]!['key'];
        rawStatus(raw).options[0]!['name'] = '1st';
        raw.issue_types.push({ name: '🚀', verify: 'exists' });
      });
    expect(load).toThrow('/fields/4 `2FA` derives the key `2fa`');
    expect(load).toThrow('/fields/0/options/0 `1st` derives the key `1st`');
    expect(load).toThrow('/issue_types/3 `🚀` derives the key ``');
  });

  it('accepts the same names with an explicit key', () => {
    const schema = mutatedSchema((raw) => {
      raw.labels.push({ name: '2FA', key: 'two-factor', scope: 'all', color: 'EDEDED', verify: 'exists' });
    });
    expect(schema.labels.at(-1)).toMatchObject({ name: '2FA', key: 'two-factor' });
  });
});
