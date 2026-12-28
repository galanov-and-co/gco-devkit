import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  applyDependencyChange,
  dependencyPnpmArgs,
  getDependencyChanges,
  installDependencyChange,
  type PackageJson,
  parseDependencySpec,
  PEERS_CHECK_FAILED,
  resolveDependencyOperations,
} from './dependency-install.ts';
import { MODE_BUILD_ARTIFACTS, removeStaleModeArtifacts } from './mode-artifacts.ts';
import { buildOgEndpointFileContent, OG_ENDPOINT_FILENAME } from './og-endpoint.ts';
import { compatibilityDateFor, renderModeTemplate } from './wrangler-template.ts';

describe('renderModeTemplate', () => {
  it.each(['static', 'ssr'])('substitutes every mode-template token for %s', (mode) => {
    const template = [
      `# ${mode}`,
      'name = "{{WORKER_NAME}}"',
      'compatibility_date = "{{COMPATIBILITY_DATE}}"',
    ].join('\n');

    const rendered = renderModeTemplate(template, {
      workerName: 'acceptance-main',
      compatibilityDate: '2026-08-04',
    });

    expect(rendered).toContain('name = "acceptance-main"');
    expect(rendered).toContain('compatibility_date = "2026-08-04"');
    expect(rendered).not.toContain('{{');
  });
});

describe('dependencyPnpmArgs', () => {
  it('installs catalog specs without a frozen lockfile, which CI would impose', () => {
    // The static set as the switch writes it (getDependencyChanges('static')).
    const install = ['satori@catalog:', 'satori-html@catalog:', '@resvg/resvg-js@catalog:'];
    expect(dependencyPnpmArgs(install)).toEqual(['install', '--no-frozen-lockfile']);
  });

  it('installs a removal-only change without a frozen lockfile too', () => {
    expect(dependencyPnpmArgs([])).toEqual(['install', '--no-frozen-lockfile']);
  });

  it('adds a spec with no version by name', () => {
    expect(dependencyPnpmArgs(['some-package', 'other-package@^1.0.0'])).toEqual([
      'add',
      '--save-dev',
      'some-package',
    ]);
  });
});

/**
 * Every package a switch installs comes from the workspace catalog. A bare spec becomes a `pnpm add` of whatever the
 * registry serves that day, outside the catalog the scaffold's security floors and Renovate manage: the SSR switch
 * installed `workers-og` that way, and its bundled `satori` failed `scan:osv` (gco-devkit#1858).
 */
describe('getDependencyChanges', () => {
  it.each(['static', 'ssr'] as const)('installs only catalog specs in %s mode', (mode) => {
    const { install } = getDependencyChanges(mode);
    expect(install.length).toBeGreaterThan(0);
    expect(install.filter((spec) => parseDependencySpec(spec).version !== 'catalog:')).toEqual([]);
  });

  it('keeps the OG renderer in SSR mode and takes the old runtime renderer out', () => {
    // SSR prerenders the OG image with the same build-time pipeline as static mode, so satori and resvg are
    // installed in SSR mode too: a project switched before that has none, and its build would fail without them.
    expect(getDependencyChanges('ssr')).toEqual({
      install: [
        '@astrojs/cloudflare@catalog:',
        'cf@catalog:',
        '@cloudflare/workers-types@catalog:',
        'satori@catalog:',
        'satori-html@catalog:',
        '@resvg/resvg-js@catalog:',
      ],
      remove: ['workers-og', '@cloudflare/vite-plugin'],
    });
  });
});

/** The website root: this file is in `scripts/`. */
const WEBSITE_ROOT = path.resolve(import.meta.dirname, '..');

/**
 * SSR mode's config fragment. `tsconfig.json` excludes it from `include`, so a mode checks it only when
 * `src/config/frontend-mode.ts` re-exports it, in SSR mode; `eslint.config.js` ignores it in static mode.
 */
const SSR_FRAGMENT = 'src/config/modes/ssr-workers.ts';

/**
 * The mode templates the switch renders. `tsconfig.json` excludes them and `eslint.config.js` ignores them, in both
 * modes: `cloudflare.config.ts` imports `cf`, which static mode removes.
 */
const MODE_TEMPLATES = 'src/config/templates/';

/** A static import or re-export's specifier, a side-effect import's, or a dynamic `import('…')`'s. */
const IMPORT_SPECIFIER =
  /^\s*(?:import|export)\b[^;]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm;

