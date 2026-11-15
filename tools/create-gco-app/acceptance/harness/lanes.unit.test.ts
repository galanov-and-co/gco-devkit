/**
 * UNIT — the acceptance lanes (`lanes.ts`): which files the private lane holds,
 * how the lane is read from the environment, and the run-wide files a lane
 * names for itself.
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sharedScaffoldsFixturePath } from './fixture-path.js';
import { acceptanceLane, LANE_ENV, laneFileFilter, PRIVATE_LANE_FILES } from './lanes.js';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');
const TESTS_DIR = path.join(PACKAGE_ROOT, 'acceptance', 'tests');

/** A file's text with that of every `*.acceptance.shared.ts` module it imports. */
function textWithSharedModules(file: string): string {
  const text = readFileSync(path.join(TESTS_DIR, file), 'utf8');
  const shared = [...text.matchAll(/from '\.\/([\w-]+\.acceptance\.shared)\.js'/g)].map((m) =>
    readFileSync(path.join(TESTS_DIR, `${m[1]!}.ts`), 'utf8'),
  );
  return [text, ...shared].join('\n');
}

describe('PRIVATE_LANE_FILES', () => {
  const runTier = readdirSync(TESTS_DIR)
    .filter((f) => /^(run|build)-.*\.acceptance\.test\.ts$/.test(f))
    .sort();

  it('is every run-tier file that never reads the shared scaffolds, and no other', () => {
    const readsNone = runTier
      .filter((f) => !textWithSharedModules(f).includes('loadSharedScaffolds'))
      .map((f) => `acceptance/tests/${f}`);
    expect([...PRIVATE_LANE_FILES].sort()).toEqual(readsNone);
  });

  it('names files that exist, once each', () => {
    expect(new Set(PRIVATE_LANE_FILES).size).toBe(PRIVATE_LANE_FILES.length);
    for (const file of PRIVATE_LANE_FILES) {
      expect(runTier).toContain(path.basename(file));
    }
  });

  it('sees a file read the shared scaffolds through a shared module it imports', () => {
    expect(textWithSharedModules('build-install-and-typecheck-e2e.acceptance.test.ts')).toContain(
      'loadSharedScaffolds',
    );
  });
});

describe('acceptanceLane', () => {
  it('is undefined when the variable is unset or empty', () => {
    expect(acceptanceLane({})).toBeUndefined();
    expect(acceptanceLane({ [LANE_ENV]: '' })).toBeUndefined();
  });

  it('reads the shared lane, and the private lane with the shared build skipped', () => {
    expect(acceptanceLane({ [LANE_ENV]: 'shared' })).toBe('shared');
    expect(acceptanceLane({ [LANE_ENV]: 'private', GCO_SKIP_SHARED_SCAFFOLDS: '1' })).toBe(
      'private',
    );
  });

  it('refuses any other value', () => {
    expect(() => acceptanceLane({ [LANE_ENV]: 'Private' })).toThrow(
      `${LANE_ENV} must be "shared" or "private", not "Private"`,
    );
  });

  it('refuses a private lane that would build the shared scaffolds', () => {
    expect(() => acceptanceLane({ [LANE_ENV]: 'private' })).toThrow(
      `${LANE_ENV}=private needs GCO_SKIP_SHARED_SCAFFOLDS=1`,
    );
  });
});

describe('laneFileFilter', () => {
  it('includes only the private files in the private lane and excludes them from the shared one', () => {
    expect(laneFileFilter('private')).toEqual({ include: PRIVATE_LANE_FILES });
    expect(laneFileFilter('shared')).toEqual({ exclude: PRIVATE_LANE_FILES });
  });

  it('filters nothing for a run of every file', () => {
    expect(laneFileFilter(undefined)).toEqual({});
  });
});

describe('the fixture path per lane', () => {
  it('gives the private lane its own path, and the shared lane the unlaned one', () => {
    const unlaned = sharedScaffoldsFixturePath('/w/gco-devkit');
    expect(sharedScaffoldsFixturePath('/w/gco-devkit', 'shared')).toBe(unlaned);
    const priv = sharedScaffoldsFixturePath('/w/gco-devkit', 'private');
    expect(priv).not.toBe(unlaned);
    expect(priv).toBe(unlaned.replace(/\.json$/, '-private.json'));
  });
});
