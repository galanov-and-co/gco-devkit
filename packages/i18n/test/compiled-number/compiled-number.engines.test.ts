/**
 * The compiled number formatter's parity with FormatJS in Chromium, WebKit and Gecko (phase-7-cldr-data.md step 5),
 * with its negative control. Setup as `test/registry/registry.engines.test.ts` describes.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

import { parityEntries, swapGroup } from './entries.ts';
import type { Mismatch, ParityEntry } from './parity.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
type Target = 'chromium' | 'webkit' | 'firefox';
interface Browser {
  newPage(): Promise<{ addScriptTag(o: { content: string }): Promise<unknown>; evaluate<R>(fn: () => R): Promise<R> }>;
  close(): Promise<void>;
}

async function parityIn(target: Target, entries: readonly ParityEntry[]): Promise<Mismatch[]> {
  const script = await build({
    stdin: { contents: `import { parity } from './test/compiled-number/parity.ts';\nglobalThis.out = parity(${JSON.stringify(entries)});`, resolveDir: packageRoot, loader: 'ts' },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
  });
  const playwright = (await import(pathToFileURL(path.join(packageRoot, 'probe-engines', 'node_modules', 'playwright', 'index.mjs')).href)) as Record<
    Target,
    { launch(): Promise<Browser> }
  >;
  const browser = await playwright[target].launch();
  try {
    const page = await browser.newPage();
    await page.addScriptTag({ content: script.outputFiles[0]!.text });
    return await page.evaluate(() => (globalThis as unknown as { out: Mismatch[] }).out);
  } finally {
    await browser.close().catch(() => undefined);
  }
}

describe.each(['chromium', 'webkit', 'firefox'] as const)('the compiled number formatter in %s', (target) => {
  it('prints what FormatJS prints; hy’s swapped grouping separator fails, naming hy', async () => {
    expect(await parityIn(target, parityEntries())).toEqual([]);
    const control = await parityIn(target, parityEntries(swapGroup('hy')));
    expect(control.length).toBeGreaterThan(0);
    expect(new Set(control.map(({ locale }) => locale))).toEqual(new Set(['hy']));
  }, 180_000);
});
