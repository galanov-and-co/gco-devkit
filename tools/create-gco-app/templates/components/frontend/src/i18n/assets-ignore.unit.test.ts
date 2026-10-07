import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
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

  async function build(output: string, outDir: string): Promise<string> {
    const root = await mkdtemp(path.join(os.tmpdir(), 'assets-ignore-'));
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

  it('leaves an SSR build alone', async () => {
    const root = await build('server', 'dist/main');
    expect(existsSync(path.join(root, 'dist/main/.assetsignore'))).toBe(true);
    expect(existsSync(path.join(root, 'dist/.assetsignore'))).toBe(false);
  });
});
