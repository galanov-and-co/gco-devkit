// @vitest-environment node
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { BUILD_OUTPUT, SSR_ASSETS } from '../config/build-output.ts';
import { LOCALES, USER_FACING_LOCALES } from './locales.ts';
import { builtLocales, pseudoAssetsOutsideProduction } from './pseudo-assets.ts';

const SYNCED = '**/en-XA/\n**/ar-XB/\n**/_i18n/en-XA.json\n**/_i18n/ar-XB.json\n';

/** Finishes a build of `output` made in `mode`; returns its root and the upload's ignore file. */
async function build(output: string, mode: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pseudo-assets-'));
  const file = path.join(root, SSR_ASSETS, '.assetsignore');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `_worker/\n${SYNCED}**/en/\n`);
  await writeFile(
    path.join(root, BUILD_OUTPUT, 'config.json'),
    JSON.stringify({ buildContext: { mode } }),
  );
  const hooks = pseudoAssetsOutsideProduction().hooks as Record<
    string,
    (options: unknown) => unknown
  >;
  hooks['astro:config:done']!({ config: { output, root: pathToFileURL(`${root}/`) } });
  await hooks['astro:build:done']!({});
  return { root, ignored: await readFile(file, 'utf8') };
}

describe('the pseudo-locales of an SSR build', () => {
  it('are uploaded and served outside production', async () => {
    const { root, ignored } = await build('server', 'staging');
    expect(ignored).toBe('_worker/\n**/en/\n');
    expect(builtLocales(root)).toEqual(LOCALES);
  });

  it('stay out of production', async () => {
    const { root, ignored } = await build('server', 'production');
    expect(ignored).toContain(SYNCED);
    expect(builtLocales(root)).toEqual(USER_FACING_LOCALES);
  });

  it('leaves a static build alone', async () => {
    expect((await build('static', 'development')).ignored).toContain(SYNCED);
  });
});