/** The package a bare specifier names (`@scope/name/sub?url` → `@scope/name`), or undefined for any other kind. */
function packageOf(specifier: string): string | undefined {
  // Relative and absolute paths, `node:` and the other schemes (`astro:`, `cloudflare:`), the `@/` and `#` aliases.
  if (/^(?:\.|\/|@\/|#|[a-z][\w-]*:)/.test(specifier)) return undefined;
  const segments = specifier.split('?')[0]!.split('/');
  return specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0];
}

/**
 * The website's TypeScript, Astro and Svelte files, outside dependencies, build output and dot directories.
 *
 * `*.eta` files are not read. In the template they are not source yet (`astro.config.ts.eta` is TypeScript only once
 * the scaffolder renders it), so devkit's run of this test skips them. A generated website holds no `.eta`: there the
 * rendered files are plain sources, and the website's own `test:unit` reads them.
 */
async function sourceFiles(dir = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await fs.readdir(path.join(WEBSITE_ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', 'dist'].includes(entry.name) && !entry.name.startsWith('.')) {
        files.push(...(await sourceFiles(rel)));
      }
    } else if (entry.isFile() && /\.(?:tsx?|astro|svelte)$/.test(entry.name)) {
      files.push(rel);
    }
  }
  return files;
}

/** Every package the sources a mode type-checks import, with the files importing each. */
async function importedPackages(mode: 'static' | 'ssr'): Promise<Map<string, string[]>> {
  const imported = new Map<string, string[]>();
  for (const file of await sourceFiles()) {
    // An SSR website's `cloudflare.config.ts` is SSR mode's alone: the switch to static deletes it.
    if (mode === 'static' && (file === SSR_FRAGMENT || file === 'cloudflare.config.ts')) continue;
    if (file.startsWith(MODE_TEMPLATES)) continue;
    const text = await fs.readFile(path.join(WEBSITE_ROOT, file), 'utf8');
    for (const match of text.matchAll(IMPORT_SPECIFIER)) {
      const name = packageOf(match[1] ?? match[2] ?? match[3] ?? '');
      if (name) imported.set(name, [...(imported.get(name) ?? []), file]);
    }
  }
  return imported;
}

/**
 * Each mode type-checks and lints every source file, not only the active mode's, but for SSR_FRAGMENT in static mode:
 * a package one mode removes, imported by any of them, fails that mode's `lint:tsc`, `lint:code`, `lint:astro` and
 * `lint:svelte`. SSR mode once removed the OG renderer `src/og/endpoints/static.ts` imports, and static mode checked
 * the fragment, which imports the adapter static mode removes (gco-devkit#832).
 */
describe('the packages each mode removes', () => {
  it('reads the imports of the sources it checks', async () => {
    // Without this, an import reader that finds nothing passes the next test vacuously.
    const imported = await importedPackages('ssr');
    expect(imported.get('astro')).toBeDefined();
    expect(
      imported.get('satori'),
      'the dynamic import in src/og/endpoints/static.ts',
    ).toBeDefined();
    expect(
      imported.get('@astrojs/cloudflare'),
      'the SSR config fragment, which SSR mode checks',
    ).toEqual([SSR_FRAGMENT]);
  });

  it.each(['static', 'ssr'] as const)(
    'are imported by no source file %s mode checks',
    async (mode) => {
      const imported = await importedPackages(mode);
      const removed = getDependencyChanges(mode).remove.filter((name) => imported.has(name));
      expect(Object.fromEntries(removed.map((name) => [name, imported.get(name)]))).toEqual({});
    },
  );
});

/**
 * The package.json of a website switched to SSR before SSR prerendered the OG image: that switch removed the
 * build-time renderer and added `workers-og` by name, so pnpm wrote its resolved range.
 */
const OLD_SSR_PACKAGE: PackageJson = {
  devDependencies: {
    '@astrojs/cloudflare': 'catalog:',
    '@cloudflare/vite-plugin': 'catalog:',
    '@cloudflare/workers-types': 'catalog:',
    astro: 'catalog:',
    'workers-og': '^0.0.27',
    wrangler: 'catalog:',
  },
};

/** A fresh website: static mode, the build-time renderer declared from the catalog. */
const FRESH_PACKAGE: PackageJson = {
  devDependencies: {
    '@resvg/resvg-js': 'catalog:',
    astro: 'catalog:',
    satori: 'catalog:',
    'satori-html': 'catalog:',
    wrangler: 'catalog:',
  },
};

const RENDERER_SPECS = ['satori@catalog:', 'satori-html@catalog:', '@resvg/resvg-js@catalog:'];

