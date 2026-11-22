/**
 * Unit coverage for the template-formatting gate.
 *
 * The gate itself answers "are the templates prettier-clean?". These tests
 * answer the two questions that decide whether that answer means anything:
 * is it looking at every workspace the generated project will check, and is it
 * asking the same prettier the generated project will ask?
 */

import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  TEMPLATE_FORMAT_CHECK_SCRIPT,
  findTemplateFormatWorkspaces,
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
      'components/website',
      'components/worker',
      'root/e2e',
      'root/packages/openapi',
    ]);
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
