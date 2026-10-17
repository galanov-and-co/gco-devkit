import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gooseVersionRule } from '../src/rules/goose-version.js';
import { rules } from '../src/runner.js';
import type { Component, DatabaseResource, ProjectManifest } from '../src/manifest.js';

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