describe('resolveDependencyOperations', () => {
  it('installs cf, restores the build-time renderer and removes workers-og and the Vite plugin when an old SSR project switches to SSR again', () => {
    expect(resolveDependencyOperations('ssr', OLD_SSR_PACKAGE)).toEqual({
      install: ['cf@catalog:', ...RENDERER_SPECS],
      remove: ['workers-og', '@cloudflare/vite-plugin'],
    });
  });

  it('restores the build-time renderer in an SSR project that has neither it nor workers-og', () => {
    const devDependencies = Object.fromEntries(
      Object.entries(OLD_SSR_PACKAGE.devDependencies ?? {}).filter(
        ([name]) => name !== 'workers-og' && name !== '@cloudflare/vite-plugin',
      ),
    );
    expect(resolveDependencyOperations('ssr', { devDependencies })).toEqual({
      install: ['cf@catalog:', ...RENDERER_SPECS],
      remove: [],
    });
  });

  it('installs only the adapter, cf and the Workers types when a fresh project switches to SSR', () => {
    expect(resolveDependencyOperations('ssr', FRESH_PACKAGE)).toEqual({
      install: [
        '@astrojs/cloudflare@catalog:',
        'cf@catalog:',
        '@cloudflare/workers-types@catalog:',
      ],
      remove: [],
    });
  });

  it('restores the renderer and removes the SSR packages when an old SSR project switches to static', () => {
    expect(resolveDependencyOperations('static', OLD_SSR_PACKAGE)).toEqual({
      install: RENDERER_SPECS,
      remove: [
        'workers-og',
        '@cloudflare/vite-plugin',
        '@astrojs/cloudflare',
        '@cloudflare/workers-types',
      ],
    });
  });
});

describe('applyDependencyChange', () => {
  it('removes a package from every dependency section it is declared in', () => {
    const pkg: PackageJson = {
      dependencies: { 'workers-og': '^0.0.27', astro: 'catalog:' },
      devDependencies: { 'workers-og': '^0.0.27', wrangler: 'catalog:' },
      optionalDependencies: { 'workers-og': '^0.0.27' },
      peerDependencies: { 'workers-og': '^0.0.27' },
    };
    expect(applyDependencyChange(pkg, [], ['workers-og'])).toEqual({
      dependencies: { astro: 'catalog:' },
      devDependencies: { wrangler: 'catalog:' },
      optionalDependencies: {},
      peerDependencies: {},
    });
  });

  it('writes an install into devDependencies, sorted, and leaves absent sections absent', () => {
    expect(
      applyDependencyChange(OLD_SSR_PACKAGE, RENDERER_SPECS, [
        'workers-og',
        '@cloudflare/vite-plugin',
      ]),
    ).toEqual({
      devDependencies: {
        '@astrojs/cloudflare': 'catalog:',
        '@cloudflare/workers-types': 'catalog:',
        '@resvg/resvg-js': 'catalog:',
        astro: 'catalog:',
        satori: 'catalog:',
        'satori-html': 'catalog:',
        wrangler: 'catalog:',
      },
    });
  });
});

describe('the OG route wrapper', () => {
  it('is the build-time PNG route in both modes, prerendered in SSR mode', () => {
    expect(OG_ENDPOINT_FILENAME).toBe('[...route].png.ts');
    const reexport = "export { GET, getStaticPaths } from '@/og/endpoints/static.ts';\n";
    expect(buildOgEndpointFileContent('static')).toBe(
      [
        '// THIS FILE IS GENERATED by `pnpm mode:static` — DO NOT EDIT DIRECTLY.',
        '// Source of truth: src/og/endpoints/static.ts',
        reexport,
      ].join('\n'),
    );
    expect(buildOgEndpointFileContent('ssr')).toBe(
      [
        '// THIS FILE IS GENERATED by `pnpm mode:ssr` — DO NOT EDIT DIRECTLY.',
        '// Source of truth: src/og/endpoints/static.ts',
        'export const prerender = true;',
        reexport,
      ].join('\n'),
    );
  });
});

/**
 * The install exits 0 on an unmet peer: the `pnpm add` behind `pnpm mode:ssr`
 * only warns. `pnpm peers check` exits 1 on it, so every switch runs it, after
 * the install when there is one, and fails when it fails (gco-devkit#1558).
 */
