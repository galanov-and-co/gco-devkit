import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  shardFilter,
  shardProblems,
  testablePackages,
  workspaceGlobs,
} from './ci-test-shards.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const MAP = JSON.parse(readFileSync(join(ROOT, 'ci-test-shards.json'), 'utf8'));

/** A throwaway workspace: `packages` maps a directory to its test script (or null for none). */
function workspace(packages) {
  const root = mkdtempSync(join(tmpdir(), 'ci-test-shards-'));
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n  - tools/one\n');
  for (const [dir, script] of Object.entries(packages)) {
    mkdirSync(join(root, dir), { recursive: true });
    const scripts = script === null ? {} : { test: script };
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify({ name: dir, scripts }));
  }
  return root;
}

test('the real map assigns every testable workspace package exactly once', () => {
  const testable = testablePackages(ROOT);
  // Non-vacuity: the scan reached the packages the map exists for.
  assert.ok(testable.includes('tools/create-gco-app'));
  assert.ok(testable.includes('configs/eslint'));
  assert.ok(testable.length > 20);
  assert.deepEqual(shardProblems(testable, MAP), []);
});

test('the real check exits 0, and a package with a test script and no shard turns it red', () => {
  const ok = spawnSync(process.execPath, [join(ROOT, 'ci-test-shards.mjs'), 'check'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  const withNew = [...testablePackages(ROOT), 'packages/new-one'];
  assert.deepEqual(shardProblems(withNew, MAP), ['packages/new-one has a test script and is in no shard']);
});

test('reads packages: dir/* and literal entries, and only packages with a test script count', () => {
  const root = workspace({
    'packages/a': 'vitest run',
    'packages/b': null,
    'packages/c': '   ',
    'tools/one': 'node --test',
    'tools/two': 'node --test',
  });
  try {
    assert.deepEqual(testablePackages(root), ['packages/a', 'tools/one']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('names the package in no shard, in two shards, and the stale entry', () => {
  const testable = ['packages/a', 'packages/b', 'packages/c'];
  const map = { shards: { x: ['packages/a', 'packages/b'], y: ['packages/b', 'packages/gone'], z: [] } };
  assert.deepEqual(shardProblems(testable, map), [
    'shard "z" lists no packages',
    'packages/b is in 2 shards: x, y',
    'packages/c has a test script and is in no shard',
    'packages/gone is in a shard but is no workspace package with a test script',
  ]);
});

test('a malformed map is refused, not read as empty', () => {
  for (const map of [{}, { shards: [] }, { shards: { x: 'packages/a' } }, { shards: { X_y: [] } }]) {
    assert.throws(() => shardProblems([], map));
  }
});

test('a workspace glob this reader cannot expand is refused', () => {
  for (const glob of ['packages/**', '!packages/x', 'packages/*/sub']) {
    assert.throws(() => workspaceGlobs(`packages:\n  - "${glob}"\n`), /unsupported/);
  }
  assert.throws(() => workspaceGlobs('packages: ["a/*"]\n'), /block-form/);
  assert.deepEqual(workspaceGlobs("packages:\n  # c\n  - 'a/*' # x\n  - b\nother: 1\n"), ['a/*', 'b']);
});

test('the filter selects the shard directories, and an unknown shard is an error', () => {
  const map = { shards: { one: ['tools/a'], two: ['packages/a', 'tools/b'] } };
  assert.equal(shardFilter(map, 'one'), './tools/a');
  assert.equal(shardFilter(map, 'two'), './{packages/a,tools/b}');
  assert.throws(() => shardFilter(map, 'three'), /no shard "three"/);
});

test('every real shard filter is a single word, so the workflow passes it as one --filter value', () => {
  for (const name of Object.keys(MAP.shards)) {
    const out = execFileSync(process.execPath, [join(ROOT, 'ci-test-shards.mjs'), 'filter', name], {
      encoding: 'utf8',
    }).trim();
    assert.match(out, /^\.\/\S+$/);
  }
});
