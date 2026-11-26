/**
 * Consumer smoke test: the package as a consumer installs it.
 *
 * `pnpm pack` builds the tarball the registry would serve; a throwaway project
 * installs it and imports every entry point the README documents, both polyfill
 * paths included, under Node ESM, through a bundler, and through the
 * TypeScript resolver. Unit tests import from `src/` and cannot see a broken
 * `exports` map or a file missing from `files`; this can. Every `types` and
 * `default` target the `exports` map names must be in the tarball: the
 * TypeScript run alone cannot prove that, because TypeScript falls back to the
 * `.d.ts` beside the `default` target when a `types` path is missing.
 *
 * `pnpm pack` runs with scripts off, so it never rebuilds `dist/` while
 * another process may be reading it. It packs the `dist/` a build left, and the
 * first test proves that `dist/` is what the current sources compile to, so a
 * stale build fails here instead of being tested.
 *
 * The consumer installs offline: the tarball is a `file:` dependency, the
 * `@formatjs` peers are linked to this package's own installed copies, and so
 * is each of its dependencies, by an override in the consumer's own
 * `pnpm-workspace.yaml`. Nothing is read from a store, which on CI sits on
 * another filesystem than the temporary directory and holds none of them.
 */

import { build } from 'esbuild';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TSC = require.resolve('typescript/lib/tsc.js');
const SLOW = 120_000;

