/**
 * UNIT — `deploy-workers/deploy-target.mjs`, EXECUTED: which wrangler config a deploy reads, from the
 * layout of the built `dist/` (gco-devkit#739). Every layout it can meet:
 *
 *   no dist/, or a dist/ with no wrangler.json    static: wrangler.toml with --env
 *   dist/<env>/[<base>/]server/wrangler.json      an SSR release: that file with --config alone, when the
 *                                                 adapter built it for <env> (`targetEnvironment`)
 *   a config with no targetEnvironment            refused: an SSR build made without CLOUDFLARE_ENV
 *   dist/<other>/... only                         refused: the release has no build for <env>
 *
 * and the command line the composite step runs, so its outputs and `::error::` line are what CI sees.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const SCRIPT = path.join(DEVKIT_ROOT, '.github/actions/deploy-workers/deploy-target.mjs');

interface Target {
  layout: 'static' | 'ssr';
  config: string;
}
interface TargetModule {
  deployTarget: (serviceDir: string, environment: string) => Target;
  wranglerTarget: (target: Target, environment: string) => string[];
  readerEnvironment: (target: Target, environment: string) => string | undefined;
}
const mod = (await import(pathToFileURL(SCRIPT).href)) as TargetModule;

let work = '';
beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), 'gco-deploy-target-'));
});
afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

/**
 * A service directory whose dist/ holds a `server/wrangler.json` at each of `builds`, keyed by its directory
 * under dist/ ('' = dist/ itself) with the `targetEnvironment` the adapter recorded (undefined: none).
 */
function service(name: string, builds?: Record<string, string | undefined>, extra: string[] = []): string {
  const dir = path.join(work, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'wrangler.toml'), 'name = "w"\n');
  if (builds === undefined) return dir;
  mkdirSync(path.join(dir, 'dist'), { recursive: true });
  for (const file of extra) writeFileSync(path.join(dir, 'dist', file), '');
  for (const [build, targetEnvironment] of Object.entries(builds)) {
    mkdirSync(path.join(dir, 'dist', build, 'server'), { recursive: true });
    writeFileSync(path.join(dir, 'dist', build, 'server', 'wrangler.json'), JSON.stringify({ targetEnvironment }));
  }
  return dir;
}

const SSR = (build: string) => path.join('dist', build, 'server', 'wrangler.json');
const RELEASE = { staging: 'staging', production: 'production' };
/** A website built under a base, `main` (one of several in a repository). */
const BASED_RELEASE = { 'staging/main': 'staging', 'production/main': 'production' };

describe('deployTarget', () => {
  it('no dist/: static', () => {
    expect(mod.deployTarget(service('none'), 'staging')).toEqual({ layout: 'static', config: '' });
  });

  it('a static build: static, whatever else dist/ holds', () => {
    const dir = service('static', {}, ['index.html']);
    mkdirSync(path.join(dir, 'dist', 'staging', 'main'), { recursive: true });
    expect(mod.deployTarget(dir, 'staging')).toEqual({ layout: 'static', config: '' });
  });

  it.each(['staging', 'production'])('an SSR release: %s reads its own build', (env) => {
    expect(mod.deployTarget(service(`release-${env}`, RELEASE), env)).toEqual({ layout: 'ssr', config: SSR(env) });
  });

  it.each(['staging', 'production'])('an SSR release built under a base: %s reads dist/<env>/<base>/', (env) => {
    expect(mod.deployTarget(service(`based-${env}`, BASED_RELEASE), env)).toEqual({
      layout: 'ssr',
      config: SSR(`${env}/main`),
    });
  });

  it.each([
    ['dist/', { '': undefined }],
    ['dist/<base>/', { main: undefined }],
  ])('one SSR build made without CLOUDFLARE_ENV in %s is refused, naming build:release', (_label, builds) => {
    expect(() => mod.deployTarget(service(`single-${Object.keys(builds)[0]}`, builds), 'staging')).toThrow(
      /an SSR build made without CLOUDFLARE_ENV.*build:release/,
    );
  });

  it("a build under dist/<env>/ the adapter built for another environment is refused", () => {
    expect(() => mod.deployTarget(service('crossed', { staging: 'production' }), 'staging')).toThrow(
      `${SSR('staging')} was built for "production", not staging`,
    );
    expect(() => mod.deployTarget(service('unbuilt', { production: undefined }), 'production')).toThrow(
      `${SSR('production')} was built for no environment (no CLOUDFLARE_ENV), not production`,
    );
  });

  it('two configs under dist/<env>/ are refused', () => {
    expect(() =>
      mod.deployTarget(service('two', { 'staging/main': 'staging', 'staging/admin': 'staging' }), 'staging'),
    ).toThrow(`dist/staging/ holds more than one Worker config: ${SSR('staging/admin')}, ${SSR('staging/main')}.`);
  });

  it('a release with no build for the environment is refused, naming what it has', () => {
    expect(() => mod.deployTarget(service('only-staging', { staging: 'staging' }), 'production')).toThrow(
      `the release holds no SSR build for production (dist/production/ has none); it has ${SSR('staging')}.`,
    );
  });

  it.each(['', '../staging', '.', 'a/b'])('%j is no environment name', (env) => {
    expect(() => mod.deployTarget(service('names', RELEASE), env)).toThrow(/is not an environment name/);
  });
});

describe('wranglerTarget and readerEnvironment', () => {
  it('static: --env, read for the environment', () => {
    const target: Target = { layout: 'static', config: '' };
    expect(mod.wranglerTarget(target, 'staging')).toEqual(['--env', 'staging']);
    expect(mod.readerEnvironment(target, 'staging')).toBe('staging');
  });

  // --env on the flattened file names the Worker <name>-<env>-<env> (wrangler 4.164.0).
  it('SSR: --config alone, read with no environment', () => {
    const target: Target = { layout: 'ssr', config: SSR('staging') };
    expect(mod.wranglerTarget(target, 'staging')).toEqual(['--config', SSR('staging')]);
    expect(mod.readerEnvironment(target, 'staging')).toBeUndefined();
  });
});

describe('deploy-target.mjs as the composite runs it', () => {
  function cli(dir: string, environment: string) {
    const output = path.join(dir, 'github-output');
    writeFileSync(output, '');
    try {
      const out = execFileSync('node', [SCRIPT], {
        cwd: dir,
        env: { ...process.env, ENVIRONMENT: environment, GITHUB_OUTPUT: output },
        encoding: 'utf-8',
      });
      return { status: 0, out, outputs: readFileSync(output, 'utf-8') };
    } catch (error) {
      const e = error as { status?: number; stdout?: string };
      if (typeof e.status !== 'number') throw error;
      return { status: e.status, out: e.stdout ?? '', outputs: readFileSync(output, 'utf-8') };
    }
  }

  it('static: layout=static and an empty config', () => {
    const r = cli(service('cli-static', {}, ['index.html']), 'production');
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toBe('layout=static\nconfig=\n');
  });

  it('SSR: layout=ssr and the config path', () => {
    const r = cli(service('cli-ssr', RELEASE), 'production');
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toBe(`layout=ssr\nconfig=${SSR('production')}\n`);
  });

  it('a refused layout exits 1 with one ::error:: line and no outputs', () => {
    const r = cli(service('cli-single', { '': undefined }), 'staging');
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/^::error::Deploy target: dist\/ holds an SSR build made without CLOUDFLARE_ENV/m);
    expect(r.outputs).toBe('');
  });
});
