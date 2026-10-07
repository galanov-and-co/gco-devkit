import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { listFiles } from '../src/sync/index.js';
import { FIXTURE_NAMES, copyFixture, runSync } from './helpers.js';
import { fill } from './fill.js';

/** Every file of the product with its bytes and modification time. */
function snapshot(root: string): Map<string, { bytes: string; mtime: number }> {
  return new Map(
    listFiles(root, '.').map((file) => {
      const at = path.join(root, file);
      return [file, { bytes: readFileSync(at, 'base64'), mtime: statSync(at).mtimeMs }];
    }),
  );
}

describe('sync is idempotent', () => {
  it.each(FIXTURE_NAMES)('%s: a second run writes nothing, and the tree is byte-identical', (name) => {
    const root = copyFixture(name);
    expect(runSync(root).written.length).toBeGreaterThan(0);
    fill(root);
    runSync(root);
    const before = snapshot(root);
    expect(runSync(root)).toEqual({ written: [], removed: [], dropped: [] });
    expect(snapshot(root)).toEqual(before);
  });
});