describe('installDependencyChange', () => {
  const SSR_INSTALL = ['@astrojs/cloudflare@catalog:', '@cloudflare/workers-types@catalog:'];
  const SSR_REMOVE = ['workers-og'];

  let undone = 0;
  const undo = (): Promise<void> => {
    undone += 1;
    return Promise.resolve();
  };
  beforeEach(() => {
    undone = 0;
  });

  /** A runner that records each command and rejects the ones `fails` names. */
  function recorder(fails: (args: string[]) => boolean = () => false) {
    const calls: string[][] = [];
    const run = (args: string[]): Promise<void> => {
      calls.push(args);
      return fails(args)
        ? Promise.reject(new Error(`Command failed with exit code 1: pnpm ${args.join(' ')}`))
        : Promise.resolve();
    };
    return { calls, run };
  }

  it('runs `pnpm peers check` after the install', async () => {
    const { calls, run } = recorder();
    await installDependencyChange(SSR_INSTALL, SSR_REMOVE, run, undo);
    expect(calls).toEqual([
      ['install', '--no-frozen-lockfile'],
      ['peers', 'check'],
    ]);
  });

  it('runs peers check when nothing changed', async () => {
    // A switch re-run after a failed check has no dependency change left to make.
    const { calls, run } = recorder();
    await installDependencyChange([], [], run, undo);
    expect(calls).toEqual([['peers', 'check']]);
  });

  it('fails the switch with the next step when the peer check fails', async () => {
    const { run } = recorder((args) => args[0] === 'peers');
    await expect(installDependencyChange(SSR_INSTALL, SSR_REMOVE, run, undo)).rejects.toThrow(
      new Error(PEERS_CHECK_FAILED),
    );
    // The install went through: the lockfile holds the change, so package.json keeps it.
    expect(undone).toBe(0);
  });

  it('undoes the package.json change and passes the failure through when the install fails', async () => {
    const { calls, run } = recorder((args) => args[0] === 'install');
    await expect(installDependencyChange(SSR_INSTALL, SSR_REMOVE, run, undo)).rejects.toThrow(
      'Command failed with exit code 1: pnpm install --no-frozen-lockfile',
    );
    expect(calls).toEqual([['install', '--no-frozen-lockfile']]);
    expect(undone).toBe(1);
  });
});

describe('compatibilityDateFor', () => {
  const today = new Date('2026-10-02T05:00:00Z');

  it('holds today back to the newest date the installed runtime supports', () => {
    expect(compatibilityDateFor(today, '2026-09-23')).toBe('2026-09-23');
  });

  it('writes today when the runtime supports it or reports no date', () => {
    expect(compatibilityDateFor(today, '2026-10-02')).toBe('2026-10-02');
    expect(compatibilityDateFor(today, '2026-12-01')).toBe('2026-10-02');
    expect(compatibilityDateFor(today, undefined)).toBe('2026-10-02');
  });
});

/**
 * A mode switch must not leave the previous mode's build outputs standing.
 *
 * The one that bites is `.wrangler/deploy/config.json`: the Cloudflare adapter
 * writes it during an SSR build, pointing at `dist/server/wrangler.json`. A
 * switch to static rebuilds `dist/` without that file, and `wrangler dev` then
 * refuses to start at all —
 *
 *   There is a deploy configuration at ".wrangler/deploy/config.json".
 *   But the redirected configuration path it points to,
 *   "dist/server/wrangler.json", does not exist.
 *
 * — while `astro build`, `astro preview` and `quality:local` all stay green,
 * because none of them starts a Worker. `.wrangler/` is gitignored, so the
 * stale file is not drift either.
 */
describe('removeStaleModeArtifacts', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'switch-frontend-mode-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('names exactly the artifacts a switch invalidates', () => {
    // Pinned as a whole value: this list is the contract the removal keeps, and
    // a silently emptied list would make every assertion below vacuous.
    expect([...MODE_BUILD_ARTIFACTS]).toEqual([
      '.cloudflare/output',
      '.wrangler/deploy/config.json',
    ]);
  });

  it("removes an SSR build's Build Output, the directory whole, and reports it", async () => {
    const workerConfig = path.join(
      root,
      '.cloudflare/output/v1/workers/default/worker.config.json',
    );
    await fs.mkdir(path.dirname(workerConfig), { recursive: true });
    await fs.writeFile(workerConfig, '{"name":"x"}', 'utf8');
    const types = path.join(root, '.cloudflare/types/index.d.ts');
    await fs.mkdir(path.dirname(types), { recursive: true });
    await fs.writeFile(types, 'export {};', 'utf8');

    expect(await removeStaleModeArtifacts(root)).toEqual(['.cloudflare/output']);
    await expect(fs.access(path.join(root, '.cloudflare/output'))).rejects.toThrow();
    // Only the Build Output: the generated types are not a build of the old mode.
    await expect(fs.access(types)).resolves.toBeUndefined();
  });

  it('removes the adapter deploy redirect and reports it', async () => {
    const redirect = path.join(root, '.wrangler/deploy/config.json');
    await fs.mkdir(path.dirname(redirect), { recursive: true });
    await fs.writeFile(redirect, '{"configPath":"../../dist/server/wrangler.json"}', 'utf8');

    expect(await removeStaleModeArtifacts(root)).toEqual(['.wrangler/deploy/config.json']);
    await expect(fs.access(redirect)).rejects.toThrow();
  });

  it('is a no-op, reporting nothing, when no artifact is present', async () => {
    // The switch runs on a tree that has never been built, and on one switched
    // twice in a row; neither may fail and neither may claim a removal.
    expect(await removeStaleModeArtifacts(root)).toEqual([]);
  });
});
