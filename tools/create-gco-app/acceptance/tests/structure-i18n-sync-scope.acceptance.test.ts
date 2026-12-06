/**
 * structure — every component syncs its own i18n surfaces alone (decisions.md PD-114).
 *
 * A component's image builds from a context holding no website's or mobile app's manifest (a Worker's holds every
 * Worker's), and a plain `gco-i18n sync` there refuses each absent sibling. So every `i18n:sync` script and every `gco-i18n sync` in a Dockerfile
 * names its component with `--component`, and the name is the one `.gco.spec.json` lists for that path: a name the
 * spec does not list exits 2. So does every script in the component, test files apart, that calls `gco-i18n sync`
 * itself; one that reaches it through `i18n:sync` inherits the script's scope. A Worker syncs only when its spec
 * entry records `"i18n": true`: one without the flag has no `i18n:sync` script, and every `--if-present` call to it
 * is a no-op, and it carries none of the part: no i18n packages, no `I18N_MODE`, no `ASSETS` assets entry and no
 * import of `@galanov-and-co/i18n`. Render-only, on both entry points.
 */

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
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
  i18n?: boolean;
}

async function specComponents(scaffold: GeneratedScaffold): Promise<SpecComponent[]> {
  const spec = JSON.parse(
    await readFile(path.join(scaffold.projectDir, '.gco.spec.json'), 'utf-8'),
  ) as { components: SpecComponent[] };
  return spec.components;
}

/** The packages the i18n part adds to a Worker's `package.json`. */
const I18N_PACKAGES = [
  '@formatjs/intl-datetimeformat',
  '@formatjs/intl-listformat',
  '@formatjs/intl-numberformat',
  '@formatjs/intl-relativetimeformat',
  '@galanov-and-co/i18n',
  '@galanov-and-co/i18n-cli',
];

/** A source line importing the i18n runtime. */
const I18N_IMPORT = /from\s+['"]@galanov-and-co\/i18n(?:\/[^'"]*)?['"]/;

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
  if (component.type === 'worker' && component.i18n !== true) {
    // A Worker without the flag carries no i18n part: nothing syncs, and no script calls the tool directly.
    expect(pkg.scripts['i18n:sync'], `${label}: no i18n:sync without "i18n": true`).toBeUndefined();
    for (const file of await scriptFiles(dir)) {
      const direct = (await readFile(file, 'utf-8')).split('\n').filter((l) => !COMMENT.test(l) && DIRECT_SYNC.test(l));
      expect(direct, `${label}: ${path.relative(dir, file)} calls no gco-i18n sync`).toEqual([]);
    }
    return 0;
  }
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
      // Across the Worker's workspace closure, so a localized host it binds syncs in its image too.
      `RUN pnpm --filter "{./${component.path}}..." run --if-present i18n:sync`,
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

  it('covers a Worker with "i18n": true and one without', async () => {
    const workers = (await Promise.all(scaffolds.map(specComponents))).flat().filter((c) => c.type === 'worker');
    expect(workers.some((c) => c.i18n === true), 'a Worker with "i18n": true').toBe(true);
    expect(workers.some((c) => c.i18n !== true), 'a Worker without "i18n": true').toBe(true);
  });

  it('gives the i18n part, packages, vars, assets and imports, to a Worker with "i18n": true alone', async () => {
    let workers = 0;
    for (const scaffold of scaffolds) {
      for (const worker of (await specComponents(scaffold)).filter((c) => c.type === 'worker')) {
        const label = `${scaffold.scenario.slug} (${scaffold.mode}) ${worker.path}`;
        const localized = scaffold.scenario.components.find((c) => c.name === worker.name)?.localized === true;
        expect(worker.i18n === true, `${label}: "i18n": true as the scenario marks it`).toBe(localized);
        const dir = path.join(scaffold.projectDir, worker.path);
        const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf-8')) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const packages = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
        expect(
          I18N_PACKAGES.filter((name) => packages.includes(name)),
          `${label}: the i18n packages`,
        ).toEqual(localized ? I18N_PACKAGES : []);
        interface I18nKeys {
          vars?: Record<string, unknown>;
          assets?: Record<string, unknown>;
        }
        const wrangler = parseToml(await readFile(path.join(dir, 'wrangler.toml'), 'utf-8')) as I18nKeys & {
          env?: Record<string, I18nKeys>;
        };
        for (const [where, keys] of [
          ['top level', wrangler],
          ['env.staging', wrangler.env?.['staging']],
          ['env.production', wrangler.env?.['production']],
        ] as const) {
          expect(keys?.vars?.['I18N_MODE'] !== undefined, `${label}: I18N_MODE at ${where}`).toBe(localized);
          expect(keys?.assets?.['binding'] === 'ASSETS', `${label}: the ASSETS assets entry at ${where}`).toBe(localized);
        }
        const importers: string[] = [];
        for (const entry of await readdir(path.join(dir, 'src'), { withFileTypes: true, recursive: true })) {
          if (!entry.isFile()) continue;
          const file = path.join(entry.parentPath, entry.name);
          if (I18N_IMPORT.test(await readFile(file, 'utf-8'))) importers.push(path.relative(dir, file));
        }
        expect(importers.length > 0, `${label}: src/ imports @galanov-and-co/i18n (${importers.join(', ')})`).toBe(
          localized,
        );
        workers++;
      }
    }
    // Denominator: the loop is vacuous if no scaffold held a Worker.
    expect(workers).toBeGreaterThanOrEqual(4);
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
