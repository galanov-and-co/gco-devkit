/** INTEGRATION — the shared UI library comes with a project's first website, once, and is the project's own after that. */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { addComponent } from './add.js';
import { createProject, type CreateOptions } from './create.js';

const LIBRARY = 'packages/ui-library';
const CI = '.github/workflows/ui-library-ci.yml';

let root: string;

beforeEach(async () => {
  root = path.join(await mkdtemp(path.join(tmpdir(), 'cga-ui-library-')), 'app');
});

afterEach(async () => {
  await rm(path.dirname(root), { recursive: true, force: true });
});

const create = (components: CreateOptions['components'], areas: Record<string, string> = {}) =>
  createProject({
    projectName: 'app',
    org: 'test-org',
    domain: 'test.dev',
    targetDir: root,
    components,
    areas,
    databases: {},
    install: false,
    git: false,
    seedWiki: false,
  });

const library = (file: string): string => path.join(root, LIBRARY, file);

/** What the project's own files say of the library: its entry in `packages`, its catalog, its commit hooks and its CI. */
async function wiring(): Promise<{ listed: number; catalog: unknown; hooks: number; ci: boolean }> {
  const { packages, catalogs } = parse(await readFile(path.join(root, 'pnpm-workspace.yaml'), 'utf-8')) as {
    packages: string[];
    catalogs?: Record<string, unknown>;
  };
  const hooks = (await readFile(path.join(root, 'lefthook.yml'), 'utf-8')).match(/^ +ui-library-[a-z-]+:$/gm) ?? [];
  return {
    listed: packages.filter((p) => p === LIBRARY).length,
    catalog: catalogs?.['ui-library'],
    hooks: hooks.length,
    ci: existsSync(path.join(root, CI)),
  };
}

const WIRED = { listed: 1, catalog: expect.objectContaining({ stylelint: '18.2.0' }) as unknown, hooks: 4, ci: true };

describe('the shared UI library', () => {
  it('comes once with the websites a project is created with, every file under its own name', async () => {
    await create({ website: ['main', 'blog'] });

    const files = await readdir(path.join(root, LIBRARY));
    expect(files).toEqual(expect.arrayContaining(['.gitignore', '.storybook', 'package.json', 'src', 'visual']));
    expect(files).not.toContain('gitignore');
    expect(existsSync(library('visual/changes/.gitkeep'))).toBe(true);
    expect(await wiring()).toEqual(WIRED);
  });

  it('comes with the first website added later, and a second one leaves it as the project has it', async () => {
    await create({ worker: ['api'] }, { api: 'user' });
    expect(existsSync(library(''))).toBe(false);
    expect(await wiring()).toEqual({ listed: 0, catalog: undefined, hooks: 0, ci: false });

    const { scaffoldedFiles } = await addComponent('website', 'main', { projectRoot: root });
    expect(scaffoldedFiles).toContain(`${LIBRARY}/package.json`);
    expect(await wiring()).toEqual(WIRED);

    await writeFile(library('src/styles/tokens.css'), '/* ours */\n');
    await rm(library('src/components/notice'), { recursive: true });
    await addComponent('website', 'blog', { projectRoot: root });
    expect(await readFile(library('src/styles/tokens.css'), 'utf-8')).toBe('/* ours */\n');
    expect(existsSync(library('src/components/notice'))).toBe(false);
    expect(await wiring()).toEqual(WIRED);
  });

  it('stays out of a project whose websites came before it', async () => {
    await create({ website: ['main'] });
    await rm(library(''), { recursive: true });
    await rm(path.join(root, CI));

    await addComponent('website', 'blog', { projectRoot: root });
    expect(existsSync(library(''))).toBe(false);
    expect(existsSync(path.join(root, CI))).toBe(false);
  });

  it("writes nothing when a workflow of the project's own has the name of the library's", async () => {
    await create({ mobile: ['app'] });
    await mkdir(path.dirname(path.join(root, CI)), { recursive: true });
    await writeFile(path.join(root, CI), 'name: ours\n');

    await expect(addComponent('website', 'main', { projectRoot: root })).rejects.toThrow(CI);
    expect(existsSync(library(''))).toBe(false);
    expect(existsSync(path.join(root, 'website'))).toBe(false);
  });
});
