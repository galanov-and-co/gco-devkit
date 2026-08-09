/**
 * Packaging guard — what actually ships in the published tarball.
 *
 * The acceptance suite scaffolds from the on-disk `templates/` dir, so it is
 * structurally blind to publish-time loss: a template can be present in the repo,
 * pass every test, and still be missing from the package a user installs. This
 * suite asserts on the tarball itself, which is the only place that bug is visible.
 *
 * The bug it exists to prevent: **npm strips any file named `.gitignore` from a
 * tarball**, unconditionally, whatever `files` says. The ignore templates therefore
 * ship as `gitignore` and are renamed on copy (`templateDestPath`). If someone
 * "fixes" a template back to `.gitignore`, every repo scaffolded from the published
 * package silently loses its ignore rules — `node_modules` becomes committable and,
 * worse, so does a real `.dev.vars` / `.env` (`portfolio/rules/secrets.md`: runtime
 * secrets are never committed).
 */

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it, beforeAll } from 'vitest';

const execFileAsync = promisify(execFile);
const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface PackResult {
  files: { path: string }[];
}

/**
 * `npm pack --json` reports one entry per packed package, but the SHAPE of that
 * report changed: npm <= 11 emits an array, npm >= 12 emits an object keyed by
 * package name. Accept both — this guard must not go red (or, worse, silently
 * vacuous) just because the local npm and the CI runner's npm disagree.
 */
function parsePackReport(stdout: string): PackResult {
  const parsed: unknown = JSON.parse(stdout);
  const entries = Array.isArray(parsed)
    ? (parsed as PackResult[])
    : Object.values(parsed as Record<string, PackResult>);

  const [result] = entries;
  if (!result || !Array.isArray(result.files)) {
    throw new Error(
      `Unrecognized \`npm pack --json\` output shape — the packaging guard cannot ` +
        `read the file list, so it would pass vacuously. Raw output: ${stdout.slice(0, 500)}`,
    );
  }
  return result;
}

/** Every path npm would actually publish. */
async function packedFiles(): Promise<string[]> {
  const { stdout } = await execFileAsync(
    'npm',
    ['pack', '--dry-run', '--json'],
    { cwd: PKG_ROOT, maxBuffer: 10 * 1024 * 1024 },
  );
  return parsePackReport(stdout).files.map((f) => f.path);
}

describe('packaging — the published tarball', () => {
  let files: string[];

  beforeAll(async () => {
    files = await packedFiles();
  }, 120_000);

  it('ships an ignore template for every component that needs one', () => {
    // Named `gitignore` (dotless) precisely so npm does not strip them.
    const ignores = files.filter((f) => path.basename(f) === 'gitignore');
    expect(
      ignores.sort(),
      'ignore templates missing from the tarball — a scaffold from npm would have no ignore rules',
    ).toEqual(
      [
        'templates/components/frontend/gitignore',
        'templates/components/go/gitignore',
        'templates/components/mobile/gitignore',
        'templates/components/worker/gitignore',
        'templates/root/e2e/gitignore',
        'templates/root/gitignore',
      ].sort(),
    );
  });

  it('contains no `.gitignore` template — npm would silently drop it', () => {
    // The failure mode is invisible: the file exists in the repo, the tests pass,
    // and it is simply absent from what users install. So we assert the source
    // shape too, not just the tarball.
    const dotted = files.filter((f) => path.basename(f) === '.gitignore');
    expect(dotted, 'npm strips these — rename to `gitignore`').toEqual([]);
  });

  it('ships the values-free env templates the secrets convention points at', () => {
    for (const f of [
      'templates/components/worker/.dev.vars.example',
      'templates/components/frontend/.env.example',
      'templates/components/mobile/.env.example',
    ]) {
      expect(files, `${f} missing from the tarball`).toContain(f);
    }
  });

  it('ships every declared bin target', async () => {
    // `gco-devkit`, `gco-wiki`, and every scaffolded project reach
    // `check-override-firing` as a published bin — a relative path into a devkit
    // checkout is not something a consuming repo can rely on. A bin whose target
    // is not in `files` installs as a dangling symlink and fails at run time.
    const pkg = JSON.parse(
      await readFile(path.join(PKG_ROOT, 'package.json'), 'utf-8'),
    ) as { bin: Record<string, string> };

    const targets = Object.values(pkg.bin);
    expect(targets.length).toBeGreaterThan(1);

    for (const target of targets) {
      const rel = target.replace(/^\.\//, '');
      expect(files, `bin target ${rel} missing from the tarball`).toContain(rel);
    }
  });

  it('guards each bin against the symlink entrypoint trap', async () => {
    // npm links a bin as `node_modules/.bin/<name>` -> the real file, so
    // `process.argv[1]` is the SYMLINK while `import.meta.url` is the target. A
    // `path.resolve` comparison between them never matches: the CLI exits 0
    // having done nothing, which for a checker is the exact silent-green failure
    // it exists to catch. Reproduced against a real `npm install` of the tarball.
    const pkg = JSON.parse(
      await readFile(path.join(PKG_ROOT, 'package.json'), 'utf-8'),
    ) as { bin: Record<string, string> };

    for (const target of Object.values(pkg.bin)) {
      const source = await readFile(path.join(PKG_ROOT, target), 'utf-8');
      if (!source.includes('import.meta.url')) continue;

      expect(
        source.includes('realpathSync'),
        `${target} compares import.meta.url to argv[1] without realpath — ` +
          `it will silently no-op when run via node_modules/.bin`,
      ).toBe(true);
    }
  });
});
