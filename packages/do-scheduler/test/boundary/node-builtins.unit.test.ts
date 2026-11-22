// A runtime library depends on no Node built-in (`portfolio/rules/packages/shared-packages.md` §1).
/**
 * The package's bundle, its dependencies included, loads no Node built-in. The workerd suite cannot see one:
 * `nodejs_compat` is on in its pool, so a Worker that loads `fs` as it starts passes there. This bundles the package's
 * entry the way Wrangler does (`platform: 'neutral'`, `module` then `main`, the `workerd` conditions, no `browser`
 * map) and records every built-in it reaches, with the importing file. A `require` inside a function counts, since
 * Wrangler hoists it into an import at the top of the Worker.
 *
 * The self-check runs the same machinery over fixtures that must be caught, so the package's assertion cannot pass
 * vacuously.
 */
import { build, type Plugin } from 'esbuild';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES = path.join(PACKAGE_ROOT, 'test/boundary/fixtures');
const BUILTINS = new Set(builtinModules);

interface Load {
  readonly specifier: string;
  readonly importer: string;
}

interface Scan {
  readonly loads: readonly Load[];
  /** Every file the bundle read: the package's relative to its root, a dependency's from its package name. */
  readonly inputs: readonly string[];
}

function isBuiltin(specifier: string): boolean {
  const name = specifier.startsWith('node:') ? specifier.slice('node:'.length) : specifier;
  return BUILTINS.has(name) || BUILTINS.has(name.split('/')[0] ?? name);
}

function shortPath(file: string): string {
  const inModules = file.lastIndexOf('node_modules/');
  return inModules === -1
    ? path.relative(PACKAGE_ROOT, file)
    : file.slice(inModules + 'node_modules/'.length);
}

async function scan(entry: string): Promise<Scan> {
  const loads: Load[] = [];
  const builtins: Plugin = {
    name: 'node-builtins',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /.*/ }, (args) => {
        if (!isBuiltin(args.path)) return undefined;
        loads.push({ specifier: args.path, importer: shortPath(args.importer) });
        return { path: args.path, external: true };
      });
    },
  };
  const { metafile } = await build({
    entryPoints: [entry],
    absWorkingDir: PACKAGE_ROOT,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    conditions: ['workerd', 'worker', 'browser'],
    write: false,
    metafile: true,
    logLevel: 'silent',
    plugins: [builtins],
  });
  const inputs = Object.keys(metafile.inputs).map((input) =>
    shortPath(path.resolve(PACKAGE_ROOT, input)),
  );
  return {
    loads: loads.sort((a, b) =>
      a.specifier < b.specifier ? -1 : a.specifier > b.specifier ? 1 : 0,
    ),
    inputs,
  };
}

describe('self-check: the scan catches what it must', () => {
  it('reports each built-in a fixture reaches, a lazy require in a CommonJS module included', async () => {
    const { loads } = await scan(path.join(FIXTURES, 'leaky.js'));
    expect(loads).toEqual([
      { specifier: 'fs', importer: 'test/boundary/fixtures/lazy.cjs' },
      { specifier: 'node:fs/promises', importer: 'test/boundary/fixtures/leaky.js' },
      { specifier: 'path', importer: 'test/boundary/fixtures/leaky.js' },
    ]);
  });

  it('reports nothing for a fixture that reaches no built-in, and reads its imports', async () => {
    const { loads, inputs } = await scan(path.join(FIXTURES, 'clean.js'));
    expect(loads).toEqual([]);
    expect(inputs).toContain('test/boundary/fixtures/clean-helper.js');
  });
});

describe('the package entry', () => {
  it('reaches no Node built-in through its own code or cron-parser and luxon', async () => {
    const { loads, inputs } = await scan(path.join(PACKAGE_ROOT, 'src/index.ts'));
    expect(inputs).toContain('src/cron.ts');
    expect(inputs).toContain('cron-parser/dist/CronExpressionParser.js');
    expect(inputs.some((input) => input.startsWith('luxon/'))).toBe(true);
    expect(loads).toEqual([]);
  });
});
