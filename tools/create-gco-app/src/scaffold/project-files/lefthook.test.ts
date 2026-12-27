/**
 * The `-test-unit` pre-commit hook runs only the tests related to the staged files,
 * plus the architecture test (gco-devkit#240). Each row pins the hook `updateLefthook`
 * writes to the script the same component's `package.json` template renders:
 * - the hook passes `{staged_files}`, and the script it names exists;
 * - the script scopes the run to those files and uses the same config as `test:unit`;
 * - it keeps `i18n:sync` and drops coverage;
 * - it names an architecture test the template ships.
 *
 * No devkit workflow runs a scaffolded project's hooks, so this test is the gate on a
 * hook naming a script the template does not ship.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as yaml from 'yaml';
import { renderTemplate } from '../../engine/template.js';
import { fixtureContext } from '../../engine/template-fixture.js';
import type { Component } from '../../engine/template.js';
import { componentTemplateFiles } from '../layers.js';
import { updateLefthook } from './lefthook.js';


interface Row {
  component: Component;
  /** The runner invocation that limits the run to the files passed to it. */
  related: string;
  /** The architecture test, component-relative, which no staged file is related to. */
  architecture: string;
}

const ROWS: readonly Row[] = [
  {
    component: { name: 'main', type: 'website', path: 'website/main' },
    related: 'vitest related --run',
    architecture: 'src/architecture.unit.test.ts',
  },
  {
    component: { name: 'api', type: 'worker', path: 'edge/workers/api' },
    related: 'vitest related --run',
    architecture: 'tests/architecture.unit.test.ts',
  },
  {
    component: { name: 'app', type: 'mobile', path: 'mobile/app' },
    related: 'jest',
    architecture: 'tests/architecture.unit.test.ts',
  },
];

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function hooks(component: Component): Promise<Record<string, { glob: string; run: string }>> {
  const root = await mkdtemp(path.join(tmpdir(), 'cga-lefthook-'));
  roots.push(root);
  await updateLefthook(root, component, {
    hadWorkerOrGoBefore: false,
    bringsLibrary: false,
    hasComponentType: { website: component.type === 'website', worker: component.type === 'worker', go: false },
  });
  const doc = yaml.parse(await readFile(path.join(root, 'lefthook.yml'), 'utf-8')) as {
    'pre-commit': { commands: Record<string, { glob: string; run: string }> };
  };
  return doc['pre-commit'].commands;
}

async function unitHookRun(component: Component): Promise<string> {
  return (await hooks(component))[`${component.name}-test-unit`]!.run;
}

async function scripts(component: Component): Promise<Record<string, string>> {
  const template = (await componentTemplateFiles(component.type)).get('package.json.eta')!;
  const rendered = await renderTemplate(template, {
    ...fixtureContext,
    componentName: component.name,
    componentPath: component.path,
  });
  return (JSON.parse(rendered) as { scripts: Record<string, string> }).scripts;
}

const configOf = (script: string): string | undefined => /--config (\S+)/.exec(script)?.[1];

describe.each(ROWS)('$component.type -test-unit hook', ({ component, related, architecture }) => {
  it('passes the staged files to a related-tests script the template ships', async () => {
    const run = await unitHookRun(component);
    const match = /^pnpm (\S+) \{staged_files\}$/.exec(run);
    expect(match, `the hook must end in {staged_files}: ${run}`).not.toBeNull();

    const all = await scripts(component);
    const script = all[match![1]!];
    expect(script, `${match![1]!} is missing from the ${component.type} package.json template`).toBeDefined();
    expect(script).toMatch(/^pnpm (run )?(--if-present )?i18n:sync && /);
    expect(script).toContain(related);
    if (related === 'jest') expect(script).toContain('--findRelatedTests');
    expect(script).not.toContain('--coverage');
    expect(configOf(script!)).toBeDefined();
    expect(configOf(script!)).toBe(configOf(all['test:unit']!));
  });

  it('runs the architecture test the template ships on every commit', async () => {
    const script = (await scripts(component))['test:unit:related']!;
    // pnpm appends the staged files after the script, so the architecture test must
    // be the script's last argument for the runner to read both as related paths.
    expect(script.endsWith(` ${architecture}`), script).toBe(true);
    const files = await componentTemplateFiles(component.type);
    expect(files.has(architecture) || files.has(`${architecture}.eta`), `${architecture} is not in the template`).toBe(true);
  });
});

// `format:check` and `lint:code` read the whole website, so a mistake in `scripts/` or a config file must stop the
// commit, not only CI. lefthook's `*` crosses `/`, and `/**/` would skip the files at the website's root.
it("the website's format and code hooks cover all of it, not only src/", async () => {
  const website = await hooks(ROWS[0]!.component);
  expect(website['main-format']!.glob).toBe('website/main/*.{js,ts,astro,svelte,css,json}');
  expect(website['main-lint-code']!.glob).toBe('website/main/*.{js,ts,astro,svelte}');
});
