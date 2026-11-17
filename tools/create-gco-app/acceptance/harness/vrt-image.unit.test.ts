/**
 * Unit coverage for `harness/vrt-image.ts`: the image reference is read off the
 * script the scaffold runs, and the ownership walk reports every entry another
 * uid owns while skipping the host install.
 */

import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { cleanupDir } from './workspace.js';
import { filesNotOwnedBy, frontendVrtImageRef, vrtRunnerImageRef } from './vrt-image.js';

const SCRIPT =
  'docker run --rm --platform=linux/amd64 --ipc=host --user "$(id -u):$(id -g)" -e CI ' +
  '-v "$(cd ../.. && pwd)":/work -w "/work/frontend/main" ghcr.io/galanov-and-co/vrt-runner:v2 ' +
  'pnpm exec playwright test --config=playwright.vrt.config.ts';

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await cleanupDir(root);
});

async function tree(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vrt-image-unit-'));
  roots.push(root);
  await mkdir(path.join(root, '.vrt', 'html-report'), { recursive: true });
  await writeFile(path.join(root, '.vrt', 'html-report', 'index.html'), '');
  await mkdir(path.join(root, 'tests', 'a.vrt.test.ts-snapshots'), { recursive: true });
  await writeFile(path.join(root, 'tests', 'a.vrt.test.ts-snapshots', 'home-linux.png'), '');
  // A PNG outside a snapshots directory (a site asset) is not a baseline.
  await writeFile(path.join(root, 'logo.png'), '');
  await mkdir(path.join(root, 'node_modules', 'x'), { recursive: true });
  await writeFile(path.join(root, 'node_modules', 'x', 'index.js'), '');
  await symlink('/nonexistent-target', path.join(root, 'dangling'));
  return root;
}

describe('vrtRunnerImageRef', () => {
  it('reads the floating major tag the script runs', () => {
    expect(vrtRunnerImageRef(SCRIPT)).toBe('ghcr.io/galanov-and-co/vrt-runner:v2');
  });

  it('reads an exact version tag whole', () => {
    expect(vrtRunnerImageRef(SCRIPT.replace(':v2', ':v2.1.1'))).toBe('ghcr.io/galanov-and-co/vrt-runner:v2.1.1');
  });

  it('refuses a script that names no vrt-runner image', () => {
    expect(() => vrtRunnerImageRef(SCRIPT.replace('vrt-runner:v2', 'other:v2'))).toThrow(/no ghcr.io/);
  });

  it('reads the image off a frontend package.json script', async () => {
    const root = await tree();
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ scripts: { 'vrt:check': SCRIPT } }));
    await expect(frontendVrtImageRef(root)).resolves.toBe('ghcr.io/galanov-and-co/vrt-runner:v2');
    await expect(frontendVrtImageRef(root, 'vrt:update')).rejects.toThrow(/has no vrt:update script/);
  });
});

describe('filesNotOwnedBy', () => {
  it('finds nothing foreign in a tree this process wrote, and counts the baselines it walked', async () => {
    const root = await tree();
    const result = await filesNotOwnedBy(root, process.getuid!());
    expect(result.foreign).toEqual([]);
    expect(result.baselines).toBe(1);
    // .vrt, html-report, index.html, tests, snapshots dir, baseline, logo.png, dangling symlink — node_modules skipped.
    expect(result.checked).toBe(8);
  });

  it('reports every walked entry, without following symlinks, when another uid is expected', async () => {
    const root = await tree();
    const other = process.getuid!() + 1;
    const result = await filesNotOwnedBy(root, other);
    expect(result.foreign).toHaveLength(8);
    expect(result.foreign).toContain(`.vrt/html-report/index.html uid=${process.getuid!()}`);
    expect(result.foreign.some((entry) => entry.startsWith('node_modules'))).toBe(false);
  });
});
