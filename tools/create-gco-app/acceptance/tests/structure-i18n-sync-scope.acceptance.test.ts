/**
 * structure — every component syncs its own i18n surfaces alone (decisions.md PD-114).
 *
 * A component's image builds from a context holding that component alone, and a plain `gco-i18n sync` there
 * refuses each absent web or Worker sibling. So every `i18n:sync` script and every `gco-i18n sync` in a Dockerfile
 * names its component with `--component`, and the name is the one `.gco.spec.json` lists for that path: a name the
 * spec does not list exits 2. So does every script in the component, test files apart, that calls `gco-i18n sync`
 * itself; one that reaches it through `i18n:sync` inherits the script's scope. Render-only, on both entry points.
 */

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaAdd,
  generateViaCreate,
  SCENARIOS,
  type GeneratedScaffold,
} from '../harness/index.js';

/** The component types that carry an `i18n:sync` script. */
const SYNCING = new Set(['website', 'worker', 'mobile']);

interface SpecComponent {
  type: string;
  name: string;
  path: string;
}

async function specComponents(scaffold: GeneratedScaffold): Promise<SpecComponent[]> {
  const spec = JSON.parse(
    await readFile(path.join(scaffold.projectDir, '.gco.spec.json'), 'utf-8'),
  ) as { components: SpecComponent[] };
  return spec.components;
}

/** The component's script files: everything a `node`, `tsx` or shell step can run, outside `node_modules`. */
const SCRIPT_FILE = /\.(?:c|m)?(?:j|t)s$|\.sh$/;

/** A test file: a test runner reads it, no `node`, `tsx` or shell step does, and a sync call in it is a fixture. */
const TEST_FILE = /\.test\.(?:c|m)?(?:j|t)s$/;

/** A line that calls `gco-i18n sync` directly, as a shell word pair or as an argument list. */
const DIRECT_SYNC = /gco-i18n['"]?\s*,?\s*['"]?sync\b/;

/** A line that runs the component's own `i18n:sync` script. */
const VIA_SCRIPT = /['"]i18n:sync['"]/;

/** A comment line, in JavaScript, TypeScript or shell. */
const COMMENT = /^\s*(?:\/\/|\/?\*|#)/;

async function scriptFiles(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    const full = path.join(entry.parentPath, entry.name);
    if (!entry.isFile() || full.split(path.sep).includes('node_modules')) continue;
    if (SCRIPT_FILE.test(entry.name) && !TEST_FILE.test(entry.name)) files.push(full);
  }
  return files;
}

/**
 * Asserts every script file in the component that syncs, test files apart: a direct call names the component, as
 * `--component <name>` or as the argument pair `'--component', '<name>'`. Returns how many it read.
 */
async function assertScriptsScoped(dir: string, name: string, label: string): Promise<number> {
  const argPair = new RegExp(`['"]--component['"],\\s*['"]${name}['"]`);
  let invocations = 0;
  for (const file of await scriptFiles(dir)) {
    const lines = (await readFile(file, 'utf-8')).split('\n').filter((line) => !COMMENT.test(line));
    for (const line of lines) {
      if (DIRECT_SYNC.test(line)) {
        const where = `${label}: ${path.relative(dir, file)}: ${line.trim()}`;
        expect(line.includes(`--component ${name}`) || argPair.test(line), where).toBe(true);
        invocations++;
      } else if (VIA_SCRIPT.test(line)) {
        invocations++;
      }
    }
  }
  return invocations;
}

/** Asserts one component's script, Dockerfile and script files; returns how many sync invocations it read. */
async function assertScoped(scaffold: GeneratedScaffold, component: SpecComponent): Promise<number> {
  const label = `${scaffold.scenario.slug} (${scaffold.mode}) ${component.path}`;
  const dir = path.join(scaffold.projectDir, component.path);
  const root = component.path.split('/').map(() => '..').join('/');
  const scope = `--component ${component.name}`;

  const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf-8')) as {
    scripts: Record<string, string>;
  };
  expect(pkg.scripts['i18n:sync'], `${label}: i18n:sync`).toBe(`gco-i18n sync --root ${root} ${scope}`);
  let invocations = 1 + (await assertScriptsScoped(dir, component.name, label));
  if (component.type === 'worker') {
    // `pnpm build` syncs in `scripts/build.js`, through the scoped script: guard that it still syncs at all.
    const build = await readFile(path.join(dir, 'scripts/build.js'), 'utf-8');
    expect(build, `${label}: scripts/build.js syncs through i18n:sync`).toMatch(/\['run', '--if-present', 'i18n:sync'\]/);
  }

  const dockerfile = path.join(dir, 'Dockerfile');
  if (component.type === 'mobile') {
    expect(existsSync(dockerfile), `${label}: a mobile app builds no image`).toBe(false);
    return invocations;
  }
  const lines = (await readFile(dockerfile, 'utf-8')).split('\n').filter((line) => !line.startsWith('#'));
  const direct = lines.filter((line) => line.includes('gco-i18n sync'));
  for (const line of direct) {
    expect(line, `${label}: Dockerfile sync`).toContain(` ${scope}`);
  }
  // Both images reach sync through the component's scoped script, never by calling the tool directly.
  expect(direct, `${label}: no direct sync`).toEqual([]);
  const viaScript = lines.filter((line) => /\bpnpm (.* )?(run )?(i18n:sync|build)\b/.test(line));
  if (component.type === 'website') {
    expect(lines, `${label}: dev stage sync`).toContain('RUN pnpm i18n:sync');
    expect(viaScript.length, `${label}: dev sync and build`).toBe(2);
  } else {
    expect(viaScript, `${label}: one sync through the script`).toEqual([
      `RUN pnpm --dir ${component.path} run --if-present i18n:sync`,
    ]);
  }
  invocations += direct.length + viaScript.length;
  return invocations;
}

describe('structure — every component syncs its own i18n alone [structure]', () => {
  const scaffolds: GeneratedScaffold[] = [];
  const scenarios = SCENARIOS.filter((s) => s.components.some((c) => SYNCING.has(c.type)));

  beforeAll(async () => {
    for (const scenario of scenarios) {
      scaffolds.push(await generateViaCreate(scenario, { generateLockfile: false }));
      scaffolds.push(await generateViaAdd(scenario, { generateLockfile: false }));
    }
  }, 900_000);

  afterAll(async () => {
    for (const scaffold of scaffolds) await cleanupDir(scaffold.scenarioDir);
  });

  it('covers a website, a Worker and a mobile app, two of each somewhere', () => {
    for (const type of SYNCING) {
      expect(
        scenarios.some((s) => s.components.filter((c) => c.type === type).length >= 2),
        `a scenario with two ${type} components`,
      ).toBe(true);
    }
  });

  it('names each component in its sync script and Dockerfile', async () => {
    let components = 0;
    let invocations = 0;
    for (const scaffold of scaffolds) {
      const listed = (await specComponents(scaffold)).filter((c) => SYNCING.has(c.type));
      expect(listed.length, `${scaffold.scenario.slug} (${scaffold.mode}) spec components`).toBe(
        scaffold.scenario.components.filter((c) => SYNCING.has(c.type)).length,
      );
      for (const component of listed) {
        invocations += await assertScoped(scaffold, component);
        components++;
      }
    }
    // Denominator: the loop is vacuous if the spec lost its components.
    expect(components).toBeGreaterThanOrEqual(scenarios.length * 2);
    expect(invocations).toBeGreaterThan(components);
  });
});
