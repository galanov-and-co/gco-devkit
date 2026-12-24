// A runtime library depends on no Node built-in (`portfolio/rules/packages/shared-packages.md` §1).
/**
 * Both entries, bundled the way Wrangler does (`platform: 'neutral'`, `module` then `main`, the `workerd` conditions),
 * load no Node built-in and read no file outside the package. The self-check runs the same scan over a fixture that
 * must be caught, so the assertion cannot pass vacuously.
 */
import { build, type Plugin } from 'esbuild';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BUILTINS = new Set(builtinModules);

interface Scan {
  /** Each Node built-in the bundle reaches, as the import names it. */
  readonly builtins: readonly string[];
  /** Every file the bundle read, relative to the package. */
  readonly inputs: readonly string[];
}

function isBuiltin(specifier: string): boolean {
  const name = specifier.startsWith('node:') ? specifier.slice('node:'.length) : specifier;
  return BUILTINS.has(name) || BUILTINS.has(name.split('/')[0] ?? name);
}

async function scan(entry: string): Promise<Scan> {
  const found: string[] = [];
  const builtins: Plugin = {
    name: 'node-builtins',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /.*/ }, (args) => {
        if (!isBuiltin(args.path)) return undefined;
        found.push(args.path);
        return { path: args.path, external: true };
      });
    },
  };
  const { metafile } = await build({
    entryPoints: [path.join(PACKAGE_ROOT, entry)],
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
  return { builtins: found.sort(), inputs: Object.keys(metafile.inputs) };
}

describe('the bundle', () => {
  it('self-check: the scan reports an import, a `node:` import and a lazy require', async () => {
    const { builtins } = await scan('tests/boundary/fixtures/leaky.js');
    expect(builtins).toEqual(['fs', 'node:fs/promises', 'path']);
  });

  it.each(['src/index.ts', 'src/testing.ts'])(
    '%s loads no Node built-in and no dependency',
    async (entry) => {
      const { builtins, inputs } = await scan(entry);
      expect(builtins).toEqual([]);
      expect(inputs).toContain(entry);
      expect(inputs.filter((input) => !input.startsWith('src/'))).toEqual([]);
    },
  );
});
