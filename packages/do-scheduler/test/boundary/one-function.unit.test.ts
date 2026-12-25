/** A Worker that imports one function of the built package bundles that function, not the cron parser beside it. */
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The files that have code in the bundle of a Worker that uses `name`, bundled as Wrangler does. */
async function bundled(name: string): Promise<string[]> {
  const { metafile } = await build({
    stdin: {
      contents: `import { ${name} } from './dist/index.js'; export default ${name};`,
      resolveDir: PACKAGE_ROOT,
    },
    absWorkingDir: PACKAGE_ROOT,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    conditions: ['workerd', 'worker', 'browser'],
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  return Object.values(metafile.outputs).flatMap(({ inputs }) =>
    Object.entries(inputs)
      .filter(([file, { bytesInOutput }]) => file !== '<stdin>' && bytesInOutput > 0)
      .map(([file]) => file),
  );
}

it('bundles the sweep line without the scheduler and its cron parser', async () => {
  expect((await bundled('logSweepSummary')).sort()).toEqual(['dist/log.js', 'dist/sweep.js']);
});

it('bundles the cron parser with the scheduler', async () => {
  const files = await bundled('createScheduler');

  expect(files.some((file) => file.includes('/cron-parser/'))).toBe(true);
  expect(files.some((file) => file.includes('/luxon/'))).toBe(true);
});
