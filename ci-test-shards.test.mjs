import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  checkProblems,
  fileEntryProblems,
  parseEntry,
  shardFilter,
  shardProblems,
  testablePackages,
  testScripts,
  vitestExclude,
  vitestFile,
  vitestShard,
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
  assert.deepEqual(shardProblems(testable, MAP, testScripts(ROOT)), []);
});

test('the real check exits 0, and a package with a test script and no shard turns it red', () => {
  const ok = spawnSync(process.execPath, [join(ROOT, 'ci-test-shards.mjs'), 'check'], {
    encoding: 'utf8',
  });
  assert.equal(ok.status, 0, ok.stderr);
  const withNew = [...testablePackages(ROOT), 'packages/new-one'];
  assert.deepEqual(shardProblems(withNew, MAP, testScripts(ROOT)), [
    'packages/new-one has a test script and is in no shard',
  ]);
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
  const map = {
    shards: { x: ['packages/a', 'packages/b'], y: ['packages/b', 'packages/gone'], z: [] },
  };
  assert.deepEqual(shardProblems(testable, map), [
    'shard "z" lists no packages',
    'packages/b is in 2 shards: x, y',
    'packages/c has a test script and is in no shard',
    'packages/gone is in a shard but is no workspace package with a test script',
  ]);
});

test('a split package needs parts 1..n of one n, each alone in its shard, and a script that reads the part', () => {
  const testable = ['packages/a', 'packages/b'];
  const scripts = { 'packages/a': 'vitest run ${GCO_VITEST_SHARD:+--shard=$GCO_VITEST_SHARD}' };
  const ok = { shards: { a1: ['packages/a@1/2'], a2: ['packages/a@2/2'], b: ['packages/b'] } };
  assert.deepEqual(shardProblems(testable, ok, scripts), []);
  const split = 'a split package has parts 1..n of one n, each once, and no plain entry';
  for (const shards of [
    { a1: ['packages/a@1/2'], b: ['packages/b'] },
    { a1: ['packages/a@1/2'], a2: ['packages/a@1/2'], b: ['packages/b'] },
    { a1: ['packages/a@1/2'], a2: ['packages/a@2/3'], b: ['packages/b'] },
    { a1: ['packages/a@1/2'], a2: ['packages/a@2/2'], b: ['packages/b', 'packages/a'] },
  ]) {
    const problems = shardProblems(testable, { shards }, scripts);
    assert.equal(problems.length, 1, JSON.stringify(problems));
    assert.ok(problems[0].endsWith(split), problems[0]);
  }
  assert.deepEqual(
    shardProblems(
      testable,
      { shards: { a1: ['packages/a@1/2', 'packages/b'], a2: ['packages/a@2/2'] } },
      scripts,
    ),
    [
      'shard "a1" holds the split entry packages/a@1/2 and others; a split entry is alone in its shard',
    ],
  );
  assert.deepEqual(shardProblems(testable, ok, { 'packages/a': 'vitest run' }), [
    'packages/a is split but its test script never reads GCO_VITEST_SHARD, so every part would run all of it',
  ]);
  assert.equal(shardFilter(ok, 'a2'), './packages/a');
  assert.equal(vitestShard(ok, 'a2'), '2/2');
  assert.equal(vitestShard(ok, 'b'), '');
});

test('a malformed map is refused, not read as empty', () => {
  for (const map of [
    {},
    { shards: [] },
    { shards: { x: 'packages/a' } },
    { shards: { X_y: [] } },
  ]) {
    assert.throws(() => shardProblems([], map));
  }
});

