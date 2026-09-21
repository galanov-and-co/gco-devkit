/**
 * Unit tests for the `dev use-local-deps` / `dev use-published-deps` helpers.
 *
 * gco-devkit#483: the overrides go into `pnpm-workspace.yaml`, NOT the root
 * `package.json`. pnpm 11 reads `overrides` only from the workspace file and
 * silently ignores a `pnpm` block in `package.json`, and every project this
 * tool serves pins pnpm 11 via `packageManager`. The write half therefore has
 * exactly one destination; the removal half reaches both, so a project that ran
 * the old tool is left clean rather than carrying an inert block forever.
 *
 * The workspace file is edited through `yaml`'s `parseDocument`, so the
 * consumer's comments and its `catalog:` block survive. That is asserted here
 * byte-for-byte, not eyeballed.
 */

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import {
  discoverDevkitPackages,
  findConsumerRoot,
  useLocalDeps,
  usePublishedDeps,
} from './deps.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

/** A workspace file shaped like a scaffolded one: comments, `packages:`, a catalog. */
const COMMENTED_WORKSPACE = `# The pnpm workspace for this project.
packages:
  - 'frontend/*'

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
});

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

  it('drops the overrides key entirely once it empties', async () => {
    const consumerRoot = await createConsumerProject({
      workspace: `${COMMENTED_WORKSPACE}\noverrides:\n  '@galanov-and-co/workers-logging': 'link:../x'\n`,
    });

    await usePublishedDeps({ consumerRoot });

    expect(await readText(consumerRoot, 'pnpm-workspace.yaml')).toBe(COMMENTED_WORKSPACE);
  });

  /**
   * The migration case: a project that ran the pre-#483 tool carries an inert
   * `pnpm.overrides` block in package.json that pnpm 11 never reads. Leaving it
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
