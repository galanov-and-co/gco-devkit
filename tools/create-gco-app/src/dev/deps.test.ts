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

describe('dev dependency helpers', () => {
  it('discovers @galanov-and-co packages from expected devkit roots', async () => {
    const devkitRoot = await createFixtureDevkit();

    const packages = await discoverDevkitPackages(devkitRoot);

    expect(packages.map((pkg) => pkg.name)).toEqual([
      '@galanov-and-co/config-typescript',
      '@galanov-and-co/create-gco-app',
      '@galanov-and-co/gco-docs',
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

  it('appends local overrides after existing overrides and preserves non-internal overrides', async () => {
    const consumerRoot = await createConsumerProject({
      pnpm: {
        overrides: {
          esbuild: '>=0.25.0',
        },
      },
    });
    const devkitRoot = await createFixtureDevkit();

    const result = await useLocalDeps({ consumerRoot, devkitRoot });
    const packageJson = await readFile(path.join(consumerRoot, 'package.json'), 'utf-8');

    expect(result.linked).toHaveLength(4);
    expect(packageJson.indexOf('"esbuild"')).toBeLessThan(
      packageJson.indexOf('"@galanov-and-co/config-typescript"'),
    );
    const parsed = parsePackageJson(packageJson);
    expect(parsed.pnpm.overrides['esbuild']).toBe('>=0.25.0');
    expect(parsed.pnpm.overrides['@galanov-and-co/workers-logging']).toMatch(
      /packages\/workers-logging$/,
    );
  });

  it('requires --force before replacing existing internal overrides', async () => {
    const consumerRoot = await createConsumerProject({
      pnpm: {
        overrides: {
          '@galanov-and-co/workers-logging': '1.0.0',
        },
      },
    });
    const devkitRoot = await createFixtureDevkit();

    await expect(useLocalDeps({ consumerRoot, devkitRoot })).rejects.toThrow(
      /Pass --force/,
    );
  });

  it('removes only @galanov-and-co overrides when restoring published deps', async () => {
    const consumerRoot = await createConsumerProject({
      pnpm: {
        overrides: {
          esbuild: '>=0.25.0',
          '@galanov-and-co/workers-logging': 'link:../gco-devkit/packages/workers-logging',
        },
      },
    });

    const result = await usePublishedDeps({ consumerRoot });
    const packageJson = parsePackageJson(
      await readFile(path.join(consumerRoot, 'package.json'), 'utf-8'),
    );

    expect(result.removed).toEqual(['@galanov-and-co/workers-logging']);
    expect(packageJson.pnpm.overrides).toEqual({ esbuild: '>=0.25.0' });
  });
});

async function createFixtureDevkit(): Promise<string> {
  const parent = await createTempDir();
  const devkitRoot = path.join(parent, 'gco-devkit');

  await mkdir(path.join(devkitRoot, 'configs', 'typescript'), { recursive: true });
  await mkdir(path.join(devkitRoot, 'docs', 'gco'), { recursive: true });
  await mkdir(path.join(devkitRoot, 'packages', 'workers-logging'), { recursive: true });
  await mkdir(path.join(devkitRoot, 'tools', 'create-gco-app'), { recursive: true });
  await writeFile(path.join(devkitRoot, 'pnpm-workspace.yaml'), 'packages: []\n');

  await writeJson(path.join(devkitRoot, 'configs', 'typescript', 'package.json'), {
    name: '@galanov-and-co/config-typescript',
  });
  await writeJson(path.join(devkitRoot, 'docs', 'gco', 'package.json'), {
    name: '@galanov-and-co/gco-docs',
  });
  await writeJson(path.join(devkitRoot, 'packages', 'workers-logging', 'package.json'), {
    name: '@galanov-and-co/workers-logging',
  });
  await writeJson(path.join(devkitRoot, 'tools', 'create-gco-app', 'package.json'), {
    name: '@galanov-and-co/create-gco-app',
  });

  return devkitRoot;
}

async function createConsumerProject(
  packageJson: Record<string, unknown> = {},
): Promise<string> {
  const parent = await createTempDir();
  const consumerRoot = path.join(parent, 'consumer');
  await mkdir(consumerRoot, { recursive: true });
  await writeFile(path.join(consumerRoot, '.gco.spec.json'), '{}\n');
  await writeJson(path.join(consumerRoot, 'package.json'), {
    name: 'consumer',
    ...packageJson,
  });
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

interface FixturePackageJson {
  pnpm: {
    overrides: Record<string, string>;
  };
}

function parsePackageJson(content: string): FixturePackageJson {
  return JSON.parse(content) as FixturePackageJson;
}
