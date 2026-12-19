/**
 * UNIT — `deploy-workers/deploy-target.mjs`, EXECUTED: which config a deploy reads, from the layout of the
 * built `dist/`. Every layout it can meet:
 *
 *   no dist/, or a dist/ with no Build Output      static: wrangler.toml with --env
 *   dist/<env>/[<base>/]config.json + Worker      a Build Output release: cf, when built in mode <env>,
 *                                                 restored into a deploy directory outside the checkout
 *   dist/<other>/... only                         refused: the release has no build for <env>
 *   [<...>/]server/wrangler.json under dist/      refused: a Wrangler SSR build, a layout CI no longer deploys
 *
 * and the command line the composite step runs, so its outputs and `::error::` line are what CI sees.
 */

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const SCRIPT = path.join(DEVKIT_ROOT, '.github/actions/deploy-workers/deploy-target.mjs');

interface Target {
  layout: 'static' | 'cf';
  config: string;
}
interface TargetModule {
  deployTarget: (serviceDir: string, environment: string) => Target;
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
 * A service directory whose dist/ holds a Wrangler SSR build's `server/wrangler.json` at each of `builds`, a
 * directory under dist/ ('' = dist/ itself), the layout the Astro adapter wrote before version 15.
 */
function service(name: string, builds?: string[], extra: string[] = []): string {
  const dir = path.join(work, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'wrangler.toml'), 'name = "w"\n');
  if (builds === undefined) return dir;
  mkdirSync(path.join(dir, 'dist'), { recursive: true });
  for (const file of extra) writeFileSync(path.join(dir, 'dist', file), '');
  for (const build of builds) {
    mkdirSync(path.join(dir, 'dist', build, 'server'), { recursive: true });
    writeFileSync(path.join(dir, 'dist', build, 'server', 'wrangler.json'), '{}');
  }
  return dir;
}

const SSR = (build: string) => path.join('dist', build, 'server', 'wrangler.json');

describe('deployTarget', () => {
  it('no dist/: static', () => {
    expect(mod.deployTarget(service('none'), 'staging')).toEqual({ layout: 'static', config: '' });
  });

  it('a static build: static, whatever else dist/ holds', () => {
    const dir = service('static', [], ['index.html']);
    mkdirSync(path.join(dir, 'dist', 'staging', 'main'), { recursive: true });
    expect(mod.deployTarget(dir, 'staging')).toEqual({ layout: 'static', config: '' });
  });

  // The adapter before version 15 wrote one; a release holding one predates the first Build Output release, the
  // oldest SSR release CI deploys.
  it.each([
    ['a release', ['staging', 'production'], 'staging'],
    ['a release built under a base', ['staging/main', 'production/main'], 'production'],
    ['one build in dist/', [''], 'staging'],
    ['one build in dist/<base>/', ['main'], 'staging'],
  ])('a Wrangler SSR build is refused: %s', (label, builds, env) => {
    const dir = service(`retired-${label.replaceAll(' ', '-')}`, builds);
    let message = '';
    try {
      mod.deployTarget(dir, env);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/^dist\/ holds a Wrangler SSR build \(.*\), a layout CI no longer deploys/);
    for (const build of builds) expect(message).toContain(SSR(build));
  });

  it.each(['', '../staging', '.', 'a/b'])('%j is no environment name', (env) => {
    expect(() => mod.deployTarget(service('names', ['staging']), env)).toThrow(/is not an environment name/);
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
    const r = cli(service('cli-static', [], ['index.html']), 'production');
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toBe('layout=static\nconfig=\n');
  });

  it('a refused layout exits 1 with one ::error:: line and no outputs', () => {
    const r = cli(service('cli-retired', ['production']), 'production');
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/^::error::Deploy target: dist\/ holds a Wrangler SSR build/m);
    expect(r.outputs).toBe('');
  });
});

/**
 * The Build Output layout (a Vite-built website deployed by cf): `dist/<env>/[<base>/]` holds the tree
 * `astro build --mode <env>` writes to `.cloudflare/output/v1/`, here the shapes in
 * `fixtures/cf-build-output/<env>/`.
 */
