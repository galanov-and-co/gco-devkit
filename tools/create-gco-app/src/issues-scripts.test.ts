/**
 * Render-level guard for the scaffolded `issues:*` block (plan phase 7, D13).
 *
 * The block exists in three places — the package's own `install-scripts` writer,
 * this repo's root template, and the add-mode patcher. `scripts/sync-issues-scripts.ts`
 * generates the latter two from the first, and `sync:issues-scripts:check` fails when a
 * copy drifts. This file is the render-level half: it renders the template the way a
 * scaffold does and asserts what a new project's `package.json` actually carries.
 *
 * It asserts against `scriptBlock()` — the package's own producer — rather than a literal
 * list, so a verb added to the package makes this go red at the same moment the sync check
 * does, instead of one of the two quietly describing an older world.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptBlock } from '@galanov-and-co/issues';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { fixtureContext } from './engine/template-fixture.js';
import { renderTemplate } from './engine/template.js';
import { isAtOrBelowWorkspace, isExactVersion } from './dependencies/catalog-shape.js';
import type { TemplateContext } from './engine/template.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templatePath = path.join(packageRoot, 'templates/root/package.json.eta');
const catalogPath = path.join(packageRoot, 'dependencies/pnpm/pnpm-workspace.yaml');

interface RootManifest {
  scripts: Record<string, string>;
  devDependencies: Record<string, string>;
}

async function renderRootManifest(context: TemplateContext): Promise<RootManifest> {
  const rendered = await renderTemplate(templatePath, context);
  expect(rendered, 'root package.json.eta left an unprocessed Eta tag').not.toContain('<%');
  return JSON.parse(rendered) as RootManifest;
}

/** The context a component-less project renders with — every gate off. */
const ROOT_ONLY_CONTEXT: TemplateContext = {
  ...fixtureContext,
  components: [],
  hasComponentType: { website: false, worker: false, go: false },
};

describe('scaffolded issues:* block — create-mode render', () => {
  it('renders every verb the package writes, with the package’s own command', async () => {
    const manifest = await renderRootManifest(fixtureContext);

    for (const [name, command] of Object.entries(scriptBlock())) {
      expect(manifest.scripts[name], `${name} is missing from the rendered root manifest`).toBe(
        command,
      );
    }
  });

  it('keeps the block in verb-list order', async () => {
    const manifest = await renderRootManifest(fixtureContext);

    const rendered = Object.keys(manifest.scripts).filter((name) => name.startsWith('issues:'));
    expect(rendered).toEqual(Object.keys(scriptBlock()));
  });

  it('is ungated — a project with no components gets the same block', async () => {
    const rootOnly = await renderRootManifest(ROOT_ONLY_CONTEXT);

    // The OpenAPI block IS gated, so this context is a real discriminator: it proves the
    // issues block is not riding on the worker/go flag the way the openapi one does.
    expect(rootOnly.scripts['openapi:codegen']).toBeUndefined();
    expect(
      Object.fromEntries(
        Object.entries(rootOnly.scripts).filter(([name]) => name.startsWith('issues:')),
      ),
    ).toEqual(scriptBlock());
  });

  it('pins the devDependency through the catalog, ungated', async () => {
    const full = await renderRootManifest(fixtureContext);
    const rootOnly = await renderRootManifest(ROOT_ONLY_CONTEXT);

    expect(full.devDependencies['@galanov-and-co/issues']).toBe('catalog:');
    expect(rootOnly.devDependencies['@galanov-and-co/issues']).toBe('catalog:');
  });

  it('resolves that catalog pin against the scaffolded pnpm-workspace.yaml', async () => {
    // `"catalog:"` with no catalog entry fails every scaffold at install time, which is a
    // failure no render assertion above can see.
    const catalog = parseYaml(await readFile(catalogPath, 'utf-8')) as {
      catalog: Record<string, string>;
    };

    const pin = catalog.catalog['@galanov-and-co/issues'];
    expect(pin, '@galanov-and-co/issues has no catalog entry').toBeDefined();
    expect(pinRefusal(pin, await issuesWorkspaceVersion()), 'the catalog pin (tech-stack.md §4)').toBeUndefined();
  });

  // The pin is one exact release at or below the package's version in this checkout, any major: Renovate moves it
  // only after a release publishes.
  it.each([
    ['3.2.1', 'equal to the checkout'],
    ['3.2.0', 'a patch below the checkout'],
    ['2.4.0', 'a major below the checkout'],
  ])('holds %j at a checkout of 3.2.1: %s', (pin) => {
    expect(pinRefusal(pin, '3.2.1')).toBeUndefined();
  });

  it.each<[string | undefined, string]>([
    ['3.2.2', "3.2.2 is above the checkout's 3.2.1"],
    ['4.0.0', "4.0.0 is above the checkout's 3.2.1"],
    ['^3.2.0', '"^3.2.0" is not an exact version'],
    ['~3.2.0', '"~3.2.0" is not an exact version'],
    ['3.2.1 || 2.4.0', '"3.2.1 || 2.4.0" is not an exact version'],
    [undefined, '"" is not an exact version'],
  ])('refuses %j at a checkout of 3.2.1: %s', (pin, why) => {
    expect(pinRefusal(pin, '3.2.1')).toBe(why);
  });
});

/** Why the catalog's `@galanov-and-co/issues` pin fails against the package's workspace version, or `undefined`. */
function pinRefusal(pin: string | undefined, version: string): string | undefined {
  if (!isExactVersion(pin)) return `${JSON.stringify(pin ?? '')} is not an exact version`;
  if (!isAtOrBelowWorkspace(pin, version)) return `${pin} is above the checkout's ${version}`;
  return undefined;
}

async function issuesWorkspaceVersion(): Promise<string> {
  const manifest = path.resolve(packageRoot, '../../packages/issues/package.json');
  return (JSON.parse(await readFile(manifest, 'utf-8')) as { version: string }).version;
}
