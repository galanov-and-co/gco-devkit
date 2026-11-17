import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Component, DatabaseResource, ProjectManifest } from '../src/manifest.js';
import { gooseVersionRule } from '../src/rules/goose-version.js';
import { rules } from '../src/runner.js';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-goose-version-rule-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const API: Component = { type: 'go', name: 'api', path: 'server/api' };
const JOBS: Component = { type: 'go', name: 'jobs', path: 'server/jobs' };
const WEB: Component = { type: 'frontend', name: 'web', path: 'frontend/web' };
const MAIN: DatabaseResource = { type: 'postgres', name: 'main', path: 'server/postgres/main', schemas: ['main'] };
const PIN_FILE = 'server/postgres/main/node_modules/@galanov-and-co/postgres-migrate/goose-version';

function manifest(components: Component[], databases: DatabaseResource[] = [MAIN]): ProjectManifest {
  return {
    name: 'demo',
    spec: {
      org: 'galanov-and-co',
      domain: 'demo.dev',
      i18n: { defaultLocale: 'en', locales: ['en'] },
      components,
      databases,
    },
  };
}

function write(rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

/** A scaffold-shaped go.mod requiring goose at `goose`, inside a require block. */
function goMod(goose: string): string {
  return [
    'module github.com/galanov-and-co/demo/server/api',
    '',
    'go 1.26',
    '',
    'require (',
    '\tgithub.com/jackc/pgx/v5 v5.7.6',
    `\tgithub.com/pressly/goose/v3 ${goose}`,
    ')',
    '',
  ].join('\n');
}

/** postgres-migrate installed in the database package, publishing `pin` when given. */
function installPostgresMigrate(pin?: string): void {
  write('server/postgres/main/node_modules/@galanov-and-co/postgres-migrate/package.json', '{"version":"3.1.0"}');
  if (pin !== undefined) write(PIN_FILE, pin);
}

const run = (m: ProjectManifest) => gooseVersionRule.run(root, m);

describe('goose-version', () => {
  it('is registered', () => {
    expect(rules).toContain(gooseVersionRule);
  });

  it("passes a go.mod requiring the installed postgres-migrate's goose", async () => {
    write('server/api/go.mod', goMod('v3.27.2'));
    installPostgresMigrate('v3.27.2\n');
    expect(await run(manifest([API, WEB]))).toEqual([]);
  });

  it('reads only require lines and blocks, not a goose line in a replace or exclude block', async () => {
    write(
      'server/api/go.mod',
      [
        'module github.com/galanov-and-co/demo/server/api',
        '',
        'go 1.26',
        '',
        'exclude (',
        '\tgithub.com/pressly/goose/v3 v3.26.0',
        ')',
        '',
        'replace (',
        '\tgithub.com/pressly/goose/v3 v3.25.0 => ../goose',
        ')',
        '',
        'require (',
        '\tgithub.com/pressly/goose/v3 v3.27.2',
        ')',
        '',
      ].join('\n'),
    );
    installPostgresMigrate('v3.27.2\n');
    expect(await run(manifest([API]))).toEqual([]);

    write('server/api/go.mod', 'module x\n\ngo 1.26\n\nexclude (\n\tgithub.com/pressly/goose/v3 v3.27.2\n)\n\nrequire (\n\tgithub.com/pressly/goose/v3 v3.29.0\n)\n');
    const results = await run(manifest([API]));
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ file: 'server/api/go.mod', line: 10 });
  });

  it('fails a go.mod whose goose differs from the pin, at its line, naming both versions and the pin file', async () => {
    write('server/api/go.mod', goMod('v3.27.2'));
    write('server/jobs/go.mod', 'module x\n\ngo 1.26\n\nrequire github.com/pressly/goose/v3 v3.29.0 // indirect\n');
    installPostgresMigrate('v3.29.0\n');
    expect(await run(manifest([API, JOBS]))).toEqual([
      {
        resource: 'server/api',
        file: 'server/api/go.mod',
        line: 7,
        message:
          'go.mod requires github.com/pressly/goose/v3 v3.27.2, but the installed @galanov-and-co/postgres-migrate ' +
          `pins goose v3.29.0 (${PIN_FILE}), the goose the migration image builds and the Makefile runs`,
        action:
          'Run "go get github.com/pressly/goose/v3@v3.29.0 && go mod tidy" in server/api, ' +
          'or move @galanov-and-co/postgres-migrate to a release that pins v3.27.2',
      },
    ]);
  });

  it('holds near-miss versions apart', async () => {
    for (const goose of ['v3.27.20', 'v3.27.2-rc.1', 'v3.27.1']) {
      write('server/api/go.mod', goMod(goose));
      installPostgresMigrate('v3.27.2\n');
      const results = await run(manifest([API]));
      expect(results.map((r) => r.line), goose).toEqual([7]);
    }
  });

  it('refuses a database package without postgres-migrate installed, by name', async () => {
    write('server/api/go.mod', goMod('v3.27.2'));
    expect(await run(manifest([API]))).toEqual([
      {
        resource: 'server/postgres/main',
        file: 'server/postgres/main/package.json',
        message:
          '@galanov-and-co/postgres-migrate is not installed in server/postgres/main, so the goose ' +
          'server/api/go.mod requires cannot be checked against the goose it pins',
        action: 'Run pnpm install',
      },
    ]);
  });

  it('warns on an installed postgres-migrate that publishes no goose-version', async () => {
    write('server/api/go.mod', goMod('v3.27.2'));
    installPostgresMigrate();
    const results = await run(manifest([API]));
    expect(results.map((r) => [r.severity, r.message])).toEqual([
      [
        'warn',
        'the installed @galanov-and-co/postgres-migrate publishes no goose-version, so the goose server/api/go.mod requires is unchecked',
      ],
    ]);
  });

  it('refuses a goose-version that is not one version', async () => {
    write('server/api/go.mod', goMod('v3.27.2'));
    installPostgresMigrate('v3.27.2\nv3.29.0\n');
    expect((await run(manifest([API]))).map((r) => [r.file, r.severity])).toEqual([[PIN_FILE, undefined]]);
  });

  it('has nothing to check without a Postgres database or a go.mod requiring goose', async () => {
    write('server/api/go.mod', goMod('v3.27.2'));
    installPostgresMigrate('v3.29.0\n');
    expect(await run(manifest([API], []))).toEqual([]);
    write('server/api/go.mod', 'module x\n\ngo 1.26\n');
    expect(await run(manifest([API]))).toEqual([]);
    expect(await run(manifest([WEB, { ...JOBS, path: 'server/missing' }]))).toEqual([]);
  });
});

