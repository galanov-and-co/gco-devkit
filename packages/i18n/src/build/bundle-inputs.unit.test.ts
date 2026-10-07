import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterAll, describe, expect, it } from 'vitest';

import { FormatClassesMissingError } from '../shared/errors.js';
import { toLocaleTag } from '../shared/locale.js';
import {
  BUNDLE_INPUT_REASONS,
  LEAN_WORKERS_ENTRY,
  SYNCED_CATALOG_FOR,
  assertBundleInputs,
  bundleInputProblems,
  bundleInputsPlugin,
  classifyBundleInput,
  inputsFromMetafile,
  inputsFromRecord,
  scriptSize,
} from './bundle-inputs.js';

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'i18n-bundle-inputs-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const root = path.join(scratch, 'product');
const worker = path.join(root, 'edge/workers/api');
mkdirSync(worker, { recursive: true });
/** The product root as a caller may spell it: through a symlink (`/tmp` is `/private/tmp` on macOS). */
const linkedRoot = path.join(scratch, 'linked');
symlinkSync(root, linkedRoot);

const FORMATJS = `${root}/node_modules/.pnpm/@formatjs+intl-numberformat@9.3.14/node_modules/@formatjs/intl-numberformat`;

describe('classifyBundleInput', () => {
  const cases: ReadonlyArray<readonly [string, string | undefined]> = [
    [`${root}/i18n/fr.json`, 'product-i18n'],
    ['../../../i18n/en.json', 'product-i18n'],
    [`${root}/i18n/translate.lock?raw`, 'product-i18n'],
    [`${root}/frontend/web/public/_i18n/fr.json`, 'built-catalog'],
    ['\0astro:data-layer-content', 'content-data-store'],
    ['astro:data-layer-content-chunk:0', 'content-data-store'],
    [`${FORMATJS}/locale-data/fr.js`, 'formatjs-locale-data'],
    [`${root}/frontend/web/src/i18n/intl/fr.js`, 'formatjs-locale-data'],
    // Passes: a directory named i18n inside a component, the FormatJS code, the content runtime, other virtual ids.
    [`${root}/frontend/web/src/i18n/locales.ts`, undefined],
    [`${root}/i18n-tools/x.ts`, undefined],
    [`${FORMATJS}/src/core.js`, undefined],
    ['\0astro:content', undefined],
    ['\0astro:middleware', undefined],
    ['src/index.ts', undefined],
  ];
  for (const [input, reason] of cases) {
    it(`${JSON.stringify(input)} → ${reason ?? 'passes'}`, () => {
      expect(classifyBundleInput(input, linkedRoot, worker)).toBe(reason);
    });
  }
});

describe('assertBundleInputs', () => {
  const options = { productRoot: root, baseDir: worker };

  it('returns the number of inputs when none is refused', () => {
    expect(assertBundleInputs(['src/index.ts', `${FORMATJS}/src/core.js`], options)).toBe(2);
  });

  it('names every refused input with its reason', () => {
    const inputs = ['src/index.ts', '../../../i18n/fr.json', `${FORMATJS}/locale-data/ar.js`];
    expect(bundleInputProblems(inputs, options)).toEqual([
      { input: '../../../i18n/fr.json', reason: 'product-i18n' },
      { input: `${FORMATJS}/locale-data/ar.js`, reason: 'formatjs-locale-data' },
    ]);
    expect(() => assertBundleInputs(inputs, options)).toThrow(
      /2 refused:\n {2}\.\.\/\.\.\/\.\.\/i18n\/fr\.json is under the product's i18n\/.*\n {2}.*locale-data\/ar\.js is FormatJS locale data/,
    );
  });

  it('refuses an empty input list as nothing checked', () => {
    expect(() => assertBundleInputs([], options)).toThrow('lists no input, so nothing was checked');
  });
});

describe('the FormatJS classes, by the entry `gco-i18n sync` named in the component', () => {
  const at = (name: string): string => `../../../node_modules/.pnpm/@formatjs+${name}@1.0.0/node_modules/@formatjs/${name}/index.js`;
  const classes = ['intl-datetimeformat', 'intl-listformat', 'intl-numberformat', 'intl-relativetimeformat'].map(at);
  const own = ['src/index.ts', SYNCED_CATALOG_FOR, at('icu-messageformat-parser')];
  /** A component directory holding the module sync writes, naming `entry`; none when `entry` is undefined. */
  const component = (name: string, entry?: string): { productRoot: string; baseDir: string } => {
    const baseDir = path.join(root, 'edge/workers', name);
    mkdirSync(path.join(baseDir, 'src/i18n'), { recursive: true });
    if (entry !== undefined) writeFileSync(path.join(baseDir, SYNCED_CATALOG_FOR), `export { catalogFor } from '${entry}';\n`);
    return { productRoot: root, baseDir };
  };

  it('refuses each class where the module names the lean entry, and names the fix', () => {
    const options = component('lean-direct', LEAN_WORKERS_ENTRY);
    // What a direct import of "@galanov-and-co/i18n/workers" bundles: the classes and the matcher they share.
    const inputs = [...own, at('intl-localematcher'), ...classes];
    expect(bundleInputProblems(inputs, options)).toEqual(classes.map((input) => ({ input, reason: 'formatjs-class' })));
    expect(() => assertBundleInputs(inputs, options)).toThrow(`4 refused:\n  ${classes[0]} ${BUNDLE_INPUT_REASONS['formatjs-class']}`);
    expect(BUNDLE_INPUT_REASONS['formatjs-class']).toContain(`import catalogFor from the ${SYNCED_CATALOG_FOR}`);
  });

  it('passes where the module names the lean entry and no class is an input', () => {
    expect(bundleInputProblems(own, component('lean', LEAN_WORKERS_ENTRY))).toEqual([]);
  });

  it('passes the classes where the module names the full entry', () => {
    expect(bundleInputProblems([...own, ...classes], component('full', '@galanov-and-co/i18n/workers'))).toEqual([]);
  });

  it('passes the classes where sync wrote no such module: the rule is off', () => {
    expect(bundleInputProblems([...own, ...classes], component('none'))).toEqual([]);
  });

  it("names the same module and entry in the lean entry's own refusal", () => {
    const { message } = new FormatClassesMissingError(toLocaleTag('ne'), ['number']);
    expect(message).toContain(`import catalogFor from the ${SYNCED_CATALOG_FOR} it writes`);
    expect(message).toContain(`"${LEAN_WORKERS_ENTRY}"`);
  });
});

