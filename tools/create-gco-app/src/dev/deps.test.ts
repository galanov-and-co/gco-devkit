/**
 * Unit tests for the `dev use-local-deps` / `dev use-published-deps` helpers.
 *
 * gco-devkit#483: the overrides go into `pnpm-workspace.yaml`, NOT the root
 * `package.json`. pnpm reads `overrides` only from the workspace file, never
 * from a `pnpm` block in `package.json`. The write half therefore has exactly
 * one destination; the removal half reaches both, so a project that ran
 * the old tool is left clean rather than carrying an inert block forever.
 *
 * The workspace file is edited through `yaml`'s `parseDocument`, so the
 * consumer's comments and its `catalog:` block survive. That is asserted here
 * byte-for-byte, not eyeballed.
 */

import { readFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import {
  discoverDevkitPackages,
  findConsumerRoot,
  resolveConsumerRoot,
  useLocalDeps,
  usePublishedDeps,
} from './deps.js';
import { DEPENDENCY_OVERRIDES } from '../dependencies/sources.js';
import { TEMPLATES_DIR } from '../scaffold/templates-dir.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

/** A workspace file shaped like a scaffolded one: comments, `packages:`, a catalog. */
const COMMENTED_WORKSPACE = `# The pnpm workspace for this project.
packages:
  - 'website/*'

# Pinned once, consumed everywhere via \`catalog:\`.
catalog:
  # Keep in step with the devkit's own pin.
  typescript: ^5.9.0
`;

describe('dev dependency helpers', () => {
  it('discovers @galanov-and-co packages from expected devkit roots', async () => {
    const devkitRoot = await createFixtureDevkit();

    const packages = await discoverDevkitPackages(devkitRoot);

    expect(packages.map((pkg) => pkg.name)).toEqual([
      '@galanov-and-co/config-typescript',
      '@galanov-and-co/create-gco-app',
      '@galanov-and-co/workers-logging',
    ]);
  });

  it('fails when the devkit structure is invalid', async () => {
    const dir = await createTempDir();

    await expect(discoverDevkitPackages(dir)).rejects.toThrow(/missing .*pnpm-workspace/);
  });

  it('finds the generated project root from a nested component directory', async () => {
    const consumerRoot = await createConsumerProject();
    const nestedDir = path.join(consumerRoot, 'edge', 'workers', 'api');
    await mkdir(nestedDir, { recursive: true });
    await writeJson(path.join(nestedDir, 'package.json'), { name: '@worker/api' });

    await expect(findConsumerRoot(nestedDir)).resolves.toBe(consumerRoot);
  });

  it('reports the spec file as the source when it found one', async () => {
    const consumerRoot = await createConsumerProject();

    await expect(resolveConsumerRoot(consumerRoot)).resolves.toEqual({
      root: consumerRoot,
      source: 'spec',
    });
  });

  /**
   * With no `.gco.spec.json` anywhere, the search keeps climbing and answers
   * with the HIGHEST ancestor holding a `package.json` — which on a developer's
   * machine can be the home directory. That resolution predates this change;
   * what is new is that `useLocalDeps` now CREATES `pnpm-workspace.yaml`, so
   * the fallback could turn such a directory into a pnpm workspace root.
   */
  it('falls back to the highest ancestor package.json, and says so', async () => {
    const parent = await createTempDir();
    const ancestor = path.join(parent, 'ancestor');
    const nested = path.join(ancestor, 'nested');
    await mkdir(nested, { recursive: true });
    await writeJson(path.join(ancestor, 'package.json'), { name: 'ancestor' });
    await writeJson(path.join(nested, 'package.json'), { name: 'nested' });

    await expect(resolveConsumerRoot(nested)).resolves.toEqual({
      root: ancestor,
      source: 'package-json-fallback',
    });
  });
});

/**
 * The `overrides` block exactly as `templates/root/pnpm-workspace.yaml.eta`
 * renders it (gco-devkit#593): a quoted `name@range` key under its `# reason`
 * and `# RETIRE:` comment lines, after the `catalog:` entries every project
 * carries, read from the template itself: one of them names a first-party
 * package. `create.integration.test.ts` pins the rendered lines to this shape;
 * the esbuild fixtures below cover only a bare key with no comments, which is
 * not what a scaffold carries.
 */
const RENDERED_OVERRIDES =
  /^overrides:\n(?: {2}.*\n)+/m.exec(
    readFileSync(path.join(TEMPLATES_DIR, 'root/pnpm-workspace.yaml.eta'), 'utf8'),
  )![0] +
  DEPENDENCY_OVERRIDES.map(
    (entry) =>
      `  # ${entry.reason}\n  # RETIRE: ${entry.expiry}\n  '${entry.selector}': ${entry.floor}\n`,
  ).join('');

describe('useLocalDeps — writes to pnpm-workspace.yaml (gco-devkit#483)', () => {
  it('adds an overrides block and leaves package.json byte-identical', async () => {
    const consumerRoot = await createConsumerProject();
    const devkitRoot = await createFixtureDevkit();
    const packageJsonBefore = await readText(consumerRoot, 'package.json');

    const result = await useLocalDeps({ consumerRoot, devkitRoot });

    expect(result.linked).toHaveLength(3);
    expect(await readText(consumerRoot, 'package.json')).toBe(packageJsonBefore);
    expect(await readWorkspaceOverrides(consumerRoot)).toEqual({
      '@galanov-and-co/config-typescript': `link:${relativeTo(consumerRoot, devkitRoot, 'configs/typescript')}`,
      '@galanov-and-co/create-gco-app': `link:${relativeTo(consumerRoot, devkitRoot, 'tools/create-gco-app')}`,
      '@galanov-and-co/workers-logging': `link:${relativeTo(consumerRoot, devkitRoot, 'packages/workers-logging')}`,
    });
  });

  it('preserves every comment and unrelated key in the workspace file', async () => {
    const consumerRoot = await createConsumerProject();
    const devkitRoot = await createFixtureDevkit();

    await useLocalDeps({ consumerRoot, devkitRoot });

    // The whole file, asserted as one value: the original bytes unchanged, with
    // the overrides block appended. A `toContain` here would pass over a file
    // that had silently lost its catalog.
    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(
      `${COMMENTED_WORKSPACE}overrides:\n` +
        `  "@galanov-and-co/config-typescript": link:${relativeTo(consumerRoot, devkitRoot, 'configs/typescript')}\n` +
        `  "@galanov-and-co/create-gco-app": link:${relativeTo(consumerRoot, devkitRoot, 'tools/create-gco-app')}\n` +
        `  "@galanov-and-co/workers-logging": link:${relativeTo(consumerRoot, devkitRoot, 'packages/workers-logging')}\n`,
    );
  });

  it('preserves non-internal overrides and appends the internal ones after them', async () => {
    const consumerRoot = await createConsumerProject({
      workspace: `${COMMENTED_WORKSPACE}\noverrides:\n  esbuild: '>=0.25.0'\n`,
    });
    const devkitRoot = await createFixtureDevkit();

    await useLocalDeps({ consumerRoot, devkitRoot });

    const after = await readText(consumerRoot, 'pnpm-workspace.yaml');
    expect(after.indexOf('esbuild')).toBeLessThan(
      after.indexOf('@galanov-and-co/config-typescript'),
    );
    const overrides = await readWorkspaceOverrides(consumerRoot);
    expect(overrides['esbuild']).toBe('>=0.25.0');
    expect(Object.keys(overrides)).toHaveLength(4);
  });

  it('keeps the rendered template override, its comments and its quoting, ahead of the links', async () => {
    const consumerRoot = await createConsumerProject({
      workspace: `${COMMENTED_WORKSPACE}\n${RENDERED_OVERRIDES}`,
    });
    const devkitRoot = await createFixtureDevkit();

    await useLocalDeps({ consumerRoot, devkitRoot });

    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(
      `${COMMENTED_WORKSPACE}\n${RENDERED_OVERRIDES}` +
        `  "@galanov-and-co/config-typescript": link:${relativeTo(consumerRoot, devkitRoot, 'configs/typescript')}\n` +
        `  "@galanov-and-co/create-gco-app": link:${relativeTo(consumerRoot, devkitRoot, 'tools/create-gco-app')}\n` +
        `  "@galanov-and-co/workers-logging": link:${relativeTo(consumerRoot, devkitRoot, 'packages/workers-logging')}\n`,
    );
  });

  it('creates pnpm-workspace.yaml when the consumer has none', async () => {
    const consumerRoot = await createConsumerProject({ workspace: null });
    const devkitRoot = await createFixtureDevkit();

    await useLocalDeps({ consumerRoot, devkitRoot });

    expect(Object.keys(await readWorkspaceOverrides(consumerRoot))).toEqual([
      '@galanov-and-co/config-typescript',
      '@galanov-and-co/create-gco-app',
      '@galanov-and-co/workers-logging',
    ]);
  });

  it('treats a present-but-empty overrides key as empty, not as absent', async () => {
    const consumerRoot = await createConsumerProject({
      workspace: `${COMMENTED_WORKSPACE}\noverrides:\n`,
    });
    const devkitRoot = await createFixtureDevkit();

    await useLocalDeps({ consumerRoot, devkitRoot });

    expect(Object.keys(await readWorkspaceOverrides(consumerRoot))).toHaveLength(3);
  });

  it('requires --force before replacing existing internal overrides', async () => {
    const consumerRoot = await createConsumerProject({
      workspace: `${COMMENTED_WORKSPACE}\noverrides:\n  '@galanov-and-co/workers-logging': 1.0.0\n`,
    });
    const devkitRoot = await createFixtureDevkit();

    await expect(useLocalDeps({ consumerRoot, devkitRoot })).rejects.toThrow(
      [
        'pnpm-workspace.yaml overrides already contain @galanov-and-co/* entries:',
        '- @galanov-and-co/workers-logging',
        'Pass --force to replace them.',
      ].join('\n'),
    );
    // Refused means nothing was written.
    expect(await readWorkspaceOverrides(consumerRoot)).toEqual({
      '@galanov-and-co/workers-logging': '1.0.0',
    });
  });

  it('replaces internal overrides under --force, keeping the rest', async () => {
    const consumerRoot = await createConsumerProject({
      workspace: `${COMMENTED_WORKSPACE}\noverrides:\n  esbuild: '>=0.25.0'\n  '@galanov-and-co/workers-logging': 1.0.0\n`,
    });
    const devkitRoot = await createFixtureDevkit();

    await useLocalDeps({ consumerRoot, devkitRoot, force: true });

    const overrides = await readWorkspaceOverrides(consumerRoot);
    expect(overrides['esbuild']).toBe('>=0.25.0');
    expect(overrides['@galanov-and-co/workers-logging']).toBe(
      `link:${relativeTo(consumerRoot, devkitRoot, 'packages/workers-logging')}`,
    );
  });

  /**
   * The `--force` case that the "replaces internal overrides" test above cannot
   * reach: an internal entry the devkit does NOT provide. `overrides.set()`
   * overwrites a name the devkit also carries either way, so only a name the
   * write loop never touches can show that the REMOVAL loop ran. Without it, a
   * project keeps a `link:` to a package that has since left the devkit.
   */
  it('drops an internal override the devkit no longer provides, under --force', async () => {
    const consumerRoot = await createConsumerProject({
      workspace:
        `${COMMENTED_WORKSPACE}\noverrides:\n` +
        `  esbuild: '>=0.25.0'\n` +
        `  '@galanov-and-co/gone-package': 'link:../gco-devkit/packages/gone'\n`,
    });
    const devkitRoot = await createFixtureDevkit();

    await useLocalDeps({ consumerRoot, devkitRoot, force: true });

    expect(await readWorkspaceOverrides(consumerRoot)).toEqual({
      esbuild: '>=0.25.0',
      '@galanov-and-co/config-typescript': `link:${relativeTo(consumerRoot, devkitRoot, 'configs/typescript')}`,
      '@galanov-and-co/create-gco-app': `link:${relativeTo(consumerRoot, devkitRoot, 'tools/create-gco-app')}`,
      '@galanov-and-co/workers-logging': `link:${relativeTo(consumerRoot, devkitRoot, 'packages/workers-logging')}`,
    });
  });

  /**
   * A consumer's workspace file that does not parse is a state the tool must
   * refuse in, not write over: `parseDocument` returns a document with errors
   * and an empty-ish tree, so writing it back would DELETE the operator's file
   * contents. The whole message is asserted, including the path it names.
   */
  /**
   * The blast radius of the fallback above. Creating a workspace file at a root
   * nothing identified as a gco project is not a link — it declares that
   * directory a pnpm workspace root, and pnpm then treats everything under it
   * as workspace members. Refuse, and name what to do instead.
   */
  it('refuses to create a workspace file at a root found only by the fallback', async () => {
    const consumerRoot = await createConsumerProject({ workspace: null });
    const devkitRoot = await createFixtureDevkit();

    const error = await useLocalDeps({
      consumerRoot,
      devkitRoot,
      consumerRootSource: 'package-json-fallback',
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      [
        `${consumerRoot} has no pnpm-workspace.yaml, and it was found by ` +
          'climbing to the highest package.json rather than by a .gco.spec.json.',
        'Creating one there would declare that directory a pnpm workspace root.',
        'Run this from inside a generated gco project, or create ' +
          'pnpm-workspace.yaml yourself first.',
      ].join('\n'),
    );
    await expect(
      readText(consumerRoot, 'pnpm-workspace.yaml'),
    ).rejects.toThrow(/ENOENT/);
  });

  it('writes to an existing workspace file even at a fallback root', async () => {
    const consumerRoot = await createConsumerProject();
    const devkitRoot = await createFixtureDevkit();

    await useLocalDeps({
      consumerRoot,
      devkitRoot,
      consumerRootSource: 'package-json-fallback',
    });

    expect(Object.keys(await readWorkspaceOverrides(consumerRoot))).toEqual([
      '@galanov-and-co/config-typescript',
      '@galanov-and-co/create-gco-app',
      '@galanov-and-co/workers-logging',
    ]);
  });

  it('refuses on an unparseable workspace file and writes nothing', async () => {
    const invalid = 'packages:\n  - [unclosed\n';
    const consumerRoot = await createConsumerProject({ workspace: invalid });
    const devkitRoot = await createFixtureDevkit();

    const error = await useLocalDeps({ consumerRoot, devkitRoot }).catch(
      (err: unknown) => err,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      `${path.join(consumerRoot, 'pnpm-workspace.yaml')} is not valid YAML — ` +
        'Flow sequence in block collection must be sufficiently indented and ' +
        'end with a ] at line 3, column 1:\n\n  - [unclosed\n\n^\n',
    );
    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(invalid);
  });

  it('writes neither file under --dry-run', async () => {
    const consumerRoot = await createConsumerProject();
    const devkitRoot = await createFixtureDevkit();
    const before = {
      pkg: await readText(consumerRoot, 'package.json'),
      ws: await readText(consumerRoot, 'pnpm-workspace.yaml'),
    };

    const result = await useLocalDeps({ consumerRoot, devkitRoot, dryRun: true });

    expect(result.linked).toHaveLength(3);
    expect(await readText(consumerRoot, 'package.json')).toBe(before.pkg);
    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(before.ws);
  });
});

describe('useLocalDeps — a gco-ui-library checkout beside the project', () => {
  const UI_LIBRARY = '@galanov-and-co/gco-ui-library';

  it('links the library after the devkit packages, and use-published-deps removes it again', async () => {
    const consumerRoot = await createConsumerProject();
    const devkitRoot = await createFixtureDevkit();
    const dir = await createUiLibrary(path.join(path.dirname(consumerRoot), 'gco-ui-library'));

    const result = await useLocalDeps({ consumerRoot, devkitRoot });

    expect(result.uiLibrary).toEqual({ name: UI_LIBRARY, dir });
    expect(result.linked).toHaveLength(3);
    const overrides = await readWorkspaceOverrides(consumerRoot);
    expect(Object.keys(overrides)).toHaveLength(4);
    expect(overrides[UI_LIBRARY]).toBe('link:../gco-ui-library/packages/ui-library');

    expect((await usePublishedDeps({ consumerRoot })).removed).toContain(UI_LIBRARY);
    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(COMMENTED_WORKSPACE);
  });

  it('reports the library and writes nothing under --dry-run', async () => {
    const consumerRoot = await createConsumerProject();
    const devkitRoot = await createFixtureDevkit();
    await createUiLibrary(path.join(path.dirname(consumerRoot), 'gco-ui-library'));

    const result = await useLocalDeps({ consumerRoot, devkitRoot, dryRun: true });

    expect(result.uiLibrary?.name).toBe(UI_LIBRARY);
    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(COMMENTED_WORKSPACE);
  });

  it.each([
    ['no checkout', undefined],
    ['a checkout without the library', null],
    ['a package of another name there', '@packages/ui-library'],
  ])('links the devkit packages alone with %s', async (_label, name) => {
    const consumerRoot = await createConsumerProject();
    const devkitRoot = await createFixtureDevkit();
    const checkout = path.join(path.dirname(consumerRoot), 'gco-ui-library');
    if (name === null) await mkdir(checkout);
    if (typeof name === 'string') await createUiLibrary(checkout, name);

    const result = await useLocalDeps({ consumerRoot, devkitRoot });

    expect(result.uiLibrary).toBeUndefined();
    expect(Object.keys(await readWorkspaceOverrides(consumerRoot))).toEqual([
      '@galanov-and-co/config-typescript',
      '@galanov-and-co/create-gco-app',
      '@galanov-and-co/workers-logging',
    ]);
  });

  it.each(['gco-ui-library', 'gco-ui-library-worktree-feat-menu'])(
    'never links the library into its own repository, run from %s',
    async (folder) => {
      const parent = await createTempDir();
      const devkitRoot = await createFixtureDevkit();
      await createUiLibrary(path.join(parent, 'gco-ui-library'));
      const consumerRoot = path.join(parent, folder);
      if (folder !== 'gco-ui-library') await createUiLibrary(consumerRoot);

      const result = await useLocalDeps({ consumerRoot, devkitRoot });

      expect(result.uiLibrary).toBeUndefined();
      expect(Object.keys(await readWorkspaceOverrides(consumerRoot))).not.toContain(UI_LIBRARY);
    },
  );
});

describe('usePublishedDeps — cleans both locations (gco-devkit#483)', () => {
  it('removes only @galanov-and-co overrides from the workspace file', async () => {
    const consumerRoot = await createConsumerProject({
      workspace: `${COMMENTED_WORKSPACE}\noverrides:\n  esbuild: '>=0.25.0'\n  '@galanov-and-co/workers-logging': 'link:../gco-devkit/packages/workers-logging'\n`,
    });

    const result = await usePublishedDeps({ consumerRoot });

    expect(result.removed).toEqual(['@galanov-and-co/workers-logging']);
    expect(await readWorkspaceOverrides(consumerRoot)).toEqual({ esbuild: '>=0.25.0' });
    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toContain(
      '# Pinned once, consumed everywhere',
    );
  });

  it('restores the rendered template override byte for byte after a local-deps round trip', async () => {
    const seeded = `${COMMENTED_WORKSPACE}\n${RENDERED_OVERRIDES}`;
    const consumerRoot = await createConsumerProject({ workspace: seeded });
    const devkitRoot = await createFixtureDevkit();

    await useLocalDeps({ consumerRoot, devkitRoot });
    const result = await usePublishedDeps({ consumerRoot });

    expect(result.removed).toEqual([
      '@galanov-and-co/config-typescript',
      '@galanov-and-co/create-gco-app',
      '@galanov-and-co/workers-logging',
    ]);
    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(seeded);
  });

  it('drops the overrides key entirely once it empties', async () => {
    const consumerRoot = await createConsumerProject({
      workspace: `${COMMENTED_WORKSPACE}\noverrides:\n  '@galanov-and-co/workers-logging': 'link:../x'\n`,
    });

    await usePublishedDeps({ consumerRoot });

    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(COMMENTED_WORKSPACE);
  });

  /**
   * The migration case: a project that ran the pre-#483 tool carries an inert
   * `pnpm.overrides` block in package.json that pnpm never reads. Leaving it
   * behind would mean `use-published-deps` reports success over a file that
   * still names the local checkout.
   */
  it('also strips a legacy package.json pnpm.overrides block', async () => {
    const consumerRoot = await createConsumerProject({
      packageJson: {
        pnpm: {
          overrides: {
            esbuild: '>=0.25.0',
            '@galanov-and-co/workers-logging': 'link:../gco-devkit/packages/workers-logging',
          },
        },
      },
    });

    const result = await usePublishedDeps({ consumerRoot });

    expect(result.removed).toEqual(['@galanov-and-co/workers-logging']);
    expect(parsePackageJson(await readText(consumerRoot, 'package.json'))).toEqual({
      name: 'consumer',
      pnpm: { overrides: { esbuild: '>=0.25.0' } },
    });
  });

  it('drops an emptied package.json pnpm block entirely', async () => {
    const consumerRoot = await createConsumerProject({
      packageJson: {
        pnpm: { overrides: { '@galanov-and-co/workers-logging': 'link:../x' } },
      },
    });

    await usePublishedDeps({ consumerRoot });

    expect(parsePackageJson(await readText(consumerRoot, 'package.json'))).toEqual({
      name: 'consumer',
    });
  });

  it('reports each package once when it is present in both locations', async () => {
    const consumerRoot = await createConsumerProject({
      workspace: `${COMMENTED_WORKSPACE}\noverrides:\n  '@galanov-and-co/workers-logging': 'link:../x'\n`,
      packageJson: {
        pnpm: { overrides: { '@galanov-and-co/workers-logging': 'link:../x' } },
      },
    });

    const result = await usePublishedDeps({ consumerRoot });

    expect(result.removed).toEqual(['@galanov-and-co/workers-logging']);
    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(COMMENTED_WORKSPACE);
    expect(parsePackageJson(await readText(consumerRoot, 'package.json'))).toEqual({
      name: 'consumer',
    });
  });

  it('reports nothing and writes nothing when there is nothing to remove', async () => {
    const consumerRoot = await createConsumerProject();
    const before = {
      pkg: await readText(consumerRoot, 'package.json'),
      ws: await readText(consumerRoot, 'pnpm-workspace.yaml'),
    };

    const result = await usePublishedDeps({ consumerRoot });

    expect(result.removed).toEqual([]);
    expect(await readText(consumerRoot, 'package.json')).toBe(before.pkg);
    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(before.ws);
  });

  /**
   * "Wrote nothing" and "rewrote the same bytes" are indistinguishable on a
   * fixture that `toString()` reproduces exactly — which is every well-formed
   * file. This fixture ends WITHOUT a trailing newline, a byte the serializer
   * always adds, so a write that should not have happened changes the file and
   * the assertion below fails. The `overrides:` map is present and holds a
   * non-internal entry only: the removal half reaches the map, finds nothing of
   * its own, and must leave the document alone.
   */
  it('does not rewrite the workspace file when it removes nothing from it', async () => {
    const untouchable = `${COMMENTED_WORKSPACE}\noverrides:\n  esbuild: '>=0.25.0'`;
    const consumerRoot = await createConsumerProject({ workspace: untouchable });

    const result = await usePublishedDeps({ consumerRoot });

    expect(result.removed).toEqual([]);
    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(untouchable);
  });

  it('writes neither file under --dry-run', async () => {
    const consumerRoot = await createConsumerProject({
      workspace: `${COMMENTED_WORKSPACE}\noverrides:\n  '@galanov-and-co/workers-logging': 'link:../x'\n`,
      packageJson: {
        pnpm: { overrides: { '@galanov-and-co/workers-logging': 'link:../x' } },
      },
    });
    const before = {
      pkg: await readText(consumerRoot, 'package.json'),
      ws: await readText(consumerRoot, 'pnpm-workspace.yaml'),
    };

    const result = await usePublishedDeps({ consumerRoot, dryRun: true });

    expect(result.removed).toEqual(['@galanov-and-co/workers-logging']);
    expect(await readText(consumerRoot, 'package.json')).toBe(before.pkg);
    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(before.ws);
  });
});

// ─── Fixtures ─────────────────────────────────────────────────────────────────

async function createFixtureDevkit(): Promise<string> {
  const parent = await createTempDir();
  const devkitRoot = path.join(parent, 'gco-devkit');

  await mkdir(path.join(devkitRoot, 'configs', 'typescript'), { recursive: true });
  await mkdir(path.join(devkitRoot, 'packages', 'workers-logging'), { recursive: true });
  await mkdir(path.join(devkitRoot, 'tools', 'create-gco-app'), { recursive: true });
  await writeFile(path.join(devkitRoot, 'pnpm-workspace.yaml'), 'packages: []\n');

  await writeJson(path.join(devkitRoot, 'configs', 'typescript', 'package.json'), {
    name: '@galanov-and-co/config-typescript',
  });
  await writeJson(path.join(devkitRoot, 'packages', 'workers-logging', 'package.json'), {
    name: '@galanov-and-co/workers-logging',
  });
  await writeJson(path.join(devkitRoot, 'tools', 'create-gco-app', 'package.json'), {
    name: '@galanov-and-co/create-gco-app',
  });

  return devkitRoot;
}

/** A `gco-ui-library` checkout at `root`; returns the library's own folder. */
async function createUiLibrary(
  root: string,
  name = '@galanov-and-co/gco-ui-library',
): Promise<string> {
  const dir = path.join(root, 'packages', 'ui-library');
  await mkdir(dir, { recursive: true });
  await writeJson(path.join(dir, 'package.json'), { name });
  return dir;
}

interface ConsumerFixture {
  /** Extra keys merged into the root package.json. */
  packageJson?: Record<string, unknown>;
  /** Workspace file contents; `null` writes none. Defaults to the commented one. */
  workspace?: string | null;
}

async function createConsumerProject(fixture: ConsumerFixture = {}): Promise<string> {
  const parent = await createTempDir();
  const consumerRoot = path.join(parent, 'consumer');
  await mkdir(consumerRoot, { recursive: true });
  await writeFile(path.join(consumerRoot, '.gco.spec.json'), '{}\n');
  await writeJson(path.join(consumerRoot, 'package.json'), {
    name: 'consumer',
    ...(fixture.packageJson ?? {}),
  });
  const workspace =
    fixture.workspace === undefined ? COMMENTED_WORKSPACE : fixture.workspace;
  if (workspace !== null) {
    await writeFile(path.join(consumerRoot, 'pnpm-workspace.yaml'), workspace, 'utf-8');
  }
  return consumerRoot;
}

async function createTempDir(): Promise<string> {
  const dir = path.join(
    tmpdir(),
    `create-gco-app-dev-deps-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  await mkdir(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf-8');
}

async function readText(root: string, file: string): Promise<string> {
  return readFile(path.join(root, file), 'utf-8');
}

/** The `link:` target `useLocalDeps` should produce for one devkit package dir. */
function relativeTo(consumerRoot: string, devkitRoot: string, sub: string): string {
  return path
    .relative(consumerRoot, path.join(devkitRoot, sub))
    .split(path.sep)
    .join('/');
}

async function readWorkspaceOverrides(
  consumerRoot: string,
): Promise<Record<string, string>> {
  const { parse } = await import('yaml');
  const doc: unknown = parse(await readText(consumerRoot, 'pnpm-workspace.yaml'));
  if (!doc || typeof doc !== 'object') return {};
  const overrides = (doc as Record<string, unknown>)['overrides'];
  if (!overrides || typeof overrides !== 'object') return {};
  return overrides as Record<string, string>;
}

function parsePackageJson(content: string): unknown {
  return JSON.parse(content);
}
