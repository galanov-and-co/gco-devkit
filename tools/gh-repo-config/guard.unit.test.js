import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ownDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(ownDir, '../..');
const guard = join(root, 'check-gh-repo-config-manifest.mjs');

async function withRootCopy(run) {
  const path = await mkdtemp(join(tmpdir(), 'gh-repo-config-guard-'));
  try {
    await mkdir(join(path, 'tools/gh-repo-config'), { recursive: true });
    await copyFile(join(ownDir, 'package.json'), join(path, 'tools/gh-repo-config/package.json'));
    await run(path);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
}

function check(path) {
  return spawnSync(process.execPath, [guard], { cwd: path, encoding: 'utf8' });
}

test('independent root guard accepts the workspace manifest', async () => {
  await withRootCopy(async (path) => {
    const result = check(path);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /gh-repo-config.*manifest.*test.*quality:local/);
  });
});

test('independent root guard rejects a missing manifest', async () => {
  await withRootCopy(async (path) => {
    await rm(join(path, 'tools/gh-repo-config/package.json'));
    const result = check(path);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /gh-repo-config.*manifest.*missing/);
  });
});

for (const [label, change, reason] of [
  ['public package', (p) => (p.private = false), /private/],
  ['missing test script', (p) => delete p.scripts.test, /test/],
  ['vacuous test script', (p) => (p.scripts.test = 'node --test'), /validate/],
  ['missing quality script', (p) => delete p.scripts['quality:local'], /quality:local/],
]) {
  test(`independent root guard rejects ${label}`, async () => {
    await withRootCopy(async (path) => {
      const name = join(path, 'tools/gh-repo-config/package.json');
      const payload = JSON.parse(await readFile(name, 'utf8'));
      change(payload);
      await writeFile(name, JSON.stringify(payload));
      const result = check(path);
      assert.equal(result.status, 1);
      assert.match(result.stderr, reason);
    });
  });
}
