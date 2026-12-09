/**
 * Every runtime entry point stays inside its import boundary (design §4.7): only
 * `./react` may import React, and only `./build` may import Node. The entry points are read from `package.json` `exports`, so a new one is
 * checked the moment it is exported.
 *
 * The self-check runs the same machinery over fixtures that must be caught; if
 * the forbidden-module predicate stopped firing, the entry-point assertions
 * would pass vacuously and only the self-check would go red.
 */

import { build } from 'esbuild';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { allowedClasses, DATA_EXPORTS, ENTRY_ALIASES, ENTRY_POLICY, findBoundaryViolations } from './boundary.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(PACKAGE_ROOT, 'test/fixtures/boundary');

interface ExportTarget {
  readonly types?: string;
  readonly default?: string;
}

const manifest = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
  name: string;
  exports: Record<string, ExportTarget | string>;
  sideEffects?: unknown;
};
/** The entry points: every export key but the data exports, which ship files, not code to bundle. */
const exportKeys = Object.keys(manifest.exports).filter((key) => !(key in DATA_EXPORTS));
const entryTarget = (key: string): ExportTarget | undefined => {
  const target = manifest.exports[key];
  return typeof target === 'string' ? undefined : target;
};

/** The source file an export's `default` target is compiled from. */
function sourceOf(exportKey: string): string {
  const target = entryTarget(exportKey)?.default;
  if (target === undefined || !/^\.\/dist\/.+\.js$/.test(target)) {
    throw new Error(`Export "${exportKey}" has no ./dist/**/*.js default target: ${String(target)}`);
  }
  const source = path.join(PACKAGE_ROOT, target.replace(/^\.\/dist\//, 'src/').replace(/\.js$/, '.ts'));
  if (!existsSync(source)) {
    throw new Error(`Export "${exportKey}" targets ${target}, but its source ${source} does not exist`);
  }
  return source;
}

describe('self-check: the boundary catches what it must', () => {
  it('reports every Node and React import of a fixture declared for no runtime, transitive ones included', async () => {
    const { violations } = await findBoundaryViolations(path.join(FIXTURES, 'leaky.js'), [], PACKAGE_ROOT);
    expect(violations.map((v) => `${v.importClass}:${v.specifier}`).sort()).toEqual([
      'node:node:fs',
      'node:node:os',
      'node:path',
      'react:react',
      'react:react-native',
    ]);
    expect(violations.find((v) => v.specifier === 'node:os')?.importer).toBe('test/fixtures/boundary/nested.js');
  });

  it('lets an entry declared for React import React, and still reports its Node imports', async () => {
    const { violations } = await findBoundaryViolations(path.join(FIXTURES, 'leaky.js'), ['react'], PACKAGE_ROOT);
    expect(violations.map((v) => v.specifier).sort()).toEqual(['node:fs', 'node:os', 'path']);
  });

  it('reports nothing for a fixture that imports neither', async () => {
    const report = await findBoundaryViolations(path.join(FIXTURES, 'clean.js'), [], PACKAGE_ROOT);
    expect(report.violations).toEqual([]);
    expect(report.inputs).toContain('test/fixtures/boundary/clean-helper.js');
  });

  it('reports every free reference to a Node global for an entry that may not use Node', async () => {
    const report = await findBoundaryViolations(path.join(FIXTURES, 'node-globals.js'), [], PACKAGE_ROOT);
    expect(report.violations.map((v) => `${v.importClass}:${v.specifier}`)).toEqual([
      'node:Buffer',
      'node:clearImmediate',
      'node:global',
      'node:process',
      'node:require',
      'node:setImmediate',
    ]);
    const allowed = await findBoundaryViolations(path.join(FIXTURES, 'node-globals.js'), ['node'], PACKAGE_ROOT);
    expect(allowed.violations).toEqual([]);
  });

  it('reports a computed read with a string-literal key, through globalThis or self', async () => {
    const report = await findBoundaryViolations(path.join(FIXTURES, 'node-globals-computed.js'), [], PACKAGE_ROOT);
    expect(report.violations.map((v) => v.specifier)).toEqual(['Buffer', 'setImmediate']);
  });

  it('has the limits boundary.ts names: destructured and variable-keyed reads unseen, typeof flagged', async () => {
    const report = await findBoundaryViolations(path.join(FIXTURES, 'node-globals-limits.js'), [], PACKAGE_ROOT);
    expect(report.inputs).toContain('test/fixtures/boundary/node-globals-limits.js');
    expect(report.violations.map((v) => v.specifier)).toEqual(['process']);
  });

  it('reports no Node global a local declaration of the same name shadows', async () => {
    const report = await findBoundaryViolations(path.join(FIXTURES, 'shadowed-globals.js'), [], PACKAGE_ROOT);
    expect(report.inputs).toContain('test/fixtures/boundary/shadowed-globals.js');
    expect(report.violations).toEqual([]);
  });

  it('refuses an export the design does not declare', () => {
    expect(() => allowedClasses('./server')).toThrow(/not an entry point the design declares/);
  });
});

describe('the exports map', () => {
  it('names types beside the default target of every entry point', () => {
    for (const key of exportKeys) {
      const target = entryTarget(key);
      expect(target?.default, key).toMatch(/^\.\/dist\/.+\.js$/);
      expect(target?.types, key).toBe(target?.default?.replace(/\.js$/, '.d.ts'));
    }
  });

  it('maps each data export, and only it, to its own files under vendor/', () => {
    const dataKeys = Object.keys(manifest.exports).filter((key) => typeof manifest.exports[key] === 'string');
    expect(Object.fromEntries(dataKeys.map((key) => [key, manifest.exports[key]]))).toEqual(DATA_EXPORTS);
  });

  it('resolves every alias to the same module as the entry point it aliases', () => {
    for (const [alias, canonical] of Object.entries(ENTRY_ALIASES)) {
      if (!(alias in manifest.exports)) continue;
      expect(manifest.exports[alias], alias).toEqual(manifest.exports[canonical]);
    }
  });

  it('grants React only to ./react, and Node only to ./build', () => {
    const grants = Object.entries(ENTRY_POLICY)
      .flatMap(([key, classes]) => classes.map((c) => `${c}:${key}`))
      .sort();
    expect(grants).toEqual(['node:./build', 'react:./react']);
  });
});

describe.each(exportKeys)('entry point %s', (exportKey) => {
  it('imports nothing its runtime does not allow', async () => {
    const source = sourceOf(exportKey);
    const { violations, inputs } = await findBoundaryViolations(source, allowedClasses(exportKey), PACKAGE_ROOT);
    expect(inputs).toContain(path.relative(PACKAGE_ROOT, source));
    expect(violations).toEqual([]);
  });
});

// The carried files are side-effect modules that call the FormatJS class on `Intl`: any runtime may load one.
const CARRIED = path.join(PACKAGE_ROOT, 'vendor/formatjs-data');
const carriedFiles = readdirSync(CARRIED, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.js'))
  .sort();

describe('the carried FormatJS data, ./formatjs-data/*', () => {
  it('holds the four sets of gn, pap, ts and tpi', () => {
    expect(carriedFiles).toHaveLength(16);
  });

  it.each(carriedFiles)('%s imports nothing, so any runtime may load it', async (file) => {
    const { violations, inputs } = await findBoundaryViolations(path.join(CARRIED, file), [], PACKAGE_ROOT);
    expect(inputs).toEqual([path.relative(PACKAGE_ROOT, path.join(CARRIED, file))]);
    expect(violations).toEqual([]);
  });
});

describe('the registry data', () => {
  it('reaches ./registry as generated TypeScript, never the YAML source, its parser or the build scripts', async () => {
    const { violations, inputs } = await findBoundaryViolations(sourceOf('./registry'), [], PACKAGE_ROOT);
    expect(violations).toEqual([]);
    expect(inputs).toContain('src/registry/data.generated.ts');
    expect(inputs.filter((input) => /(?:^|\/)(?:yaml|scripts)\/|\.ya?ml$/.test(input))).toEqual([]);
  });

  it('reaches . only through the compact format module, not the whole registry', async () => {
    const { inputs } = await findBoundaryViolations(sourceOf('.'), [], PACKAGE_ROOT);
    expect(inputs).toContain('src/registry/format.generated.ts');
    expect(inputs).not.toContain('src/registry/data.generated.ts');
  });

  // Phase 7 step 2: `formatDataSets` reads per-engine `capabilities`, so `./workers` bundles the language rows, by the
  // executor's choice at step 4.6 (43.8 KB raw); this bounds them there.
  it('bundles the registry’s language rows into ./workers once minified, within the rows’ raw size', async () => {
    const { metafile } = await build({
      entryPoints: [sourceOf('./workers')],
      absWorkingDir: PACKAGE_ROOT,
      bundle: true,
      minify: true,
      format: 'esm',
      platform: 'neutral',
      write: false,
      metafile: true,
      logLevel: 'silent',
    });
    const output = Object.values(metafile.outputs)[0];
    const registry = output?.inputs['src/registry/data.generated.ts']?.bytesInOutput;
    expect(registry).toBeGreaterThan(1024);
    expect(registry).toBeLessThan(43_800);
  });
});

describe('the message runtime', () => {
  const parserOrCompiler = (input: string): boolean =>
    /icu-messageformat-parser|vendor\/icu-minify\/esm\/production\/compile\.js$/.test(input);

  it.each(['.', './workers', './react'])('reaches %s with icu-minify’s formatter, never its compiler or the ICU parser', async (key) => {
    const { inputs } = await findBoundaryViolations(sourceOf(key), allowedClasses(key), PACKAGE_ROOT);
    expect(inputs).toContain('vendor/icu-minify/esm/production/format.js');
    expect(inputs.filter(parserOrCompiler)).toEqual([]);
  });

  it('compiles in ./build with the vendored compiler, which imports the ICU parser', async () => {
    const { inputs, violations } = await findBoundaryViolations(sourceOf('./build'), allowedClasses('./build'), PACKAGE_ROOT);
    expect(violations).toEqual([]);
    expect(inputs).toContain('vendor/icu-minify/esm/production/compile.js');
    expect(inputs.some((input) => input.includes('icu-messageformat-parser'))).toBe(true);
  });
});

describe('the locale cookie', () => {
  // A language switcher in a browser island imports the cookie's name and writer alone; through the router's module
  // they carried the registry's language rows (esbuild 0.28.2: 29 984 B minified for the name alone).
  it.each([
    ['the name', 'LOCALE_COOKIE_NAME', 'console.log(LOCALE_COOKIE_NAME);'],
    ['the writer', 'localeCookie', "console.log(localeCookie('de'));"],
  ])('reaches a browser bundle that imports only %s without the router or the registry', async (_label, name, use) => {
    const entry = `./${path.relative(PACKAGE_ROOT, sourceOf('./routing'))}`;
    const { metafile, outputFiles } = await build({
      stdin: { contents: `import { ${name} } from '${entry}';\n${use}\n`, resolveDir: PACKAGE_ROOT },
      absWorkingDir: PACKAGE_ROOT,
      bundle: true,
      minify: true,
      format: 'esm',
      platform: 'browser',
      write: false,
      metafile: true,
      logLevel: 'silent',
    });
    // `metafile.inputs` lists every file read; what the bundle carries is an output's inputs with bytes in it.
    const output = Object.values(metafile.outputs)[0];
    const carried = Object.entries(output?.inputs ?? {})
      .filter(([, input]) => input.bytesInOutput > 0)
      .map(([file]) => file);
    expect(carried.filter((file) => file.startsWith('src/')).sort()).toEqual(['src/routing/cookie.ts']);
    expect(outputFiles[0]?.text).toContain('"locale"');
    expect(output?.bytes).toBeLessThan(256);
  });
});

describe('sideEffects', () => {
  // A bundler drops an unused module only when the package says it has no side effects: without the field,
  // `resolveFormatLocale` from `./registry` carried the whole row table (esbuild 0.28.2, 31715 B minified; 1954 B
  // with it). The polyfill entry is imported for its side effects alone, so `false` would make a bundler drop it.
  it('names the polyfill entry, the module it keeps Hermes’s dates in, and the carried data, and nothing else, as having side effects', () => {
    const polyfills = [...new Set(['./react-native', './polyfill/react-native'].map((key) => entryTarget(key)?.default))];
    expect(polyfills).toEqual(['./dist/react-native/index.js']);
    expect(manifest.sideEffects).toEqual([...polyfills, './dist/react-native/keep-hermes-dates.js', './vendor/formatjs-data/*/*.js']);
  });

  // A carried file registers its data with the FormatJS class on `Intl` and exports nothing, so an app imports it for
  // its side effects alone, as it imports FormatJS's own locale-data files.
  it('keeps a carried file a bundle imports for its side effects alone', async () => {
    const { outputFiles } = await build({
      stdin: { contents: `import '${manifest.name}/formatjs-data/intl-numberformat/pap.js';`, resolveDir: PACKAGE_ROOT },
      absWorkingDir: PACKAGE_ROOT,
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      write: false,
      logLevel: 'silent',
    });
    expect(outputFiles[0]?.text).toContain('__addLocaleData');
  });
});
