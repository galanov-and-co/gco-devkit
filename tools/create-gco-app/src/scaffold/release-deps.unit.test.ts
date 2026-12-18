/**
 * `scripts/release-deps.mjs`, the scaffold's per-package dependency pin, run as a project runs it: copied
 * into a project's `scripts/` and started with node, against a lockfile written here.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

const TEMPLATES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../templates');
const SCRIPT = path.join(TEMPLATES, 'root/scripts/release-deps.mjs');

const CONFIG = {
  packages: {
    'edge/workers/api': { 'release-type': 'node', component: 'worker-api' },
    'website/web': { 'release-type': 'node', component: 'website-web' },
    'server/api': { 'release-type': 'go', component: 'go-api' },
  },
};

interface Versions {
  hono: string;
  drizzle: string;
  astro: string;
  vitest: string;
  svelte: string;
}

const BASE: Versions = {
  hono: '5.0.3',
  drizzle: '0.45.4',
  astro: '6.1.0',
  vitest: '5.1.2',
  svelte: '5.59.2',
};

/** A pnpm 11+ lockfile: the package manager's document, then the project's, in the block style pnpm writes. */
function lockfile(v: Partial<Versions> = {}): string {
  const { hono, drizzle, astro, vitest, svelte } = { ...BASE, ...v };
  return `---
lockfileVersion: '9.0'

importers:

  .:
    packageManagerDependencies:
      pnpm:
        specifier: 12.27.0
        version: 12.27.0

snapshots:

  pnpm@12.27.0: {}
---
lockfileVersion: '9.0'

importers:

  .: {}

  database/d1/main:
    dependencies:
      drizzle-orm:
        specifier: 'catalog:'
        version: ${drizzle}
    devDependencies:
      wrangler:
        specifier: 'catalog:'
        version: 4.171.0

  edge/workers/api:
    dependencies:
      '@galanov-and-co/iam':
        specifier: 'catalog:'
        version: 3.4.0(hono@${hono})
      hono:
        specifier: 'catalog:'
        version: ${hono}
      string-width-cjs:
        specifier: npm:string-width@4.2.3
        version: string-width@4.2.3
    devDependencies:
      '@d1/main':
        specifier: workspace:*
        version: link:../../../database/d1/main
      vitest:
        specifier: 'catalog:'
        version: ${vitest}

  website/web:
    dependencies:
      astro:
        specifier: 'catalog:'
        version: ${astro}
    optionalDependencies:
      sharp:
        specifier: 'catalog:'
        version: 0.34.5
    devDependencies:
      svelte:
        specifier: 'catalog:'
        version: ${svelte}

packages:

  hono@${hono}:
    resolution: {integrity: sha512-x}

snapshots:

  '@galanov-and-co/iam@3.4.0(hono@${hono})':
    dependencies:
      hono: ${hono}
      zod: 4.6.7

  astro@${astro}:
    dependencies:
      kleur: 4.1.5
    optionalDependencies:
      sharp: 0.34.5

  drizzle-orm@${drizzle}: {}

  hono@${hono}: {}

  kleur@4.1.5: {}

  sharp@0.34.5: {}

  string-width@4.2.3: {}

  svelte@${svelte}: {}

  vitest@${vitest}:
    dependencies:
      tinypool: 2.0.0

  tinypool@2.0.0: {}

  wrangler@4.171.0: {}

  zod@4.6.7: {}
`;
}

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A project holding the script, the release config and `lock` as its lockfile. */
function project(lock: string | undefined, config: object = CONFIG): string {
  const root = mkdtempSync(path.join(tmpdir(), 'release-deps-'));
  dirs.push(root);
  mkdirSync(path.join(root, 'scripts'));
  cpSync(SCRIPT, path.join(root, 'scripts', 'release-deps.mjs'));
  mkdirSync(path.join(root, '.github'));
  writeFileSync(path.join(root, '.github', 'release-please-config.json'), JSON.stringify(config));
  for (const dir of Object.keys((config as typeof CONFIG).packages))
    mkdirSync(path.join(root, dir), { recursive: true });
  if (lock !== undefined) writeFileSync(path.join(root, 'pnpm-lock.yaml'), lock);
  return root;
}

