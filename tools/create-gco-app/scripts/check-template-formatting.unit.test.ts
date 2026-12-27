/**
 * Unit coverage for the template-formatting gate.
 *
 * The gate itself answers "are the templates prettier-clean?". These tests
 * answer the two questions that decide whether that answer means anything:
 * is it looking at every workspace the generated project will check, and is it
 * asking the same prettier the generated project will ask?
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  TEMPLATE_FORMAT_CHECK_SCRIPT,
  findTemplateFormatWorkspaces,
  prettierCheckArgs,
  resolvePrettier,
  scaffoldCatalogPrettierPin,
} from './check-template-formatting.js';
import { isExactVersion } from '../src/dependencies/catalog-shape.js';
import { getDependencySources } from '../src/dependencies/sources.js';

describe('findTemplateFormatWorkspaces', () => {
  it('finds every template workspace the generated project prettier-checks', async () => {
    const workspaces = await findTemplateFormatWorkspaces();

    // Pinned as a set, not a count: a template that stops declaring
    // `format:check` silently shrinks the gate, and a count would still match
    // if another one was added in the same change.
    expect(workspaces.map((w) => w.dir)).toEqual([
      'components/mobile',
      'components/ui-library',
      'components/website',
      'components/worker/base',
      'root/e2e',
      'root/packages/openapi',
    ]);
  });

  it('checks the worker overlay layers under the base layer, and no other workspace has layers', async () => {
    const workspaces = await findTemplateFormatWorkspaces();
    expect(workspaces.filter((w) => w.layers.length > 0).map((w) => [w.dir, w.layers])).toEqual([
      [
        'components/worker/base',
        [
          'components/worker/http',
          'components/worker/durable-object',
          'components/worker/i18n/http',
          'components/worker/i18n/durable-object',
        ],
      ],
    ]);
  });

  it('checks the workspace itself as a directory, and an overlay as its own checkable files under the base config', async () => {
    const workspace = { dir: 'components/worker/base', script: TEMPLATE_FORMAT_CHECK_SCRIPT, layers: ['components/worker/http'] };
    expect(await prettierCheckArgs(workspace, 'components/worker/base')).toEqual(['--check', '.']);
    const args = await prettierCheckArgs(workspace, 'components/worker/http');
    expect(args?.slice(0, 3)).toEqual(['--config', '../base/prettier.config.cjs', '--check']);
    const files = args?.slice(3) ?? [];
    expect(files).toContain('src/errors.ts');
    expect(files.filter((file) => file.endsWith('.eta'))).toEqual([]);
  });

  it('checks an overlay file a later part replaces, which a component without that part takes', async () => {
    const workspace = {
      dir: 'components/worker/base',
      script: TEMPLATE_FORMAT_CHECK_SCRIPT,
      layers: ['components/worker/http', 'components/worker/i18n/http'],
    };
    const http = (await prettierCheckArgs(workspace, 'components/worker/http'))?.slice(3) ?? [];
    const i18n = (await prettierCheckArgs(workspace, 'components/worker/i18n/http'))?.slice(3) ?? [];
    expect(http).toContain('src/i18n-message.ts');
    expect(i18n).toContain('src/i18n-message.ts');
  });

  it('runs exactly the command the templates declare', async () => {
    // The script executes a fixed argv rather than the declared string. That is
    // safe only while the two agree, so the agreement is the assertion.
    const workspaces = await findTemplateFormatWorkspaces();
    for (const workspace of workspaces) {
      expect(workspace.script, `templates/${workspace.dir}`).toBe(
        TEMPLATE_FORMAT_CHECK_SCRIPT,
      );
    }
  });

  it('excludes the project root, whose format:check is an aggregator', async () => {
    // `templates/root/package.json.eta` DOES declare `format:check` — as
    // `pnpm -r … run --if-present format:check`, which does not include the
    // workspace root itself. Prettier-checking `templates/root/**` here would
    // gate files no generated project ever checks.
    const workspaces = await findTemplateFormatWorkspaces();
    expect(workspaces.map((w) => w.dir)).not.toContain('root');
  });

  it('ignores a directory whose format:check does not run prettier', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cga-fmt-discovery-'));
    await mkdir(path.join(root, 'checked'), { recursive: true });
    await mkdir(path.join(root, 'aggregator'), { recursive: true });
    await writeFile(
      path.join(root, 'checked/package.json.eta'),
      '{ "scripts": { "format:check": "prettier --check ." } }',
    );
    await writeFile(
      path.join(root, 'aggregator/package.json'),
      '{ "scripts": { "format:check": "pnpm -r run --if-present format:check" } }',
    );

    expect((await findTemplateFormatWorkspaces(root)).map((w) => w.dir)).toEqual([
      'checked',
    ]);
  });
});

describe('an overlay layer under the base layer\'s ignore file', () => {
  const tempDirs: string[] = [];
  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  /** A templates tree whose worker base ignores `src/generated/orval/` and `/src/i18n/locales.ts`, plus `files`. */
  async function fixtureTemplates(files: Record<string, string>): Promise<string> {
    const root = await mkdtemp(path.join(tmpdir(), 'cga-fmt-layers-'));
    tempDirs.push(root);
    const all: Record<string, string> = {
      'components/worker/base/package.json.eta': '{ "scripts": { "format:check": "prettier --check ." } }\n',
      'components/worker/base/prettier.config.cjs': 'module.exports = {};\n',
      'components/worker/base/.prettierignore': 'src/generated/orval/\n/src/i18n/locales.ts\n',
      'components/worker/i18n/http/README.md': '# i18n\n',
      ...files,
    };
    for (const [rel, content] of Object.entries(all)) {
      await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
      await writeFile(path.join(root, rel), content, 'utf-8');
    }
    return root;
  }

  /** The gate's prettier exit status for the http overlay of `templatesDir`. */
  async function checkHttp(templatesDir: string): Promise<number | null> {
    const [workspace] = await findTemplateFormatWorkspaces(templatesDir);
    if (workspace === undefined) throw new Error('fixture has no workspace');
    const args = await prettierCheckArgs(workspace, 'components/worker/http', templatesDir);
    if (args === null) return 0;
    return spawnSync(process.execPath, [resolvePrettier().bin, ...args], {
      cwd: path.join(templatesDir, 'components/worker/http'),
      stdio: 'pipe',
    }).status;
  }

  it('passes an unformatted overlay file under a path the base ignores', async () => {
    const templatesDir = await fixtureTemplates({
      'components/worker/http/src/ok.ts': 'export const a = 1;\n',
      'components/worker/http/src/generated/orval/g.ts': 'export const  a=1\n',
      'components/worker/http/src/i18n/locales.ts': 'export const  a=1\n',
      'components/worker/http/src/x.ts.eta': 'export const  a=<%= it.name %>\n',
    });
    expect(await checkHttp(templatesDir)).toBe(0);
  });

  it('fails an unformatted overlay file the base does not ignore', async () => {
    const templatesDir = await fixtureTemplates({
      'components/worker/http/src/generated/orval/g.ts': 'export const  a=1\n',
      'components/worker/http/src/bad.ts': 'export const  a=1\n',
    });
    expect(await checkHttp(templatesDir)).toBe(1);
  });
});

