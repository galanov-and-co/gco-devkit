import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import { addComponent, type ComponentType } from './add.js';
import { createProject, type CreateOptions } from './create.js';

type Parts = Pick<CreateOptions, 'components' | 'databases'> & Partial<CreateOptions>;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'gco-e2e-package-'));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function create(directory: string, parts: Parts): Promise<string> {
  const targetDir = path.join(root, directory);
  await createProject({
    projectName: 'shop',
    org: 'test-org',
    domain: 'shop.dev',
    install: false,
    git: false,
    seedWiki: false,
    goModTidy: false,
    ...parts,
    targetDir,
  });
  return targetDir;
}

const add = (projectRoot: string, type: ComponentType, name: string, address = {}) =>
  addComponent(type, name, { projectRoot, skipInstall: true, skipGoModTidy: true, ...address });

/** Every file under `dir`, with its text. */
async function filesOf(dir: string): Promise<Record<string, string>> {
  const entries = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  const pairs = entries.map(async (entry) => {
    const file = path.join(entry.parentPath, entry.name);
    return [path.relative(dir, file), await readFile(file, 'utf-8')] as const;
  });
  return Object.fromEntries((await Promise.all(pairs)).sort(([a], [b]) => a.localeCompare(b)));
}

/** What of the suite and of the staging deploy the project at `dir` holds. */
async function holds(dir: string) {
  const workflows = path.join(dir, '.github', 'workflows');
  const read = async (file: string) => parse(await readFile(file, 'utf-8')) as Record<string, unknown>;
  const { packages } = (await read(path.join(dir, 'pnpm-workspace.yaml'))) as { packages: string[] };
  const { jobs } = (await read(path.join(workflows, 'release.yml'))) as { jobs: object };
  return {
    suite: existsSync(path.join(dir, 'e2e')),
    listed: packages.includes('e2e'),
    ci: existsSync(path.join(workflows, 'e2e-ci.yml')),
    staging: existsSync(path.join(workflows, 'deploy-staging.yml')),
    dispatch: 'deploy-staging' in jobs,
    artifacts: 'upload-release-artifacts' in jobs,
  };
}

const suite = (present: boolean) => ({ suite: present, listed: present, ci: present });
const staging = (present: boolean) => ({ staging: present, dispatch: present, artifacts: present });

describe('the e2e suite and the staging deploy exist only where something uses them', () => {
  it.each<[string, Parts, boolean, boolean]>([
    ['nothing', { components: {}, databases: {} }, false, false],
    ['a D1 alone', { components: {}, databases: { d1: ['main'] } }, false, false],
    ['a Postgres database alone', { components: {}, databases: { postgres: ['core'] } }, false, true],
    ['a mobile app alone', { components: { mobile: ['app'] }, databases: {} }, false, false],
    ['a mobile app and a Postgres database', { components: { mobile: ['app'] }, databases: { postgres: ['core'] } }, false, true],
    ['a worker with no public address', { components: { worker: ['jobs'] }, databases: {}, internal: ['jobs'] }, false, true],
    ['a host of Durable Object classes', { components: {}, databases: {}, durableObjects: ['tenant'] }, false, true],
    ['a worker', { components: { worker: ['api'] }, databases: {} }, true, true],
    ['a Go service', { components: { go: ['svc'] }, databases: {} }, true, true],
    ['a website', { components: { website: ['main'] }, databases: {} }, true, true],
    ['a website and a mobile app', { components: { website: ['main'], mobile: ['app'] }, databases: {} }, true, true],
  ])('%s', async (_name, parts, serves, ships) => {
    expect(await holds(await create('p', parts))).toEqual({ ...suite(serves), ...staging(ships) });
  });
});

describe('add brings the suite with the first component that serves something', () => {
  it.each<[string, Parts, ComponentType, string, Parts]>([
    ['a website to nothing', { components: {}, databases: {} }, 'website', 'main', { components: { website: ['main'] }, databases: {} }],
    ['a Go service to nothing', { components: {}, databases: {} }, 'go', 'svc', { components: { go: ['svc'] }, databases: {} }],
    ['a worker to a mobile app', { components: { mobile: ['app'] }, databases: {} }, 'worker', 'api', { components: { mobile: ['app'], worker: ['api'] }, databases: {} }],
  ])('%s: the files create writes for the same parts', async (_name, before, type, name, whole) => {
    const added = await create('added', before);
    expect(await holds(added)).toMatchObject(suite(false));

    const { scaffoldedFiles } = await add(added, type, name);

    const created = await create('created', whole);
    expect(await holds(added)).toEqual(await holds(created));
    const files = await filesOf(path.join(added, 'e2e'));
    expect(files).toEqual(await filesOf(path.join(created, 'e2e')));
    expect(scaffoldedFiles).toEqual(expect.arrayContaining(Object.keys(files).map((file) => path.join('e2e', file))));
  });

  it('a component that serves nothing brings none, and one after it does', async () => {
    const dir = await create('p', { components: {}, databases: {} });
    await add(dir, 'worker', 'jobs', { internal: true });
    expect(await holds(dir)).toMatchObject(suite(false));
    await add(dir, 'website', 'main');
    expect(await holds(dir)).toMatchObject(suite(true));
  });

  it('a project that served something and deleted its suite does not get it back', async () => {
    const dir = await create('p', { components: { website: ['main'] }, databases: {} });
    await rm(path.join(dir, 'e2e'), { recursive: true });
    await add(dir, 'worker', 'api');
    expect(existsSync(path.join(dir, 'e2e'))).toBe(false);
  });

  it('the starter an older scaffold gave a mobile-only project becomes the website test', async () => {
    const dir = await create('p', { components: { mobile: ['app'] }, databases: {} });
    await mkdir(path.join(dir, 'e2e'));
    const starter = "import { test } from '@playwright/test';\n\ntest.skip('no HTTP components selected for smoke coverage', () => undefined);\n";
    await writeFile(path.join(dir, 'e2e', 'smoke.e2e.test.ts'), starter);
    expect((await add(dir, 'website', 'main')).smokeTest).toBe('updated');
    const files = await filesOf(path.join(dir, 'e2e'));
    expect(Object.keys(files)).toEqual(['smoke.e2e.test.ts']);
    expect(files['smoke.e2e.test.ts']).toContain("page.goto('/en/')");
    expect(files['smoke.e2e.test.ts']).not.toContain('test.skip(');
  });

  it('an e2e/ the project wrote itself keeps its files, beside the smoke test of a new worker', async () => {
    const dir = await create('p', { components: { mobile: ['app'] }, databases: {} });
    await mkdir(path.join(dir, 'e2e'));
    await writeFile(path.join(dir, 'e2e', 'own.e2e.test.ts'), '// mine\n');
    await add(dir, 'worker', 'api');
    const files = await filesOf(path.join(dir, 'e2e'));
    expect(Object.keys(files)).toEqual(['api.smoke.e2e.test.ts', 'own.e2e.test.ts']);
    expect(files['own.e2e.test.ts']).toBe('// mine\n');
  });

  it('an e2e/ the project wrote itself is left as it is', async () => {
    const dir = await create('p', { components: { mobile: ['app'] }, databases: {} });
    await mkdir(path.join(dir, 'e2e'));
    await writeFile(path.join(dir, 'e2e', 'own.e2e.test.ts'), '// mine\n');
    await add(dir, 'website', 'main');
    expect(await filesOf(path.join(dir, 'e2e'))).toEqual({ 'own.e2e.test.ts': '// mine\n' });
  });
});
