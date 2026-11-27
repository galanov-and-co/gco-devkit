/**
 * Two browser budgets, each the bundle a product's build makes: minified ESM for ES2020 browsers, gzip -9.
 * - The `./picker` module: 3,072 B, the lean matcher included and the product's table excluded (the table is passed
 *   in at init, so it rides the product's script budget instead).
 * - fa's generated format-data module, what a Persian page's runtime-formatting island downloads beside the root entry
 *   (left out here): FormatJS's date and list classes with fa's data, since fa's date formats through FormatJS in
 *   every browser (decisions.md decision 83).
 */
import { build } from 'esbuild';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { writeFormatData } from '../src/build/format-data.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIMIT = 3072;
const FA_LIMIT = 65_536;

async function bundled(entry: string, external: string[] = []) {
  const result = await build({
    absWorkingDir: PACKAGE_ROOT,
    entryPoints: [entry],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2020',
    platform: 'browser',
    write: false,
    metafile: true,
    logLevel: 'silent',
    external,
    // A generated module sits outside the package; its FormatJS imports resolve from this package's install.
    nodePaths: [path.join(PACKAGE_ROOT, 'node_modules')],
  });
  const [output] = result.outputFiles;
  expect(output).toBeDefined();
  return { result, bytes: output!.contents.length, gzip: gzipSync(output!.contents, { level: 9 }).length };
}

describe('the ./picker bundle', () => {
  it(`stays within ${LIMIT} B gzip -9`, async () => {
    const { result, bytes, gzip } = await bundled('src/picker/index.ts');
    // The matcher is in, and no registry data rode along with it.
    const inputs = Object.keys(result.metafile.inputs).sort();
    expect(inputs).toContain('src/picker/match.ts');
    expect(inputs.filter((input) => !/^src\/(?:picker|routing\/cookie)\b/.test(input))).toEqual([]);
    console.log(`./picker: ${bytes} B minified, ${gzip} B gzip -9 (limit ${LIMIT} B)`);
    expect(gzip).toBeLessThanOrEqual(LIMIT);
  });
});

describe("fa's browser format-data module", () => {
  it(`stays within ${FA_LIMIT} B gzip -9`, async () => {
    const [file] = writeFormatData(['fa'], 'browser', mkdtempSync(path.join(tmpdir(), 'i18n-fa-module-')));
    const { result, bytes, gzip } = await bundled(file!, ['@galanov-and-co/i18n']);
    const formatjs = Object.keys(result.metafile.inputs).flatMap((input) => /@formatjs\/(intl-(?:datetimeformat|listformat|numberformat|relativetimeformat))\//.exec(input)?.[1] ?? []);
    expect([...new Set(formatjs)].sort()).toEqual(['intl-datetimeformat', 'intl-listformat']);
    console.log(`fa format-data module: ${bytes} B minified, ${gzip} B gzip -9 (limit ${FA_LIMIT} B)`);
    expect(gzip).toBeLessThanOrEqual(FA_LIMIT);
  });
});