test('a workspace glob this reader cannot expand is refused', () => {
  for (const glob of ['packages/**', '!packages/x', 'packages/*/sub']) {
    assert.throws(() => workspaceGlobs(`packages:\n  - "${glob}"\n`), /unsupported/);
  }
  assert.throws(() => workspaceGlobs('packages: ["a/*"]\n'), /block-form/);
  assert.deepEqual(workspaceGlobs("packages:\n  # c\n  - 'a/*' # x\n  - b\nother: 1\n"), [
    'a/*',
    'b',
  ]);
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

test('a <dir>:<file> entry reads as its dir, and the other forms are unchanged', () => {
  assert.deepEqual(parseEntry('tools/x:src/a.test.ts'), { dir: 'tools/x', file: 'src/a.test.ts' });
  assert.deepEqual(parseEntry('tools/x@2/3'), { dir: 'tools/x', part: 2, of: 3 });
  assert.deepEqual(parseEntry('tools/x'), { dir: 'tools/x' });
  const map = { shards: { e2e: ['tools/x:src/a.test.ts'], rest: ['tools/x'] } };
  assert.equal(shardFilter(map, 'e2e'), './tools/x');
});

test('a <dir>:<file> entry is alone in its shard, one per dir, one carved dir per shard, and its dir keeps another entry', () => {
  const testable = ['packages/a', 'packages/b', 'packages/c'];
  const scripts = { 'packages/a': 'vitest run ${GCO_VITEST_SHARD:+--shard=$GCO_VITEST_SHARD}' };
  const ok = {
    shards: {
      a1: ['packages/a@1/2'],
      a2: ['packages/a@2/2'],
      'a-file': ['packages/a:src/slow.test.ts'],
      rest: ['packages/b', 'packages/c'],
    },
  };
  assert.deepEqual(shardProblems(testable, ok, scripts), []);
  // A plain dir carved by a file entry is fine too.
  assert.deepEqual(
    shardProblems(
      testable,
      { shards: { 'b-file': ['packages/b:src/x.test.ts'], rest: ['packages/a', 'packages/b', 'packages/c'] } },
      scripts,
    ),
    [],
  );

  // Beside another entry in its shard.
  assert.deepEqual(
    shardProblems(
      testable,
      { shards: { mixed: ['packages/b:src/x.test.ts', 'packages/c'], rest: ['packages/a', 'packages/b'] } },
      scripts,
    ),
    [
      'shard "mixed" holds the file entry packages/b:src/x.test.ts and others; a file entry is alone in its shard',
    ],
  );
  // Two file entries for one dir.
  assert.deepEqual(
    shardProblems(
      testable,
      {
        shards: {
          f1: ['packages/b:src/x.test.ts'],
          f2: ['packages/b:src/y.test.ts'],
          rest: ['packages/a', 'packages/b', 'packages/c'],
        },
      },
      scripts,
    ),
    [
      'packages/b has 2 file entries (packages/b:src/x.test.ts, packages/b:src/y.test.ts); a package has at most one, so GCO_VITEST_EXCLUDE names one file',
    ],
  );
  // One shard holding two dirs that each have a file entry.
  assert.deepEqual(
    shardProblems(
      testable,
      {
        shards: {
          'b-file': ['packages/b:src/x.test.ts'],
          'c-file': ['packages/c:src/y.test.ts'],
          rest: ['packages/a', 'packages/b', 'packages/c'],
        },
      },
      scripts,
    ),
    [
      'shard "rest" holds packages/b, packages/c, which each have a file entry; a shard holds at most one, so GCO_VITEST_EXCLUDE names one file',
    ],
  );
  // The dir with no other entry.
  assert.deepEqual(
    shardProblems(
      testable,
      { shards: { 'b-file': ['packages/b:src/x.test.ts'], rest: ['packages/a', 'packages/c'] } },
      scripts,
    ),
    [
      'packages/b has only the file entry packages/b:src/x.test.ts; the rest of packages/b needs a plain or split entry in another shard',
    ],
  );
  // A file entry for a dir that is no testable package, and no other entry names that dir: only the file entry
  // reaches the stale check.
  assert.deepEqual(
    shardProblems(
      testable,
      { shards: { gone: ['packages/gone:src/x.test.ts'], rest: ['packages/a', 'packages/b', 'packages/c'] } },
      scripts,
    ),
    [
      'packages/gone has only the file entry packages/gone:src/x.test.ts; the rest of packages/gone needs a plain or split entry in another shard',
      'packages/gone is in a shard but is no workspace package with a test script',
    ],
  );
});

test("a <dir>:<file> entry's file must exist in its dir", () => {
  const root = workspace({ 'packages/a': 'vitest run' });
  try {
    mkdirSync(join(root, 'packages/a/src'));
    writeFileSync(join(root, 'packages/a/src/real.test.ts'), '');
    const map = (file) => ({ shards: { one: [`packages/a:${file}`], rest: ['packages/a'] } });
    assert.deepEqual(fileEntryProblems(map('src/real.test.ts'), root), []);
    assert.deepEqual(fileEntryProblems(map('src/gone.test.ts'), root), [
      'packages/a:src/gone.test.ts names a file that is not in packages/a',
    ]);
    // The test script passes the file unquoted, so a space or a glob character is refused even when the file exists.
    for (const file of ['src/two words.test.ts', 'src/*.test.ts']) {
      writeFileSync(join(root, 'packages/a', file.replace('*', 'star')), '');
      assert.deepEqual(fileEntryProblems(map(file), root), [
        `packages/a:${file} names a file with a character outside [A-Za-z0-9_./-]; the test script passes it unquoted`,
      ]);
    }
    // check reports the file entries beside the shard rules.
    assert.deepEqual(checkProblems(root, map('src/real.test.ts')), []);
    assert.deepEqual(checkProblems(root, map('src/gone.test.ts')), [
      'packages/a:src/gone.test.ts names a file that is not in packages/a',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('vitest-file and vitest-exclude on each shard kind', () => {
  const map = {
    shards: {
      a1: ['packages/a@1/2'],
      a2: ['packages/a@2/2'],
      'a-file': ['packages/a:src/slow.test.ts'],
      'b-file': ['packages/b:src/x.test.ts'],
      rest: ['packages/b', 'packages/c'],
      other: ['packages/d'],
    },
  };
  // The file shard runs its file and leaves nothing out.
  assert.equal(vitestFile(map, 'a-file'), 'src/slow.test.ts');
  assert.equal(vitestExclude(map, 'a-file'), '');
  // Each part of a split dir that has a file entry leaves the file out, and runs no single file.
  for (const part of ['a1', 'a2']) {
    assert.equal(vitestFile(map, part), '');
    assert.equal(vitestExclude(map, part), 'src/slow.test.ts');
  }
  // A plain multi-dir shard holding a carved dir leaves out that dir's file.
  assert.equal(vitestFile(map, 'rest'), '');
  assert.equal(vitestExclude(map, 'rest'), 'src/x.test.ts');
  // A shard no file entry touches sets neither.
  assert.equal(vitestFile(map, 'other'), '');
  assert.equal(vitestExclude(map, 'other'), '');
  for (const fn of [vitestFile, vitestExclude]) assert.throws(() => fn(map, 'nope'), /no shard "nope"/);
  // A shard that would need two exclude values is refused, not given one of them.
  const two = {
    shards: { 'b-file': ['packages/b:src/x.test.ts'], 'c-file': ['packages/c:src/y.test.ts'], rest: ['packages/b', 'packages/c'] },
  };
  assert.throws(() => vitestExclude(two, 'rest'), /GCO_VITEST_EXCLUDE names one file/);
});

test('the real map: the cli-e2e shard runs its file, every other create-gco-app shard leaves it out, through the CLI', () => {
  const cli = (command, shard) =>
    execFileSync(process.execPath, [join(ROOT, 'ci-test-shards.mjs'), command, shard], {
      encoding: 'utf8',
    }).trim();
  const holding = Object.entries(MAP.shards)
    .filter(([, entries]) => entries.some((e) => parseEntry(e).dir === 'tools/create-gco-app'))
    .map(([name]) => name)
    .sort();
  assert.deepEqual(holding, ['create-gco-app-1', 'create-gco-app-2', 'create-gco-app-cli-e2e']);
  assert.equal(cli('vitest-file', 'create-gco-app-cli-e2e'), 'src/cli.e2e.test.ts');
  assert.equal(cli('vitest-exclude', 'create-gco-app-cli-e2e'), '');
  for (const part of ['create-gco-app-1', 'create-gco-app-2']) {
    assert.equal(cli('vitest-file', part), '');
    assert.equal(cli('vitest-exclude', part), 'src/cli.e2e.test.ts');
  }
  for (const name of Object.keys(MAP.shards).filter((n) => !holding.includes(n))) {
    assert.equal(cli('vitest-file', name), '');
    assert.equal(cli('vitest-exclude', name), '');
  }
  const usage = spawnSync(process.execPath, [join(ROOT, 'ci-test-shards.mjs'), 'vitest-file'], {
    encoding: 'utf8',
  });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /vitest-file <shard> \| vitest-exclude <shard>/);
});
