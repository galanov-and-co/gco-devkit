// @vitest-environment node
import type { AstroConfig } from 'astro';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notFoundPages } from './not-found-pages.ts';

let dist: string;
beforeEach(() => {
  dist = mkdtempSync(path.join(tmpdir(), 'not-found-'));
});
afterEach(() => {
  rmSync(dist, { recursive: true });
});

async function build(output: AstroConfig['output']) {
  const injectRoute = vi.fn();
  const { hooks } = notFoundPages(['en', 'de']);
  await hooks['astro:config:setup']!({ config: { output }, injectRoute } as never);
  for (const [{ pattern }] of injectRoute.mock.calls as [{ pattern: string }][]) {
    mkdirSync(path.join(dist, pattern), { recursive: true });
    writeFileSync(path.join(dist, pattern, 'index.html'), '');
  }
  await hooks['astro:build:done']!({ dir: pathToFileURL(`${dist}/`) } as never);
  return injectRoute;
}

describe('notFoundPages', () => {
  it('writes one 404.html per language of a static site', async () => {
    await build('static');
    expect(existsSync(path.join(dist, 'en/404.html'))).toBe(true);
    expect(existsSync(path.join(dist, 'de/404.html'))).toBe(true);
    expect(existsSync(path.join(dist, 'de/404'))).toBe(false);
  });

  it('finds the page whatever the root of the site is', async () => {
    const [[{ entrypoint }]] = (await build('static')).mock.calls as [[{ entrypoint: URL }]];
    expect(path.isAbsolute(fileURLToPath(entrypoint))).toBe(true);
    expect(existsSync(entrypoint)).toBe(true);
  });

  it('adds nothing to a server', async () => {
    expect(await build('server')).not.toHaveBeenCalled();
  });
});
