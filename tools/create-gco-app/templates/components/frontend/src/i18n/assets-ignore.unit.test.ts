import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { assetsIgnoreAtAssetsRoot, assetsIgnoreTarget } from './assets-ignore.ts';

type ConfigDone = (options: { config: { output: string; root: URL; outDir: URL } }) => void;
type BuildDone = (options: { dir: URL }) => Promise<void>;

const ROOT = new URL('file:///app/frontend/main/');

describe('assets ignore at the assets root', () => {
  it('leaves a sole frontend, whose outDir is the assets root, alone', () => {
    expect(assetsIgnoreTarget(ROOT, new URL('dist/', ROOT))).toBeUndefined();
  });

  it('targets dist/.assetsignore for a frontend built under dist/<name>/', () => {
    expect(assetsIgnoreTarget(ROOT, new URL('dist/main/', ROOT))?.href).toBe(
      'file:///app/frontend/main/dist/.assetsignore',
    );
  });

  it('targets dist/.assetsignore for a frontend built deeper under dist/', () => {
    expect(assetsIgnoreTarget(ROOT, new URL('dist/a/b/', ROOT))?.href).toBe(
      'file:///app/frontend/main/dist/.assetsignore',
    );
  });

  it('leaves a build outside dist/, such as an integration setup into .integration-builds/x/, alone', () => {
    expect(assetsIgnoreTarget(ROOT, new URL('.integration-builds/x/', ROOT))).toBeUndefined();
  });

  it('leaves a sibling whose name starts with dist alone', () => {
    expect(assetsIgnoreTarget(ROOT, new URL('dist-other/', ROOT))).toBeUndefined();
  });

  async function build(output: string, outDir: string, root?: string): Promise<string> {
    root ??= await mkdtemp(path.join(os.tmpdir(), 'assets-ignore-'));
    const out = path.join(root, outDir);
    await mkdir(out, { recursive: true });
    await writeFile(path.join(out, '.assetsignore'), '**/en-XA/\n');
    const { hooks } = assetsIgnoreAtAssetsRoot();
    const rootUrl = pathToFileURL(`${root}/`);
    const outUrl = pathToFileURL(`${out}/`);
    (hooks['astro:config:done'] as unknown as ConfigDone)({
      config: { output, root: rootUrl, outDir: outUrl },
    });
    await (hooks['astro:build:done'] as unknown as BuildDone)({ dir: outUrl });
    return root;
  }

  it('moves a based static build file to dist/', async () => {
    const root = await build('static', 'dist/main');
    expect(existsSync(path.join(root, 'dist/main/.assetsignore'))).toBe(false);
    expect(await readFile(path.join(root, 'dist/.assetsignore'), 'utf8')).toBe('**/en-XA/\n');
  });

  it('keeps the file of a static build outside dist/ in its own outDir, with no dist/ present', async () => {
    const root = await build('static', '.integration-builds/x');
    expect(await readFile(path.join(root, '.integration-builds/x/.assetsignore'), 'utf8')).toBe(
      '**/en-XA/\n',
    );
    expect(existsSync(path.join(root, 'dist'))).toBe(false);
  });

  it('leaves an existing dist/.assetsignore untouched when a static build lands outside dist/', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'assets-ignore-'));
    const deployed = path.join(root, 'dist/.assetsignore');
    await mkdir(path.dirname(deployed));
    await writeFile(deployed, '_worker/\n');
    const before = await stat(deployed);
    await build('static', '.integration-builds/x', root);
    const after = await stat(deployed);
    expect(await readFile(deployed, 'utf8')).toBe('_worker/\n');
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs]);
    expect(await readFile(path.join(root, '.integration-builds/x/.assetsignore'), 'utf8')).toBe(
      '**/en-XA/\n',
    );
  });

  it('leaves an SSR build alone', async () => {
    const root = await build('server', 'dist/main');
    expect(existsSync(path.join(root, 'dist/main/.assetsignore'))).toBe(true);
    expect(existsSync(path.join(root, 'dist/.assetsignore'))).toBe(false);
  });
});
