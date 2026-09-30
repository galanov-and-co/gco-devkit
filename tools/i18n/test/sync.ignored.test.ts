import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readProduct } from '../src/product.js';
import { generate } from '../src/sync/index.js';
import { preflight } from '../src/preflight/index.js';
import { FIXTURE_NAMES, copyFixture, runSync } from './helpers.js';

/** Every `.gitignore` in the tree. */
const gitignores = (root: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name === '.gitignore')
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)))
    .sort();

/** Git's own environment left out, so a run inside a git hook reads the scratch repository, not the caller's. */
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));

/** The paths git ignores among `files`, read from the gitignores in the tree (the fixture's stand in for the template's). */
function ignored(root: string, files: readonly string[]): string[] {
  execFileSync('git', ['init', '-q'], { cwd: root, env });
  const run = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], { cwd: root, env, input: files.join('\n'), encoding: 'utf8' });
  // Exit 1 is "none ignored"; anything else but 0 is a failure.
  if (run.status !== 0 && run.status !== 1) throw new Error(`git check-ignore: ${run.stderr}`);
  const out = run.stdout.trim();
  return out === '' ? [] : out.split('\n').sort();
}

describe('generated paths (gco-devkit#309)', () => {
  it.each(FIXTURE_NAMES)('%s: every file sync writes and does not commit is gitignored; sync writes no .gitignore', (name) => {
    const root = copyFixture(name);
    const before = gitignores(root);
    runSync(root);
    expect(gitignores(root)).toEqual(before);
    const product = readProduct(root);
    const ready = preflight(product, 'sync').ready;
    expect(ready).toBeDefined();
    const built = generate(product, ready!, { built: true }).filter((o) => o.kind === 'built').map((o) => o.file);
    expect(built.length).toBeGreaterThan(0);
    expect(ignored(root, built)).toEqual([...built].sort());
    const committed = generate(product, ready!, { built: false }).map((o) => o.file);
    expect(ignored(root, committed)).toEqual([]);
  });
});