function run(
  root: string,
  ...args: string[]
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ['scripts/release-deps.mjs', ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** The pin's dependency lines, without its comment header. */
function pinLines(root: string, dir: string): string[] {
  return readFileSync(path.join(root, dir, 'release-deps.txt'), 'utf8')
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith('#'));
}

describe('scripts/release-deps.mjs', () => {
  it("writes each released node package's closure from every section, following workspace packages and aliases", () => {
    const root = project(lockfile());
    expect(run(root).status).toBe(0);
    expect(pinLines(root, 'edge/workers/api')).toEqual([
      '@d1/main@link:database/d1/main',
      '@galanov-and-co/iam@3.4.0(hono@5.0.3)',
      'drizzle-orm@0.45.4',
      'hono@5.0.3',
      'string-width@4.2.3',
      'tinypool@2.0.0',
      'vitest@5.1.2',
      'wrangler@4.171.0',
      'zod@4.6.7',
    ]);
    expect(pinLines(root, 'website/web')).toEqual([
      'astro@6.1.0',
      'kleur@4.1.5',
      'sharp@0.34.5',
      'svelte@5.59.2',
    ]);
    // A go package gets no pin.
    expect(() => readFileSync(path.join(root, 'server/api/release-deps.txt'))).toThrow();
    expect(run(root, '--check')).toMatchObject({
      status: 0,
      stdout: 'release-deps: 2 release-deps.txt current\n',
    });
  });

  it("fails --check, naming the file and the fix, once a catalog update moves a package's closure", () => {
    const root = project(lockfile());
    run(root);
    writeFileSync(path.join(root, 'pnpm-lock.yaml'), lockfile({ hono: '5.0.4' }));
    const check = run(root, '--check');
    expect(check.status).toBe(1);
    expect(check.stderr).toBe(
      'release-deps: edge/workers/api/release-deps.txt is stale\n' +
        'release-deps: run `node scripts/release-deps.mjs` and commit what it writes\n',
    );
    expect(run(root).stdout).toBe('release-deps: wrote edge/workers/api/release-deps.txt\n');
    expect(pinLines(root, 'edge/workers/api')).toContain('hono@5.0.4');
    expect(run(root, '--check').status).toBe(0);
  });

  it("moves with a devDependency the bundle takes in, and with a workspace package's dependency, alone", () => {
    const root = project(lockfile());
    run(root);
    // Svelte, declared as a devDependency, is compiled into the website's bundle.
    writeFileSync(path.join(root, 'pnpm-lock.yaml'), lockfile({ svelte: '5.59.3' }));
    expect(run(root, '--check').stderr).toBe(
      'release-deps: website/web/release-deps.txt is stale\n' +
        'release-deps: run `node scripts/release-deps.mjs` and commit what it writes\n',
    );
    run(root);
    writeFileSync(
      path.join(root, 'pnpm-lock.yaml'),
      lockfile({ svelte: '5.59.3', drizzle: '0.45.5' }),
    );
    expect(run(root, '--check').stderr).toBe(
      'release-deps: edge/workers/api/release-deps.txt is stale\n' +
        'release-deps: run `node scripts/release-deps.mjs` and commit what it writes\n',
    );
  });

  it('pins a checkout outside the repository, linked in place of a published package, without following it', () => {
    const local = (lock: string) =>
      lock
        .replace(
          'version: 3.4.0(hono@5.0.3)\n      hono:',
          'version: link:../../../../gco-devkit/packages/iam\n      hono:',
        )
        .replace(
          "devDependencies:\n      '@d1/main':",
          "devDependencies:\n      '@galanov-and-co/eslint-config':\n        specifier: 'catalog:'\n        version: link:../../../../gco-devkit/configs/eslint\n      '@d1/main':",
        );
    const root = project(local(lockfile()));
    expect(run(root).status).toBe(0);
    expect(pinLines(root, 'edge/workers/api')).toEqual([
      '@d1/main@link:database/d1/main',
      '@galanov-and-co/eslint-config@link:../gco-devkit/configs/eslint',
      '@galanov-and-co/iam@link:../gco-devkit/packages/iam',
      'drizzle-orm@0.45.4',
      'hono@5.0.3',
      'string-width@4.2.3',
      'tinypool@2.0.0',
      'vitest@5.1.2',
      'wrangler@4.171.0',
    ]);
  });

  it('names a missing pin', () => {
    const root = project(lockfile());
    const check = run(root, '--check');
    expect(check.status).toBe(1);
    expect(check.stderr).toContain('edge/workers/api/release-deps.txt is missing');
    expect(check.stderr).toContain('website/web/release-deps.txt is missing');
  });

  it('refuses what it cannot pin, writing nothing', () => {
    const cases: [string | undefined, string][] = [
      [undefined, 'release-deps: pnpm-lock.yaml is missing: run pnpm install\n'],
      [
        lockfile().replace('\n  website/web:\n', '\n  website/other:\n'),
        'release-deps: pnpm-lock.yaml has no importer website/web: run pnpm install\n',
      ],
      [
        lockfile().replace(
          'version: link:../../../database/d1/main',
          'version: link:../../../database/d1/gone',
        ),
        "release-deps: edge/workers/api's @d1/main links to database/d1/gone, which pnpm-lock.yaml has no importer for\n",
      ],
      [
        lockfile().replace('version: 0.34.5\n', 'version: file:vendor/sharp\n'),
        'release-deps: sharp resolves to file:vendor/sharp: no lockfile line pins its code\n',
      ],
      [
        lockfile().replace('\n  kleur@4.1.5: {}\n', '\n'),
        'release-deps: pnpm-lock.yaml has no snapshot kleur@4.1.5\n',
      ],
    ];
    for (const [lock, message] of cases) {
      const root = project(lock);
      expect(run(root)).toMatchObject({ status: 1, stdout: '', stderr: message });
      expect(run(root, '--check')).toMatchObject({ status: 1, stderr: message });
    }
  });

  it('pins nothing, and needs no lockfile, when release-please releases no node package', () => {
    const root = project(undefined, {
      packages: { 'server/api': { 'release-type': 'go', component: 'go-api' } },
    });
    expect(run(root, '--check')).toMatchObject({
      status: 0,
      stdout: 'release-deps: 0 release-deps.txt current\n',
    });
  });

  it("is a postUpgradeTasks command the scaffold's Renovate workflow allows", () => {
    const config = JSON.parse(readFileSync(path.join(TEMPLATES, 'root/renovate.json'), 'utf8')) as {
      postUpgradeTasks: { commands: string[] };
    };
    const workflow = parseYaml(
      readFileSync(path.join(TEMPLATES, '.github/workflows/common/renovate.yml'), 'utf8'),
    ) as { jobs: Record<string, { steps: { env?: { RENOVATE_ALLOWED_COMMANDS?: string } }[] }> };
    const allowed = Object.values(workflow.jobs)
      .flatMap((job) => job.steps)
      .flatMap((step) => {
        const value = step.env?.RENOVATE_ALLOWED_COMMANDS;
        return value === undefined ? [] : (JSON.parse(value) as string[]);
      })
      .map((pattern) => new RegExp(pattern));
    expect(config.postUpgradeTasks.commands).not.toHaveLength(0);
    for (const command of config.postUpgradeTasks.commands) {
      expect(
        allowed.some((pattern) => pattern.test(command)),
        `${command} matches a RENOVATE_ALLOWED_COMMANDS pattern`,
      ).toBe(true);
    }
  });
});