describe('a Build Output release', () => {
  const FIXTURE = path.join(DEVKIT_ROOT, 'tools/create-gco-app/acceptance/fixtures/cf-build-output');
  interface CfModule {
    deployTarget: (serviceDir: string, environment: string) => { layout: string; config: string; worker?: string };
    checkDeployDir: (deployDir: string, checkout?: string) => void;
    restoreBuildOutput: (serviceDir: string, target: { config: string }, deployDir: string, checkout?: string) => string;
    buildOutputs: (serviceDir: string) => string[];
  }
  const cf = mod as unknown as CfModule;

  /** A service whose dist/<into> holds the fixture's `<from>` tree, for each [into, from]. */
  function release(name: string, trees: [string, string][], ssr?: string[]): string {
    const dir = ssr ? service(name, ssr) : service(name);
    for (const [into, from] of trees) {
      cpSync(path.join(FIXTURE, from), path.join(dir, 'dist', into), { recursive: true });
    }
    return dir;
  }

  it.each(['staging', 'production'])('%s: layout cf, its own tree and Worker', (env) => {
    const dir = release(`cf-${env}`, [
      ['staging', 'staging'],
      ['production', 'production'],
    ]);
    expect(cf.deployTarget(dir, env)).toEqual({
      layout: 'cf',
      config: path.join('dist', env),
      worker: `spk-web-${env}`,
    });
  });

  it('a tree under dist/<env>/<base>/ is found', () => {
    const dir = release('cf-based', [['staging/main', 'staging']]);
    expect(cf.deployTarget(dir, 'staging')).toMatchObject({ layout: 'cf', config: path.join('dist', 'staging', 'main') });
  });

  it('a tree built in another mode is refused before any Cloudflare call, naming the build command', () => {
    const dir = release('cf-crossed', [['staging', 'production']]);
    expect(() => cf.deployTarget(dir, 'staging')).toThrow(
      `${path.join('dist', 'staging', 'config.json')} was built in mode "production", not staging: ` +
        'build each environment with `astro build --mode staging` into dist/staging/.',
    );
  });

  it('a tree with no recorded mode is refused', () => {
    const dir = release('cf-no-mode', [['staging', 'staging']]);
    writeFileSync(path.join(dir, 'dist', 'staging', 'config.json'), JSON.stringify({ producer: {} }));
    expect(() => cf.deployTarget(dir, 'staging')).toThrow(/was built in mode \(none recorded\), not staging/);
  });

  it('a Worker config with no name is refused', () => {
    const dir = release('cf-no-name', [['staging', 'staging']]);
    const file = path.join(dir, 'dist', 'staging', 'workers', 'default', 'worker.config.json');
    const config = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
    delete config['name'];
    writeFileSync(file, JSON.stringify(config));
    expect(() => cf.deployTarget(dir, 'staging')).toThrow(/names no Worker/);
  });

  it('two trees, or a tree beside a Wrangler SSR build, under dist/<env>/ are refused', () => {
    const two = release('cf-two', [
      ['staging/main', 'staging'],
      ['staging/admin', 'staging'],
    ]);
    expect(() => cf.deployTarget(two, 'staging')).toThrow(/dist\/staging\/ holds more than one Build Output/);
    const mixed = release('cf-mixed', [['staging/main', 'staging']], ['staging/admin']);
    expect(() => cf.deployTarget(mixed, 'staging')).toThrow(/holds a Wrangler SSR build/);
  });

  it('a release with a tree for another environment only is refused, naming it', () => {
    const dir = release('cf-only-staging', [['staging', 'staging']]);
    expect(() => cf.deployTarget(dir, 'production')).toThrow(
      `the release holds no Build Output for production (dist/production/ has none); it has ${path.join('dist', 'staging')}.`,
    );
  });

  describe('the deploy directory', () => {
    it('holds only the restored tree at .cloudflare/output/v1/', () => {
      const dir = release('cf-restore', [['staging', 'staging']]);
      const deployDir = path.join(work, 'deploy-restore', 'gco-cf-deploy');
      const into = cf.restoreBuildOutput(dir, { config: path.join('dist', 'staging') }, deployDir, dir);
      expect(into).toBe(path.join(deployDir, '.cloudflare', 'output', 'v1'));
      expect(readdirSync(deployDir)).toEqual(['.cloudflare']);
      expect(readdirSync(path.join(deployDir, '.cloudflare'))).toEqual(['output']);
      expect(readFileSync(path.join(into, 'workers', 'default', 'bundle', 'entry.mjs'), 'utf-8')).toBe(
        readFileSync(path.join(FIXTURE, 'staging', 'workers', 'default', 'bundle', 'entry.mjs'), 'utf-8'),
      );
    });

    it('a restore replaces what an earlier one left', () => {
      const dir = release('cf-restore-twice', [['staging', 'staging']]);
      const deployDir = path.join(work, 'deploy-twice', 'gco-cf-deploy');
      cf.restoreBuildOutput(dir, { config: path.join('dist', 'staging') }, deployDir, dir);
      writeFileSync(path.join(deployDir, 'stale'), '');
      cf.restoreBuildOutput(dir, { config: path.join('dist', 'staging') }, deployDir, dir);
      expect(existsSync(path.join(deployDir, 'stale'))).toBe(false);
    });

    it('is refused inside the checkout', () => {
      const dir = release('cf-inside', [['staging', 'staging']]);
      expect(() => cf.checkDeployDir(path.join(dir, 'deploy'), dir)).toThrow(/is inside the checkout/);
      expect(() => cf.checkDeployDir(dir, dir)).toThrow(/is inside the checkout/);
    });

    it.each(['cloudflare.config.ts', 'cloudflare.config.mjs', '.env', '.env.staging', '.dev.vars', 'package.json', 'wrangler.toml', 'wrangler.jsonc'])(
      'is refused when it or a directory above it holds %s',
      (file) => {
        const above = path.join(work, `deploy-above-${file}`);
        mkdirSync(path.join(above, 'temp'), { recursive: true });
        writeFileSync(path.join(above, file), '');
        expect(() => cf.checkDeployDir(path.join(above, 'temp', 'gco-cf-deploy'))).toThrow(
          `${above} holds ${file}, which cf would load`,
        );
        expect(() => cf.checkDeployDir(above)).toThrow(/which cf would load/);
      },
    );

    it('is accepted outside the checkout with no project file above it', () => {
      const runnerTemp = path.join(work, 'runner-temp');
      mkdirSync(runnerTemp, { recursive: true });
      expect(() => cf.checkDeployDir(path.join(runnerTemp, 'gco-cf-deploy'), path.join(work, 'checkout'))).not.toThrow();
    });
  });

  describe('deploy-target.mjs as the composite runs it', () => {
    function cli(dir: string, environment: string, deployDir?: string) {
      const output = path.join(work, `${path.basename(dir)}-output`);
      writeFileSync(output, '');
      const env: NodeJS.ProcessEnv = { ...process.env, ENVIRONMENT: environment, GITHUB_OUTPUT: output, GITHUB_WORKSPACE: dir };
      delete env['DEPLOY_DIR'];
      if (deployDir !== undefined) env['DEPLOY_DIR'] = deployDir;
      try {
        const out = execFileSync('node', [SCRIPT], { cwd: dir, env, encoding: 'utf-8' });
        return { status: 0, out, outputs: readFileSync(output, 'utf-8') };
      } catch (error) {
        const e = error as { status?: number; stdout?: string };
        if (typeof e.status !== 'number') throw error;
        return { status: e.status, out: e.stdout ?? '', outputs: readFileSync(output, 'utf-8') };
      }
    }

    it('writes layout, config, deploy-dir and worker, and restores the tree', () => {
      const dir = release('cli-cf', [['staging', 'staging']]);
      const deployDir = path.join(work, 'cli-runner-temp', 'gco-cf-deploy');
      const r = cli(dir, 'staging', deployDir);
      expect(r.status, r.out).toBe(0);
      expect(r.outputs).toBe(
        `layout=cf\nconfig=${path.join('dist', 'staging')}\ndeploy-dir=${deployDir}\nworker=spk-web-staging\n`,
      );
      expect(existsSync(path.join(deployDir, '.cloudflare', 'output', 'v1', 'config.json'))).toBe(true);
    });

    it('a crossed mode exits 1 with one ::error:: line, no outputs and no deploy directory', () => {
      const dir = release('cli-cf-crossed', [['production', 'staging']]);
      const deployDir = path.join(work, 'cli-crossed-temp', 'gco-cf-deploy');
      const r = cli(dir, 'production', deployDir);
      expect(r.status).toBe(1);
      expect(r.out).toMatch(/^::error::Deploy target: .*was built in mode "staging", not production/m);
      expect(r.outputs).toBe('');
      expect(existsSync(deployDir)).toBe(false);
    });

    it('a cf release with no DEPLOY_DIR exits 1', () => {
      const r = cli(release('cli-cf-no-dir', [['staging', 'staging']]), 'staging');
      expect(r.status).toBe(1);
      expect(r.out).toMatch(/^::error::Deploy target: DEPLOY_DIR is not set\./m);
    });
  });
});