const manifest = JSON.parse(await readFile(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
  name: string;
  exports: Record<string, Record<string, string> | string>;
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
};

/** The entry points the `exports` map names: every key but a data export, whose target is a path pattern. */
const exportedEntryPoints = Object.keys(manifest.exports).filter((key) => typeof manifest.exports[key] !== 'string');
/** The data exports: each key's target is a pattern of files shipped as is (`./formatjs-data/*`, the carried data). */
const dataExports = Object.entries(manifest.exports).filter((entry): entry is [string, string] => typeof entry[1] === 'string');

/** This package's own installed copy of `name`, as a `link:` specifier. */
async function linkTo(name: string): Promise<string> {
  return `link:${await realpath(path.join(PACKAGE_ROOT, 'node_modules', name))}`;
}

/**
 * The `Intl` members the React Native entry replaces with FormatJS's, in the
 * order it installs them. A member counts as replaced when it is no longer the
 * engine's native function or carries a function `__addLocaleData`, the static
 * the package registers FormatJS data through: intl-numberformat 10 installs
 * `Intl.NumberFormat` as a `Proxy`, which prints as native.
 */
const POLYFILLED = [
  'getCanonicalLocales',
  'Locale',
  'PluralRules',
  'NumberFormat',
  'DateTimeFormat',
  'RelativeTimeFormat',
  'ListFormat',
];

async function run(command: string, args: readonly string[], cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync(command, args, { cwd, maxBuffer: 64 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; message: string };
    throw new Error(
      `${command} ${args.join(' ')} failed in ${cwd}: ${failed.message}\n${failed.stdout ?? ''}\n${failed.stderr ?? ''}`,
    );
  }
}

/** The entry points the README's "Entry points" table documents, as export keys. */
function documentedEntryPoints(readme: string): string[] {
  const section = readme.split(/^## Entry points$/m)[1]?.split(/^## /m)[0];
  if (section === undefined) throw new Error('README.md has no "## Entry points" section');
  return [...section.matchAll(/^\| `(\.[^`]*)` \|/gm)].map((match) => match[1] ?? '');
}

function specifierOf(exportKey: string): string {
  return exportKey === '.' ? manifest.name : `${manifest.name}${exportKey.slice(1)}`;
}

/** Relative paths of the `.js` and `.d.ts` files under `dir`. */
async function compiledFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(?:js|d\.ts)$/.test(entry.name))
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .sort();
}

/**
 * A module importing every documented entry point, printing what each exposed
 * and which `Intl` constructors ended up polyfilled.
 */
function probeModule(entryPoints: readonly string[], withResolve: boolean): string {
  const imports = entryPoints.map((key, i) => `import * as e${i} from '${specifierOf(key)}';`);
  const rows = entryPoints.map(
    (key, i) =>
      `  ${JSON.stringify(key)}: { keys: Object.keys(e${i}).sort()` +
      (withResolve ? `, resolved: import.meta.resolve('${specifierOf(key)}')` : '') +
      ' },',
  );
  return [
    ...imports,
    'const entries = {',
    ...rows,
    '};',
    `const replaced = (value) => typeof value === 'function' && (!/\\[native code\\]/.test(Function.prototype.toString.call(value)) || typeof value.__addLocaleData === 'function');`,
    `const polyfilled = ${JSON.stringify(POLYFILLED)}.filter((name) => replaced(Intl[name]));`,
    'console.log(JSON.stringify({ entries, polyfilled }));',
    '',
  ].join('\n');
}

interface ProbeOutput {
  entries: Record<string, { keys: string[]; resolved?: string }>;
  polyfilled: string[];
}

let work: string;
let consumer: string;
let entryPoints: string[];
let packed: { filename: string; files: { path: string }[] };

beforeAll(async () => {
  work = await mkdtemp(path.join(tmpdir(), 'i18n-consumer-smoke-'));
  entryPoints = documentedEntryPoints(await readFile(path.join(PACKAGE_ROOT, 'README.md'), 'utf8'));

  packed = JSON.parse(
    await run('pnpm', ['pack', '--config.ignore-scripts=true', '--pack-destination', work, '--json'], PACKAGE_ROOT),
  ) as typeof packed;

  // Both builds `pnpm build` runs: the package, then `./picker` under the DOM library its own config adds.
  for (const project of ['tsconfig.build.json', 'src/picker/tsconfig.build.json']) {
    await run(process.execPath, [TSC, '--project', project, '--outDir', path.join(work, 'fresh-build')], PACKAGE_ROOT);
  }

  consumer = path.join(work, 'consumer');
  const dependencies: Record<string, string> = { [manifest.name]: `file:${packed.filename}` };
  for (const peer of Object.keys(manifest.peerDependencies)) dependencies[peer] = await linkTo(peer);
  const overrides = await Promise.all(
    Object.keys(manifest.dependencies).map(
      async (name) => `  ${JSON.stringify(name)}: ${JSON.stringify(await linkTo(name))}`,
    ),
  );
  await mkdir(consumer);
  await writeFile(
    path.join(consumer, 'package.json'),
    `${JSON.stringify({ name: 'i18n-consumer-smoke', private: true, type: 'module', dependencies }, null, 2)}\n`,
  );
  // The consumer is its own workspace root, so no workspace above it is read.
  await writeFile(path.join(consumer, 'pnpm-workspace.yaml'), ['overrides:', ...overrides, ''].join('\n'));
  await run('pnpm', ['install', '--offline'], consumer);
}, SLOW);

afterAll(async () => {
  if (work !== undefined) await rm(work, { recursive: true, force: true });
});

describe('the packed tarball', () => {
  it('holds the dist/ the current sources compile to', async () => {
    const fresh = await compiledFiles(path.join(work, 'fresh-build'));
    const shipped = packed.files
      .map((file) => file.path)
      .filter((file) => file.startsWith('dist/') && /\.(?:js|d\.ts)$/.test(file))
      .map((file) => file.slice('dist/'.length))
      .sort();
    expect(fresh.length).toBeGreaterThan(0);
    expect(shipped, 'dist/ is stale: run `pnpm build`').toEqual(fresh);
    for (const file of fresh) {
      const [built, inDist] = await Promise.all([
        readFile(path.join(work, 'fresh-build', file), 'utf8'),
        readFile(path.join(PACKAGE_ROOT, 'dist', file), 'utf8'),
      ]);
      expect(inDist, `dist/${file} is stale: run \`pnpm build\``).toBe(built);
    }
  });

  it('holds every types and default target the exports map names', () => {
    const packedPaths = new Set(packed.files.map((file) => file.path));
    const targets = exportedEntryPoints.flatMap((key) => {
      const conditions = manifest.exports[key] as Record<string, string>;
      return ['types', 'default'].map((condition) => ({ key, condition, target: conditions[condition] }));
    });
    for (const { key, condition, target } of targets) {
      expect(target?.startsWith('./'), `exports["${key}"].${condition} is missing or not ./-relative`).toBe(true);
      const shipped = packedPaths.has(target?.slice(2) ?? '');
      expect(shipped, `exports["${key}"].${condition} = ${target} is not in the tarball`).toBe(true);
    }
  });

  it('holds every file a data export serves', async () => {
    const packedPaths = new Set(packed.files.map((file) => file.path));
    expect(dataExports.length).toBeGreaterThan(0);
    for (const [key, target] of dataExports) {
      const dir = target.replace(/^\.\//, '').replace(/\*$/, '');
      const files = (await readdir(path.join(PACKAGE_ROOT, dir), { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
        .map((entry) => path.relative(PACKAGE_ROOT, path.join(entry.parentPath, entry.name)));
      expect(files.length, key).toBeGreaterThan(0);
      for (const file of files) expect(packedPaths.has(file), `${key}: ${file} is not in the tarball`).toBe(true);
    }
  });

  it('documents exactly the entry points it exports, and names each data export', async () => {
    expect(entryPoints.length).toBeGreaterThan(0);
    expect([...entryPoints].sort()).toEqual([...exportedEntryPoints].sort());
    const readme = await readFile(path.join(PACKAGE_ROOT, 'README.md'), 'utf8');
    for (const [key] of dataExports) expect(readme, key).toContain(`\`${key}\``);
  });
});

describe('a consumer of the installed tarball', () => {
  async function expectEveryEntryPoint(output: ProbeOutput): Promise<void> {
    const shared = Object.keys((await import('../src/index.js'))).sort();
    expect(Object.keys(output.entries).sort()).toEqual([...entryPoints].sort());
    expect(output.entries['.']?.keys).toEqual(shared);
    expect(output.polyfilled).toEqual(POLYFILLED);
  }

  it(
    'imports every documented path under Node ESM, both polyfill paths resolving to one module',
    async () => {
      await writeFile(path.join(consumer, 'node-esm.mjs'), probeModule(entryPoints, true));
      const output = JSON.parse(await run(process.execPath, ['node-esm.mjs'], consumer)) as ProbeOutput;
      await expectEveryEntryPoint(output);
      const installed = await realpath(path.join(consumer, 'node_modules', manifest.name));
      for (const { resolved } of Object.values(output.entries)) {
        expect(fileURLToPath(resolved ?? '')).toContain(`${installed}${path.sep}dist${path.sep}`);
      }
      const rn = output.entries['./react-native']?.resolved;
      expect(rn).toBeDefined();
      expect(output.entries['./polyfill/react-native']?.resolved).toBe(rn);
    },
    SLOW,
  );

  it(
    'imports every documented path through a bundler',
    async () => {
      await writeFile(path.join(consumer, 'bundle-entry.mjs'), probeModule(entryPoints, false));
      const result = await build({
        absWorkingDir: consumer,
        entryPoints: ['bundle-entry.mjs'],
        bundle: true,
        platform: 'browser',
        // `./build` may import Node (its format data reads FormatJS's files); the bundle runs in Node.
        external: ['node:*'],
        format: 'esm',
        outfile: path.join(consumer, 'out', 'bundle.mjs'),
        metafile: true,
        logLevel: 'silent',
      });
      const inputs = Object.keys(result.metafile.inputs);
      expect(inputs.some((input) => input.endsWith('@galanov-and-co/i18n/dist/shared/index.js'))).toBe(true);
      expect(inputs.some((input) => input.endsWith('@galanov-and-co/i18n/dist/react-native/index.js'))).toBe(true);
      const output = JSON.parse(await run(process.execPath, ['out/bundle.mjs'], consumer)) as ProbeOutput;
      await expectEveryEntryPoint(output);
    },
    SLOW,
  );

  it(
    'resolves a carried file through its data export to the installed vendor/ copy',
    async () => {
      const id = `${manifest.name}/formatjs-data/intl-numberformat/pap.js`;
      await writeFile(path.join(consumer, 'carried.mjs'), `console.log(import.meta.resolve('${id}'));\n`);
      const resolved = fileURLToPath((await run(process.execPath, ['carried.mjs'], consumer)).trim());
      const installed = await realpath(path.join(consumer, 'node_modules', manifest.name));
      expect(resolved).toBe(path.join(installed, 'vendor', 'formatjs-data', 'intl-numberformat', 'pap.js'));
    },
    SLOW,
  );

  // A site build (Astro's prerender, through Vite) can bundle `./build` into a chunk of its own output, FormatJS left
  // external: the carried files must still be found from there.
  it(
    'loads a carried language through ./build bundled into a chunk outside the package',
    async () => {
      await writeFile(
        path.join(consumer, 'carried-load.mjs'),
        [
          `import { loadFormatData } from '${manifest.name}/build';`,
          `import { formatNumber, toLocaleTag } from '${manifest.name}';`,
          "await loadFormatData('pap');",
          "console.log(formatNumber(1234567.891, toLocaleTag('pap')));",
          '',
        ].join('\n'),
      );
      await build({
        absWorkingDir: consumer,
        entryPoints: ['carried-load.mjs'],
        bundle: true,
        platform: 'node',
        format: 'esm',
        external: ['@formatjs/*', ...Object.keys(manifest.dependencies)],
        outfile: path.join(consumer, 'dist', 'chunks', 'carried-load.mjs'),
        logLevel: 'silent',
      });
      const unbundled = await run(process.execPath, ['carried-load.mjs'], consumer);
      expect(await run(process.execPath, [path.join('dist', 'chunks', 'carried-load.mjs')], consumer)).toBe(unbundled);
    },
    SLOW,
  );

  // The README's every-entry probe proves `./routing` resolves; this proves it routes, from the installed `dist/`.
  it(
    'negotiates a root redirect through the installed ./routing',
    async () => {
      await writeFile(
        path.join(consumer, 'routing.mjs'),
        [
          `import { LOCALE_COOKIE_NAME, createLocaleRouter } from '${manifest.name}/routing';`,
          "const router = createLocaleRouter({ locales: ['en', 'de', 'fr'], componentRoot: '/' });",
          "const assets = { ASSETS: { fetch: async () => new Response('asset') } };",
          'const redirect = await router.fetch(',
          "  new Request('https://example.test/', {",
          "    headers: { Cookie: `${LOCALE_COOKIE_NAME}=de`, 'Accept-Language': 'fr' },",
          '  }),',
          '  assets,',
          ');',
          "const asset = await router.fetch(new Request('https://example.test/de/'), assets);",
          'console.log(JSON.stringify({',
          `  resolved: import.meta.resolve('${manifest.name}/routing'),`,
          '  status: redirect.status,',
          "  location: redirect.headers.get('Location'),",
          '  asset: await asset.text(),',
          '}));',
          '',
        ].join('\n'),
      );
      const output = JSON.parse(await run(process.execPath, ['routing.mjs'], consumer)) as Record<string, unknown>;
      const installed = await realpath(path.join(consumer, 'node_modules', manifest.name));
      expect(fileURLToPath(String(output['resolved']))).toBe(path.join(installed, 'dist', 'routing', 'index.js'));
      expect(output).toMatchObject({ status: 302, location: 'https://example.test/de/', asset: 'asset' });
    },
    SLOW,
  );

  it.each(['nodenext', 'bundler'])(
    'finds the types of every documented path under moduleResolution %s',
    async (resolution) => {
      const lines = entryPoints.flatMap((key, i) => [
        `import * as e${i} from '${specifierOf(key)}';`,
        `export type T${i} = typeof e${i};`,
      ]);
      await writeFile(path.join(consumer, 'types.ts'), `${lines.join('\n')}\n`);
      const tsconfig = `tsconfig.${resolution}.json`;
      await writeFile(
        path.join(consumer, tsconfig),
        JSON.stringify({
          compilerOptions: {
            strict: true,
            noEmit: true,
            skipLibCheck: false,
            types: [],
            // `./workers` names the fetch standard's global `Request` and `Response`, which a Worker's types
            // supply in a product; the DOM library declares the same globals here.
            lib: ['es2022', 'dom'],
            module: resolution === 'bundler' ? 'esnext' : 'nodenext',
            moduleResolution: resolution,
          },
          files: ['types.ts'],
        }),
      );
      // Under `strict`, an import that resolves to JavaScript without types is
      // TS7016, so a clean exit proves every path found some declarations, and
      // the listing proves they came from the installed tarball. It does not
      // prove they came from the `types` target: TypeScript also finds the
      // `.d.ts` beside `default`. The tarball test above checks the targets.
      await run(process.execPath, [TSC, '--project', tsconfig], consumer);
      const listed = await run(process.execPath, [TSC, '--project', tsconfig, '--listFilesOnly'], consumer);
      expect(listed).toMatch(/@galanov-and-co\/i18n\/dist\/index\.d\.ts$/m);
      expect(listed).toMatch(/@galanov-and-co\/i18n\/dist\/react-native\/index\.d\.ts$/m);
    },
    SLOW,
  );
});

/**
 * The generated types at call sites (phase-6-runtime.md step 3): the fixture `en.json` of the frozen API, its
 * declaration file written by the installed `./build`, and calls that must fail to typecheck, each under an
 * `@ts-expect-error`. An unused directive is itself an error, so each line proves its call is refused.
 */
describe('the generated message types', () => {
  const EN = {
    'home.title': { message: 'Welcome', context: 'Home page heading' },
    'home.greeting': { message: 'Hello, {name}!', context: 'Greets the signed-in user' },
    'cart.items': { message: '{count, plural, one {# item} other {# items}}', context: 'Cart badge' },
    'order.placed': { message: 'Placed on {when, date, medium}', context: 'Order history row' },
    'home.markupExample': { message: 'This is <strong>important</strong>', context: 'Markup example' },
  };

  const CALLS = [
    "import { createElement } from 'react';",
    "import { createT, formattersFor, toLocaleTag } from '@galanov-and-co/i18n';",
    "import { withJsx } from '@galanov-and-co/i18n/react';",
    '',
    "const locale = toLocaleTag('en');",
    'const t = withJsx(createT({}, { locale, formatters: formattersFor(locale) }));',
    '',
    "t('home.title');",
    "t('home.greeting', { name: 'Ada' });",
    "t('cart.items', { count: 2 });",
    "t('order.placed', { when: new Date() });",
    "t.html('home.markupExample', {}, { strong: (inner) => `<b>${inner}</b>` });",
    "t.jsx('home.markupExample', {}, { strong: (children) => createElement('b', null, children) });",
    "const passedThrough = { name: 'Ada', extra: 1 };",
    "t('home.greeting', passedThrough);",
    '',
    '// @ts-expect-error an unknown key',
    "t('home.nope');",
    '// @ts-expect-error a missing parameter',
    "t('home.greeting');",
    '// @ts-expect-error a missing parameter, params given',
    "t('home.greeting', {});",
    '// @ts-expect-error an extra parameter on a message with arguments',
    "t('home.greeting', { name: 'Ada', extra: 1 });",
    '// @ts-expect-error an extra parameter on a message without arguments',
    "t('home.title', { extra: 1 });",
    '// @ts-expect-error a parameter of the wrong type',
    "t('cart.items', { count: '2' });",
    '// @ts-expect-error a missing tag mapping',
    "t.html('home.markupExample', {}, {});",
    '// @ts-expect-error no tag mappings at all',
    "t.html('home.markupExample');",
    '// @ts-expect-error an extra tag mapping',
    "t.html('home.markupExample', {}, { strong: (inner) => inner, em: (inner) => inner });",
    '// @ts-expect-error tag mappings on an untagged message',
    "t.html('home.greeting', { name: 'Ada' }, { b: (inner: string) => inner });",
    '// @ts-expect-error a missing tag mapping in t.jsx',
    "t.jsx('home.markupExample', {}, {});",
    '',
  ].join('\n');

  async function typecheck(files: readonly string[]): Promise<void> {
    await writeFile(
      path.join(consumer, 'tsconfig.messages.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          types: [],
          lib: ['es2022', 'dom'],
          module: 'nodenext',
          moduleResolution: 'nodenext',
        },
        files,
      }),
    );
    await run(process.execPath, [TSC, '--project', 'tsconfig.messages.json'], consumer);
  }

  beforeAll(async () => {
    await writeFile(path.join(consumer, 'en.json'), JSON.stringify(EN));
    await writeFile(
      path.join(consumer, 'generate.mjs'),
      "import { readFileSync, writeFileSync } from 'node:fs';\n" +
        "import { generateTypes } from '@galanov-and-co/i18n/build';\n" +
        "writeFileSync('i18n.d.ts', generateTypes(JSON.parse(readFileSync('en.json', 'utf8'))));\n",
    );
    await run(process.execPath, ['generate.mjs'], consumer);
    await writeFile(path.join(consumer, 'calls.ts'), CALLS);
  }, SLOW);

  it('writes the frozen declaration file through the installed ./build', async () => {
    const generated = await readFile(path.join(consumer, 'i18n.d.ts'), 'utf8');
    expect(generated).toContain("      'home.markupExample': { params: Record<string, never>; tags: 'strong' };\n");
  });

  it(
    'refuses every wrong call and accepts every right one',
    async () => {
      await typecheck(['i18n.d.ts', 'calls.ts']);
    },
    SLOW,
  );

  it(
    'control: without the generated types every key is accepted, so each directive is unused and fails',
    async () => {
      const failure = await typecheck(['calls.ts']).then(
        () => '',
        (error: unknown) => (error as Error).message,
      );
      // The six key and parameter directives go unused, and so does a tagged message called without mappings.
      // The other four tag directives still fail, for another reason: with no generated types no message has
      // tags, so any mapping argument is one argument too many.
      const unused = [...failure.matchAll(/calls\.ts\((\d+),1\): error TS2578: Unused '@ts-expect-error' directive/g)];
      const directive = (text: string): number => CALLS.split('\n').indexOf(`// @ts-expect-error ${text}`) + 1;
      expect(unused.map((match) => Number(match[1]))).toEqual(
        [
          'an unknown key',
          'a missing parameter',
          'a missing parameter, params given',
          'an extra parameter on a message with arguments',
          'an extra parameter on a message without arguments',
          'a parameter of the wrong type',
          'no tag mappings at all',
        ].map(directive),
      );
    },
    SLOW,
  );
});
