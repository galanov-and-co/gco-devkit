/**
 * The `./picker` module's limit: 3,072 B gzip -9, the lean matcher included and the product's table excluded (the
 * table is passed in at init, so it rides the product's script budget instead). The bundle is the one a product's
 * build makes of the entry: minified ESM for ES2020 browsers.
 */
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIMIT = 3072;

describe('the ./picker bundle', () => {
  it(`stays within ${LIMIT} B gzip -9`, async () => {
    const result = await build({
      absWorkingDir: PACKAGE_ROOT,
      entryPoints: ['src/picker/index.ts'],
      bundle: true,
      minify: true,
      format: 'esm',
      target: 'es2020',
      platform: 'browser',
      write: false,
      metafile: true,
      logLevel: 'silent',
    });
    const [output] = result.outputFiles;
    expect(output).toBeDefined();
    // The matcher is in, and no registry data rode along with it.
    const inputs = Object.keys(result.metafile.inputs).sort();
    expect(inputs).toContain('src/picker/match.ts');
    expect(inputs.filter((input) => !/^src\/(?:picker|routing\/cookie)\b/.test(input))).toEqual([]);
    const gzip = gzipSync(output!.contents, { level: 9 }).length;
    console.log(`./picker: ${output!.contents.length} B minified, ${gzip} B gzip -9 (limit ${LIMIT} B)`);
    expect(gzip).toBeLessThanOrEqual(LIMIT);
  });
});
