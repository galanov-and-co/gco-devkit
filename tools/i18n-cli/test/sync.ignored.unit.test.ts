import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { getFileInfo } from 'prettier';
import { describe, expect, it } from 'vitest';

import { preflight } from '../src/preflight/index.js';
import type { Product } from '../src/product.js';
import { LOCK_FILE, readProduct } from '../src/product.js';
import { builtDirectories, generate, listFiles } from '../src/sync/index.js';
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


/**
 * The files among `files` that prettier would format when run in their component, as the template's `format:check`
 * runs it (`prettier --check .`, which reads the component's `.gitignore` and `.prettierignore`). A file under no
 * component is returned too.
 */
async function formatted(product: Product, files: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const file of files) {
    const component = product.components.find((c) => file.startsWith(`${c.path}/`));
    if (component === undefined) {
      out.push(file);
      continue;
    }
    const dir = path.join(product.root, component.path);
    const info = await getFileInfo(path.join(product.root, file), {
      ignorePath: [path.join(dir, '.gitignore'), path.join(dir, '.prettierignore')],
    });
    if (!info.ignored && info.inferredParser !== null) out.push(file);
  }
  return out.sort();
}

/**
 * The timeout of the test below. Its narrowed-mobile case is the file's first sync of a Tier 1 product, so it pays the
 * process's cold FormatJS date work (`writeFormatData`'s kept-date-keys program and data reads), which later syncs
 * reuse: its sync took 4.7 s of 5.5 s on a loaded laptop. In every CI execution of this test that finished, in the
 * devkit-ci runs created from 2026-11-17 to 2026-11-20 13:04 UTC (244, sample in gco-devkit#1411), it took 7.3 s to
 * 37.3 s, median 14.9 s, and four exceeded the config's 30 s `testTimeout`. 75 s is twice the slowest.
 */
const COLD_SYNC_TIMEOUT_MS = 75_000;

describe('generated paths (gco-devkit#309)', () => {
  it.each(FIXTURE_NAMES)('%s: every file sync writes and does not commit is gitignored; sync writes no .gitignore', (name) => {
    const root = copyFixture(name);
    const before = gitignores(root);
    const { written } = runSync(root);
    expect(gitignores(root)).toEqual(before);
    const product = readProduct(root);
    const ready = preflight(product, 'sync').ready;
    expect(ready).toBeDefined();
    // What is committed: the files check compares, and the lock. The rest of what sync wrote is built.
    const committed = [...generate(product, ready!, { built: false }).map((o) => o.file), LOCK_FILE];
    const built = written.filter((file) => !committed.includes(file));
    expect(built.length).toBeGreaterThan(0);
    // Every file in the built directories is one sync wrote this run: a built file left unwritten, since it was there
    // before, would escape the ignore check, and a file written outside them would be built but never pruned.
    expect([...built].sort()).toEqual(builtDirectories(product).flatMap((dir) => listFiles(root, dir)).sort());
    expect(ignored(root, built)).toEqual([...built].sort());
    expect(ignored(root, committed)).toEqual([]);
  }, COLD_SYNC_TIMEOUT_MS);

  it.each(FIXTURE_NAMES)(
    "%s: prettier in each component leaves every file sync writes there alone, since check compares their bytes",
    async (name) => {
      const root = copyFixture(name);
      runSync(root);
      const product = readProduct(root);
      const ready = preflight(product, 'sync').ready;
      expect(ready).toBeDefined();
      const all = generate(product, ready!, { built: true }).map((o) => o.file);
      // The files under no component are the product's own i18n/ directory, which no component's prettier reaches.
      const inComponents = all.filter((f) => !f.startsWith('i18n/'));
      expect(inComponents.length).toBeGreaterThan(0);
      expect(await formatted(product, inComponents)).toEqual([]);
      // Control: without the .prettierignore files, prettier would format the committed sources sync writes.
      const committed = generate(product, ready!, { built: false })
        .map((o) => o.file)
        .filter((f) => /\.(ts|json)$/.test(f) && !f.startsWith('i18n/'));
      for (const c of product.components) renameSync(path.join(root, c.path, '.prettierignore'), path.join(root, c.path, 'prettierignore.off'));
      expect(await formatted(product, committed)).toEqual([...committed].sort());
    },
  );
});