describe('inputsFromMetafile', () => {
  it("reads esbuild's inputs", () => {
    const file = path.join(scratch, 'meta.json');
    writeFileSync(file, JSON.stringify({ inputs: { 'src/index.ts': {}, '../../../i18n/en.json': {} }, outputs: {} }));
    expect(inputsFromMetafile(file)).toEqual(['src/index.ts', '../../../i18n/en.json']);
  });

  it('refuses a missing, unparsable or empty metafile', () => {
    expect(() => inputsFromMetafile(path.join(scratch, 'absent.json'))).toThrow('cannot read the metafile');
    const bad = path.join(scratch, 'bad.json');
    writeFileSync(bad, '{');
    expect(() => inputsFromMetafile(bad)).toThrow('is not JSON');
    const empty = path.join(scratch, 'empty.json');
    writeFileSync(empty, JSON.stringify({ inputs: {}, outputs: {} }));
    expect(() => inputsFromMetafile(empty)).toThrow('lists no inputs');
    writeFileSync(empty, JSON.stringify({ outputs: {} }));
    expect(() => inputsFromMetafile(empty)).toThrow('lists no inputs');
  });
});

describe('bundleInputsPlugin', () => {
  const outFile = path.join(scratch, 'record/ssr-inputs.json');
  const plugin = bundleInputsPlugin({ outFile });
  const bundle = {
    'entry.mjs': { type: 'chunk', modules: { [`${root}/frontend/web/src/middleware.ts`]: {}, '\0astro:content': {} } },
    'chunks/b.mjs': { type: 'chunk', modules: { [`${root}/frontend/web/src/middleware.ts`]: {}, [`${root}/i18n/fr.json`]: {} } },
    'style.css': { type: 'asset' },
  };

  it('records the sorted, unique module ids of the ssr environment only', () => {
    plugin.generateBundle.call({ environment: { name: 'client' } }, {}, bundle);
    expect(existsSync(outFile)).toBe(false);
    plugin.generateBundle.call({ environment: { name: 'ssr' } }, {}, bundle);
    expect(JSON.parse(readFileSync(outFile, 'utf8'))).toEqual({
      environment: 'ssr',
      inputs: ['\0astro:content', `${root}/frontend/web/src/middleware.ts`, `${root}/i18n/fr.json`],
    });
    expect(inputsFromRecord(outFile)).toHaveLength(3);
  });

  it("removes the last record when the environment's build starts, so a failed build leaves none", () => {
    plugin.buildStart.call({ environment: { name: 'client' } });
    expect(existsSync(outFile)).toBe(true);
    plugin.buildStart.call({ environment: { name: 'ssr' } });
    expect(existsSync(outFile)).toBe(false);
    expect(() => inputsFromRecord(outFile)).toThrow('cannot read the bundle-inputs record');
  });
});

describe('scriptSize', () => {
  it("adds each script file's gzip size, leaving out source maps and wrangler's README.md", () => {
    const out = path.join(scratch, 'dryrun');
    mkdirSync(path.join(out, 'chunks'), { recursive: true });
    const a = Buffer.from('export const a = 1;\n'.repeat(50));
    const b = Buffer.from('export const b = "two";\n'.repeat(20));
    writeFileSync(path.join(out, 'index.js'), a);
    writeFileSync(path.join(out, 'index.js.map'), '{"version":3}');
    writeFileSync(path.join(out, 'README.md'), 'written by wrangler');
    writeFileSync(path.join(out, 'chunks/README.md'), b);
    expect(scriptSize(out)).toEqual({ files: 2, bytes: a.length + b.length, gzipBytes: gzipSync(a).length + gzipSync(b).length });
  });

  it('refuses a directory with no script file, and a missing one', () => {
    const empty = path.join(scratch, 'empty-dryrun');
    mkdirSync(empty);
    writeFileSync(path.join(empty, 'README.md'), 'written by wrangler');
    expect(() => scriptSize(empty)).toThrow('holds no script file');
    expect(() => scriptSize(path.join(scratch, 'absent'))).toThrow('cannot read');
  });
});
