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
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import * as yaml from 'yaml';
import { renderTemplate } from '../../engine/template.js';
import { fixtureContext } from '../../engine/template-fixture.js';
import type { Component } from '../../engine/template.js';
import { updateLefthook } from './lefthook.js';

const TEMPLATES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../templates');

interface Row {
  component: Component;
  /** The runner invocation that limits the run to the files passed to it. */
  related: string;
  /** The architecture test, component-relative, which no staged file is related to. */
  architecture: string;
}

const ROWS: readonly Row[] = [
  {
    component: { name: 'main', type: 'frontend', path: 'frontend/main' },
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

async function unitHookRun(component: Component): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'cga-lefthook-'));
  roots.push(root);
  await updateLefthook(root, component, {
    hadWorkerOrGoBefore: false,
    hasComponentType: { frontend: component.type === 'frontend', worker: component.type === 'worker', go: false },
  });
  const doc = yaml.parse(await readFile(path.join(root, 'lefthook.yml'), 'utf-8')) as {
    'pre-commit': { commands: Record<string, { run: string }> };
  };
  return doc['pre-commit'].commands[`${component.name}-test-unit`]!.run;
}

async function scripts(component: Component): Promise<Record<string, string>> {
  const rendered = await renderTemplate(path.join(TEMPLATES_DIR, 'components', component.type, 'package.json.eta'), {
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
    expect(script).toMatch(/^pnpm (run )?i18n:sync && /);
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
    const source = path.join(TEMPLATES_DIR, 'components', component.type, architecture);
    expect(existsSync(source) || existsSync(`${source}.eta`), `${source} is not in the template`).toBe(true);
  });
});