describe('prettier version agreement', () => {
  const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');

  /** The version of `name` this package runs, read from its own install. */
  async function installedVersion(name: string): Promise<string> {
    if (name === 'prettier') return resolvePrettier().version;
    const manifest = path.join(PACKAGE_ROOT, 'node_modules', name, 'package.json');
    return (JSON.parse(await readFile(manifest, 'utf-8')) as { version: string }).version;
  }

  // The catalog pins prettier and its two plugins exactly, and this package's devDependencies name the same three
  // pins, so devkit formats the templates with the formatter every scaffold installs. Each equality is needed: two
  // prettier releases inside one caret (3.8.3 and 3.9.6) disagree about the same template file in opposite
  // directions, and a plugin release can move its output as much as prettier's own.
  it.each(['prettier', 'prettier-plugin-astro', 'prettier-plugin-svelte'])(
    'runs the %s the scaffold catalog pins',
    async (name) => {
      const pin = (await getDependencySources()).catalog[name];
      const { devDependencies } = JSON.parse(await readFile(path.join(PACKAGE_ROOT, 'package.json'), 'utf-8')) as {
        devDependencies: Record<string, string>;
      };

      expect(isExactVersion(pin), `the scaffold catalog's ${name} ${pin}`).toBe(true);
      expect(devDependencies[name], `create-gco-app's ${name} devDependency`).toBe(pin);
      expect(
        await installedVersion(name),
        `devkit runs ${name} outside the scaffold catalog's ${pin}: every verdict this gate reaches describes a ` +
          'formatter no generated project uses',
      ).toBe(pin);
    },
  );

  it('reads the pin the gate prints from the scaffold catalog', async () => {
    expect(await scaffoldCatalogPrettierPin()).toBe((await getDependencySources()).catalog['prettier']);
  });
});
