import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { omit } from '../src/omit.js';
import { listFiles } from '../src/sync/index.js';
import { fill } from './fill.js';
import { FIXTURE_NAMES, copyFixture, runSync } from './helpers.js';

/** Every file of the product with its bytes and modification time. */
function snapshot(root: string): Map<string, { bytes: string; mtime: number }> {
  return new Map(
    listFiles(root, '.').map((file) => {
      const at = path.join(root, file);
      return [file, { bytes: readFileSync(at, 'base64'), mtime: statSync(at).mtimeMs }];
    }),
  );
}

/**
 * The timeout of the test below. Its narrowed-mobile case is the file's first sync of a whole Tier 1 product, so it pays
 * the process's cold FormatJS date work (`writeFormatData`'s kept-date-keys program and data reads), which later syncs
 * reuse. On CI it took up to 22.3 s in 244 runs (gco-devkit#1416), then on 2026-12-01 30.8 s on main and 34.9 s on a
 * release PR, both past the config's 30 s `testTimeout`. Its claim, a byte-identical second run, covers every language
 * the fixture ships, so the case keeps them all. 75 s is twice the slowest, as in `sync.ignored.unit.test.ts`.
 */
const COLD_SYNC_TIMEOUT_MS = 75_000;

describe('sync is idempotent', () => {
  it.each(FIXTURE_NAMES)('%s: a second run writes nothing, and the tree is byte-identical', (name) => {
    const root = copyFixture(name);
    expect(runSync(root).written.length).toBeGreaterThan(0);
    fill(root);
    runSync(root);
    const before = snapshot(root);
    // Which components take the tool's FormatJS is the fixture's (FROM_TOOL), not what this test is about.
    const result = omit(runSync(root), 'fromTool');
    expect(result).toEqual({ written: [], removed: [], dropped: [] });
    expect(snapshot(root)).toEqual(before);
  }, COLD_SYNC_TIMEOUT_MS);
});
