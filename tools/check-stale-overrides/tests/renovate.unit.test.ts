/**
 * Renovate `allowedVersions` caps — extraction and the staleness verdict.
 *
 * The two caps in `configs/renovate/default.json` both promise in their own
 * `description` that this tool reads them. These tests hold the tool to it.
 */

import { describe, expect, it } from 'vitest';
import { extractCaps, judgeCap, RenovateConfigError } from '../src/renovate.js';

const PRESET = JSON.stringify({
  packageRules: [
    { description: 'no cap here', matchManagers: ['npm'], groupName: 'npm non-major' },
    {
      description: 'Hold catalog:mobile ESLint on 9.x',
      matchDepTypes: ['pnpm.catalog.mobile'],
      matchPackageNames: ['eslint', '@eslint/js'],
      allowedVersions: '<10',
    },
    {
      description: 'Hold @react-native/jest-preset on the frozen react-native minor',
      matchPackageNames: ['@react-native/jest-preset'],
      allowedVersions: '~0.86',
    },
  ],
});

describe('extractCaps', () => {
  it('finds both caps in a preset and leaves capless rules alone', () => {
    const caps = extractCaps(PRESET);
    expect(caps).toHaveLength(2);
    expect(caps[0]).toMatchObject({
      location: 'packageRules[1]',
      packageNames: ['eslint', '@eslint/js'],
      allowedVersions: '<10',
      depTypes: ['pnpm.catalog.mobile'],
    });
    expect(caps[1]).toMatchObject({
      location: 'packageRules[2]',
      packageNames: ['@react-native/jest-preset'],
      allowedVersions: '~0.86',
    });
  });

  it('returns nothing for a config with no packageRules', () => {
    expect(extractCaps('{"extends":["config:recommended"]}')).toEqual([]);
  });

  it('fails closed on unparseable JSON', () => {
    expect(() => extractCaps('{ nope')).toThrow(RenovateConfigError);
  });

  it('fails closed when packageRules is not an array', () => {
    expect(() => extractCaps('{"packageRules": {}}')).toThrow(RenovateConfigError);
  });
});

describe('judgeCap', () => {
  it('reports NEEDED while the registry carries a version the cap excludes', () => {
    // ESLint 10 exists, so the `<10` cap is doing real work.
    const verdict = judgeCap('<10', ['9.38.0', '9.39.0', '10.0.0']);
    expect(verdict).toEqual({ kind: 'needed', newest: '10.0.0', newestAllowed: '9.39.0' });
  });

  it('reports STALE once the newest published version already satisfies the cap', () => {
    const verdict = judgeCap('<10', ['9.38.0', '9.39.0']);
    expect(verdict).toEqual({ kind: 'stale', newest: '9.39.0' });
  });

  it('ignores prereleases — Renovate does not propose them, so they are not evidence', () => {
    const verdict = judgeCap('~0.86', ['0.86.2', '0.87.0-canary.1']);
    expect(verdict).toEqual({ kind: 'stale', newest: '0.86.2' });
  });

  it('reports NEEDED for the @react-native/jest-preset cap against 0.87.0', () => {
    const verdict = judgeCap('~0.86', ['0.86.1', '0.86.2', '0.87.0']);
    expect(verdict).toEqual({ kind: 'needed', newest: '0.87.0', newestAllowed: '0.86.2' });
  });

  it('flags a cap that admits nothing published — a block, not a cap', () => {
    expect(judgeCap('<0.5', ['0.86.2'])).toEqual({ kind: 'excludes-everything', newest: '0.86.2' });
  });

  it('returns null when the registry lists no stable version at all', () => {
    expect(judgeCap('<10', ['1.0.0-beta.1'])).toBeNull();
  });
});
