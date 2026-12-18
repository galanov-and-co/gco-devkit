/**
 * UNIT — `gco-release-upload-artifacts.yml`'s Build and Verify build artifacts steps, EXECUTED
 * (gco-devkit#739). A service that declares `build:release` (an SSR website, which `pnpm mode:ssr`
 * gives it) is released by it, one build per environment; every other service runs `pnpm run build`
 * as before. A dist/ holding one SSR build made without CLOUDFLARE_ENV is refused before upload.
 *
 * The step bodies are read from the workflow and run with `bash -e`, as GitHub runs a `run:` step,
 * with a stub `pnpm` that records its arguments.
 */

import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-release-upload-artifacts.yml');

interface Step {
  name?: string;
  run?: string;
}

function step(name: string): string {
  const workflow = parseYaml(readFileSync(WORKFLOW, 'utf-8')) as { jobs: { upload: { steps: Step[] } } };
  const found = workflow.jobs.upload.steps.find((s) => s.name === name);
  if (found?.run === undefined) throw new Error(`${WORKFLOW}: no "${name}" step`);
  return found.run;
}

let work = '';
beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), 'gco-release-build-'));
});
afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

/** `dist` maps each file under dist/ to its content; a config's is its `targetEnvironment` (undefined: none). */
function run(name: string, scripts: Record<string, string>, dist: Record<string, string | undefined> = {}) {
  const dir = mkdtempSync(path.join(work, 'service-'));
  const bin = path.join(dir, '.bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'pnpm'), `#!/usr/bin/env bash\necho "$*" >> '${dir}/.calls'\n`);
  chmodSync(path.join(bin, 'pnpm'), 0o755);
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'svc', scripts }));
  for (const [file, targetEnvironment] of Object.entries(dist)) {
    mkdirSync(path.dirname(path.join(dir, 'dist', file)), { recursive: true });
    writeFileSync(path.join(dir, 'dist', file), JSON.stringify({ targetEnvironment }));
  }
  let code = 0;
  let out = '';
  try {
    out = execFileSync('bash', ['--noprofile', '--norc', '-e', '-c', step(name)], {
      cwd: dir,
      env: { PATH: `${bin}:${process.env['PATH'] ?? ''}` },
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const e = error as { status?: number; stdout?: string };
    if (typeof e.status !== 'number') throw error;
    code = e.status;
    out = e.stdout ?? '';
  }
  let calls: string[] = [];
  try {
    calls = readFileSync(path.join(dir, '.calls'), 'utf-8').trim().split('\n');
  } catch {
    // no pnpm call
  }
  return { code, out, calls };
}

describe('Build', () => {
  it('a service without build:release runs pnpm run build, as before', () => {
    const r = run('Build', { build: 'astro build', 'build:staging': 'astro build' });
    expect(r.code, r.out).toBe(0);
    expect(r.calls).toEqual(['run build']);
  });

  it('a service with no scripts at all runs pnpm run build', () => {
    const r = run('Build', {});
    expect(r.calls).toEqual(['run build']);
  });

  it('an SSR website runs build:release alone', () => {
    const r = run('Build', { build: 'astro build', 'build:release': 'tsx scripts/build-release.ts' });
    expect(r.code, r.out).toBe(0);
    expect(r.calls).toEqual(['run build:release']);
  });
});

describe('Verify build artifacts', () => {
  it('a static build passes', () => {
    expect(run('Verify build artifacts', {}, { 'index.html': undefined }).code).toBe(0);
  });

  it.each([
    ['at dist/<env>/', { 'staging/server/wrangler.json': 'staging', 'production/server/wrangler.json': 'production' }],
    [
      'under a base',
      { 'staging/main/server/wrangler.json': 'staging', 'production/main/server/wrangler.json': 'production' },
    ],
  ])('an SSR release %s passes', (_label, dist) => {
    const r = run('Verify build artifacts', {}, dist);
    expect(r.code, r.out).toBe(0);
  });

  it.each([['server/wrangler.json'], ['main/server/wrangler.json'], ['staging/main/server/wrangler.json']])(
    'an SSR build made without CLOUDFLARE_ENV at dist/%s is refused, naming build:release',
    (file) => {
      const r = run('Verify build artifacts', {}, { [file]: undefined, 'client/index.html': undefined });
      expect(r.code).toBe(1);
      expect(r.out).toContain(`::error::dist/${file} is an SSR build made without CLOUDFLARE_ENV.`);
      expect(r.out).toContain('build:release');
    },
  );

  it('an empty dist/ still fails as before', () => {
    const r = run('Verify build artifacts', {});
    expect(r.code).toBe(1);
    expect(r.out).toContain('::error::No build artifacts found in dist/');
  });
});

/**
 * A Vite-built website's release: one Build Output per environment (the cf-build-output fixture, the
 * shape `astro build --mode <env>` writes). Each must record its environment as its mode and pass
 * `cf deploy --prebuilt --dry-run`, run from a copy outside the checkout; a stub cf records where and how.
 */
describe('Check each Build Output', () => {
  const FIXTURE = path.join(DEVKIT_ROOT, 'tools/create-gco-app/acceptance/fixtures/cf-build-output');

  function check(layout: Record<string, string>, options: { cf?: boolean; mode?: Record<string, string> } = {}) {
    const dir = mkdtempSync(path.join(work, 'cf-service-'));
    const runnerTemp = mkdtempSync(path.join(work, 'runner-temp-'));
    for (const [env, rel] of Object.entries(layout)) {
      cpSync(path.join(FIXTURE, env), path.join(dir, 'dist', rel), { recursive: true });
      const mode = options.mode?.[env];
      if (mode !== undefined) {
        const file = path.join(dir, 'dist', rel, 'config.json');
        const config = JSON.parse(readFileSync(file, 'utf-8')) as { buildContext: { mode: string } };
        config.buildContext.mode = mode;
        writeFileSync(file, JSON.stringify(config));
      }
    }
    const calls = path.join(work, `cf-calls-${path.basename(dir)}`);
    if (options.cf !== false) {
      mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
      const cf = path.join(dir, 'node_modules', '.bin', 'cf');
      writeFileSync(
        cf,
        `#!/usr/bin/env bash\necho "$PWD|$*|$CF_SEND_TELEMETRY $CLOUDFLARE_DEPENDENCIES_INSTRUMENTATION|$(ls -A "$PWD")|$(ls -A .cloudflare/output/v1 | tr '\\n' ' ')" >> '${calls}'\n`,
      );
      chmodSync(cf, 0o755);
    }
    const workflow = parseYaml(readFileSync(WORKFLOW, 'utf-8')) as {
      jobs: { upload: { steps: (Step & { env?: Record<string, string> })[] } };
    };
    const found = workflow.jobs.upload.steps.find((s) => s.name === 'Check each Build Output');
    let code = 0;
    let out = '';
    try {
      out = execFileSync('bash', ['--noprofile', '--norc', '-e', '-c', found!.run!], {
        cwd: dir,
        env: { PATH: process.env['PATH'] ?? '', RUNNER_TEMP: runnerTemp, ...found!.env },
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      const e = error as { status?: number; stdout?: string };
      if (typeof e.status !== 'number') throw error;
      code = e.status;
      out = e.stdout ?? '';
    }
    let recorded: string[] = [];
    try {
      recorded = readFileSync(calls, 'utf-8').trim().split('\n');
    } catch {
      // no cf call
    }
    return { code, out, recorded, runnerTemp };
  }

  it('dry-runs each environment with the installed cf, from a copy under $RUNNER_TEMP, telemetry off', () => {
    const r = check({ staging: 'staging', production: 'production' });
    expect(r.code, r.out).toBe(0);
    expect(r.recorded).toHaveLength(2);
    for (const line of r.recorded) {
      const [cwd, args, telemetry, top, tree] = line.split('|');
      expect(realpathSync(path.dirname(cwd!))).toBe(realpathSync(r.runnerTemp));
      expect(args).toBe('deploy --prebuilt --dry-run');
      expect(telemetry).toBe('false false');
      expect(top).toBe('.cloudflare');
      expect(tree!.trim().split(' ').sort()).toEqual(['config.json', 'workers']);
    }
    expect(r.out).toContain('Build Outputs checked: 2');
  });

  it('finds a Build Output under a base directory', () => {
    const r = check({ staging: 'staging/main' });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain('Checking dist/staging/main (mode staging)');
  });

  it('refuses a tree built in another mode before any cf call', () => {
    const r = check({ staging: 'staging', production: 'production' }, { mode: { production: 'staging' } });
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      '::error::dist/production/config.json was built in mode staging, not production: build each environment with `astro build --mode production` into dist/production/.',
    );
  });

  it('refuses a Build Output when the package installs no cf', () => {
    const r = check({ staging: 'staging' }, { cf: false });
    expect(r.code).toBe(1);
    expect(r.out).toContain('installs no cf');
  });

  it('a release with no Build Output checks nothing', () => {
    const r = check({});
    expect(r.code, r.out).toBe(0);
    expect(r.recorded).toEqual([]);
    expect(r.out).toContain('Build Outputs checked: 0');
  });
});
