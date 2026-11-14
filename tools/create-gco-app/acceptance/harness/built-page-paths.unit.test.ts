/**
 * Unit coverage for `builtPagePaths` — the enumerator behind the page-weight
 * React-island row's leg (c) (gco-devkit#529).
 *
 * The row used to key one budget entry on the DEFAULT-locale page path. The
 * build also emits a pseudo-locale twin (`/<fe>/en-XA/react-probe`) carrying the
 * same island, which matched no key and failed the check. Leg (c) now keys every
 * built locale page of the probe, read from `dist/` rather than from the
 * scenario's declared locales, so a new locale cannot slip past. These cases pin
 * what "every built page of a route" means.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { builtPagePaths } from './run.js';

const created: string[] = [];

/** A frontend directory whose `dist/` holds `files` (paths relative to dist). */
async function makeFrontend(files: readonly string[]): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'gco-built-pages-'));
  created.push(dir);
  for (const file of files) {
    const abs = path.join(dir, 'dist', file);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, '<!doctype html>', 'utf-8');
  }
  return dir;
}

afterEach(async () => {
  while (created.length > 0) {
    const dir = created.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

describe('builtPagePaths', () => {
  it('returns every locale page of the route, sorted, and no other page', async () => {
    const fe = await makeFrontend([
      'main/en/index.html',
      'main/en/about/index.html',
      'main/en/react-probe/index.html',
      'main/en-XA/index.html',
      'main/en-XA/react-probe/index.html',
      'main/_astro/ReactProbe.abc123.js',
    ]);
    expect(await builtPagePaths(fe, 'react-probe')).toEqual([
      '/main/en-XA/react-probe',
      '/main/en/react-probe',
    ]);
  });

  it('finds a locale nobody declared — the list comes from the build', async () => {
    const fe = await makeFrontend([
      'main/en/react-probe/index.html',
      'main/qps-ploc/react-probe/index.html',
    ]);
    expect(await builtPagePaths(fe, 'react-probe')).toEqual([
      '/main/en/react-probe',
      '/main/qps-ploc/react-probe',
    ]);
  });

  it('maps a file-format page (`<route>.html`) to the same path the checker keys', async () => {
    const fe = await makeFrontend(['main/en/react-probe.html']);
    expect(await builtPagePaths(fe, 'react-probe')).toEqual([
      '/main/en/react-probe',
    ]);
  });

  it('anchors on the whole final segment: a route that merely contains it does not count', async () => {
    const fe = await makeFrontend([
      'main/en/react-probe-extra/index.html',
      'main/en/not-react-probe/index.html',
      'main/en/react-probe/child/index.html',
      'main/en/react-probe.html.bak',
    ]);
    expect(await builtPagePaths(fe, 'react-probe')).toEqual([]);
  });

  it('ignores a same-route file that is not HTML', async () => {
    const fe = await makeFrontend([
      'main/en/react-probe.json',
      'main/en/react-probe.webp',
    ]);
    expect(await builtPagePaths(fe, 'react-probe')).toEqual([]);
  });

  it('throws when there is no dist/ — the build never ran', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'gco-built-pages-'));
    created.push(dir);
    await expect(builtPagePaths(dir, 'react-probe')).rejects.toThrow(/dist/);
  });
});