/**
 * A consuming project's Renovate must not move go.mod's goose on its own: the rule above would fail the
 * whole gomod group PR. The shared preset disables goose for gomod; devkit re-enables it for the one
 * go.mod that renders every scaffold's goose.
 */
describe("Renovate leaves a project's go.mod goose to this rule", () => {
  const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
  const GOOSE = 'github.com/pressly/goose/v3';
  interface PackageRule {
    matchManagers?: string[];
    matchPackageNames?: string[];
    matchFileNames?: string[];
    enabled?: boolean;
  }
  const rulesOf = (rel: string): PackageRule[] =>
    (JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf-8')) as { packageRules: PackageRule[] }).packageRules;
  const namesGooseForGomod = (r: PackageRule): boolean =>
    r.matchPackageNames?.includes(GOOSE) === true && r.matchManagers?.includes('gomod') === true;

  it('the shared preset disables goose for gomod in every file, and nothing later in it re-enables it', () => {
    const preset = rulesOf('configs/renovate/default.json');
    const at = preset.findIndex((r) => namesGooseForGomod(r) && r.enabled === false);
    expect(at, 'no preset rule disables goose for the gomod manager').toBeGreaterThanOrEqual(0);
    expect(preset[at]!.matchFileNames, 'the preset disable must reach every go.mod').toBeUndefined();
    expect(preset.slice(at + 1).filter((r) => r.matchPackageNames?.includes(GOOSE) && r.enabled === true)).toEqual([]);
  });

  it("devkit re-enables it only in its goose group, for create-gco-app's template go.mod, the pin and the migration program's go.mod", () => {
    const devkit = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'renovate.json'), 'utf-8')) as {
      extends: string[];
      packageRules: (PackageRule & { groupName?: string })[];
    };
    expect(devkit.extends).toContain('local>galanov-and-co/gco-devkit//configs/renovate/default');
    expect(devkit.packageRules.filter((r) => r.matchPackageNames?.includes(GOOSE) && r.enabled === true)).toEqual([
      expect.objectContaining({
        groupName: 'goose',
        matchFileNames: [
          'tools/create-gco-app/dependencies/go/go.mod',
          'tools/postgres-migrate/goose-version',
          'tools/postgres-migrate/go/go.mod',
        ],
      }),
    ]);
  });

  it('the shared preset gives postgres-migrate its own PR, after the npm group rule it must override', () => {
    const preset = rulesOf('configs/renovate/default.json') as (PackageRule & { groupName?: string })[];
    const npmGroup = preset.findIndex((r) => r.groupName === 'npm non-major dependencies');
    const own = preset.findIndex(
      (r) => r.matchPackageNames?.includes('@galanov-and-co/postgres-migrate') === true && r.groupName !== undefined,
    );
    expect(npmGroup, "the preset's npm group rule").toBeGreaterThanOrEqual(0);
    expect(own, 'no preset rule groups postgres-migrate on its own').toBeGreaterThan(npmGroup);
    expect(preset[own]).toMatchObject({ groupName: 'postgres-migrate', matchPackageNames: ['@galanov-and-co/postgres-migrate'] });
  });
});
