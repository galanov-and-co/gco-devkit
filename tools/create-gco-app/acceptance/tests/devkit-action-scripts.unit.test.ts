/**
 * UNIT — a step of a composite action is green only when its script did its work.
 *
 * - Each script does the same whatever path it is started by, one with a symlinked folder too: it compares the real
 *   paths of `import.meta.url` and `process.argv[1]`.
 * - Each step that starts one demands the output that script writes last (`require-result.sh`). The script starts a
 *   line of its own for it (`step-output.mjs`): a program the script starts may have left the file with an unfinished
 *   one.
 *
 * The guards that ask Cloudflare or a site run through their steps, by a symlinked path too, beside their other tests:
 * `devkit-class-check`, `devkit-route-guard`, `devkit-deploy-read-back`, `devkit-verify-deployment`,
 * `devkit-deploy-set`.
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { actionSteps, runActionStep } from '../harness/action-step.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const ACTIONS = path.join(DEVKIT_ROOT, '.github/actions');

/** The scripts that run only when started as a program, found by what tells them so. */
const PROGRAMS = readdirSync(ACTIONS, { recursive: true, encoding: 'utf-8' })
  .filter((file) => /\.(mjs|js|ts)$/.test(file))
  .filter((file) => /process\.argv\[1\]|import\.meta\.main/.test(readFileSync(path.join(ACTIONS, file), 'utf-8')))
  .sort();

/** `<action>: <step>` of every step that starts a script of its action, with the scripts it starts. */
const STARTS = /\bnode "\$\{?GITHUB_ACTION_PATH\}?\/([^"]+)"/g;
const STEPS = readdirSync(ACTIONS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap(({ name: action }) =>
    actionSteps(ACTIONS, action).flatMap(({ name = '', run = '' }) => {
      const scripts = [...run.matchAll(STARTS)].map((match) => path.join(action, match[1] ?? ''));
      return scripts.length > 0 ? [{ step: `${action}: ${name}`, action, name, scripts }] : [];
    }),
  );

/** Steps that demand nothing of their script, and why. */
const NOT_DEMANDED: Record<string, string> = {
  'deploy-workers: Leave unchanged routes out of the deploy': 'the deploy then writes the routes the guard compared',
  'expo-adoptable: Report whether a newer Expo SDK is adoptable': 'a notice, not a check',
};

let work: string;
/** A copy of the actions, with what closure.mjs imports beside it, and the same folder through a symlink. */
let copy: string;
let linked: string;

beforeAll(() => {
  work = realpathSync(mkdtempSync(path.join(tmpdir(), 'gco-action-scripts-')));
  copy = path.join(work, 'real', 'actions');
  cpSync(ACTIONS, copy, { recursive: true });
  // closure.mjs runs beside its installed packages; it reads its environment before it uses either.
  for (const [name, source] of Object.entries({
    '@pnpm/lockfile.fs': ['readEnvLockfile', 'readWantedLockfile', 'writeEnvLockfile', 'writeWantedLockfile'],
    yaml: ['parse', 'stringify'],
  })) {
    const dir = path.join(work, 'real', 'node_modules', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, type: 'module', exports: './index.js' }));
    writeFileSync(path.join(dir, 'index.js'), source.map((fn) => `export const ${fn} = undefined;\n`).join(''));
  }
  symlinkSync(path.join(work, 'real'), path.join(work, 'link'));
  linked = path.join(work, 'link', 'actions');
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('a script started through a symlink', () => {
  it('the scripts are found', () => {
    expect(PROGRAMS).toEqual(
      expect.arrayContaining(['deploy-workers/class-guard.mjs', 'deploy-workers/route-guard.mjs', 'deploy/src/deploy.ts']),
    );
    expect(PROGRAMS.length).toBeGreaterThanOrEqual(14);
  });

  it.each(PROGRAMS)('%s does what it does by its real path', (script) => {
    // With no input: each says what it lacks, or what it read, before it asks anything of a network.
    const start = (actions: string) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(actions, script)], {
        cwd: DEVKIT_ROOT,
        env: { PATH: process.env['PATH'] },
        encoding: 'utf-8',
      });
      return { status, stdout, stderr };
    };
    const real = start(copy);
    expect(real.stdout + real.stderr).not.toBe('');
    expect(start(linked)).toEqual(real);
  });
});

describe('a step whose script ends with 0 and did nothing', () => {
  it('the steps are found, and the exceptions are steps', () => {
    const names = STEPS.map(({ step }) => step);
    expect(names).toEqual(
      expect.arrayContaining([
        'check-routes: Check Durable Object classes',
        'check-routes: Check routes',
        'deploy-workers: Check Durable Object classes before the deploy',
        'deploy-workers: Check routes after the deploy',
      ]),
    );
    expect(names).toEqual(expect.arrayContaining(Object.keys(NOT_DEMANDED)));
  });

  const demanded = STEPS.filter(({ step }) => !(step in NOT_DEMANDED)).map((entry) => [entry.step, entry] as const);
  it.each(demanded)('%s: fails', async (_step, { action, name, scripts }) => {
    const silent = mkdtempSync(path.join(work, 'silent-'));
    cpSync(copy, silent, { recursive: true });
    for (const script of scripts) writeFileSync(path.join(silent, script), '');
    const { status, out } = await runActionStep(silent, action, name, { cwd: work });
    expect(out).toMatch(/^::error::/m);
    expect(status).not.toBe(0);
  });
});

describe('require-result.sh', () => {
  it.each([
    ['checked', 'checked=true\n', 0],
    ['checked', 'earlier=1\nchecked=true\nlater=1\n', 0],
    ['routes', 'routes=\n', 0],
    ['outcome|images', 'outcome=succeeded\n', 0],
    ['outcome|images', 'images=[]\n', 0],
    ['checked', '', 1],
    ['checked', 'unchecked=true\n', 1],
    ['checked', 'checked-by=nobody\n', 1],
    ['outcome|images', 'last-outcome=failed\n', 1],
    ['outcome|images', 'outcomes=0\n', 1],
    ['outcome|images', 'old-images=[]\n', 1],
    ['outcome|images', 'images-read=0\n', 1],
  ])('asked for %s, the file %j: exit %i', (output, text, status) => {
    const file = path.join(mkdtempSync(path.join(work, 'result-')), 'output');
    writeFileSync(file, text);
    const env = { PATH: process.env['PATH'], GITHUB_OUTPUT: file };
    const result = spawnSync('bash', [path.join(ACTIONS, 'require-result.sh'), output], { env, encoding: 'utf-8' });
    expect(result.stdout).toMatch(status === 0 ? /^$/ : /^::error::/);
    expect(result.status).toBe(status);
  });
});

/** The other half: the step passes on what the real script writes, started through the symlink. */
describe('a step whose script did its work passes, through a symlink too', () => {
  function folder(files: Record<string, string>): string {
    const dir = mkdtempSync(path.join(work, 'folder-'));
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    return dir;
  }

  it('deploy-environment', async () => {
    const step = (ENVIRONMENT: string) =>
      runActionStep(linked, 'deploy-environment', 'Classify the environment', { cwd: work, env: { ENVIRONMENT } });
    expect(await step('prod')).toMatchObject({ status: 0, outputs: 'class=production\n' });
    expect(await step('prd')).toMatchObject({ status: 1, outputs: '' });
  });

  it('deploy-workers: the layout, and verify-deployment reads the same', async () => {
    const service = folder({ 'dist/index.html': '' });
    const target = await runActionStep(linked, 'deploy-workers', 'Choose the Worker config', {
      cwd: service,
      env: { ENVIRONMENT: 'production' },
    });
    expect(target).toMatchObject({ status: 0, outputs: 'layout=static\nconfig=\n' });
    const verify = await runActionStep(linked, 'verify-deployment', "Choose the probe's tool", {
      cwd: work,
      env: { ENVIRONMENT: 'production', SERVICE_PATH: service },
    });
    expect(verify).toMatchObject({ status: 0, outputs: 'layout=static\n' });
  });

  it('require-override-checker', async () => {
    const step = (version: string) => {
      const manifest = 'node_modules/@galanov-and-co/check-stale-overrides/package.json';
      const env = { GITHUB_WORKSPACE: folder({ [manifest]: JSON.stringify({ version }) }) };
      return runActionStep(linked, 'require-override-checker', 'Check the installed version', { cwd: work, env });
    };
    expect(await step('3.0.2')).toMatchObject({ status: 0, outputs: 'version=3.0.2\n' });
    expect(await step('3.0.1')).toMatchObject({ status: 1, outputs: '' });
  });

  it('release-age-exceptions', async () => {
    const step = (version: string) => {
      const cwd = folder({
        'pnpm-workspace.yaml': `minimumReleaseAge: 10080\nminimumReleaseAgeExclude:\n  - left-pad${version}\n`,
      });
      spawnSync('git', ['init', '-q'], { cwd });
      spawnSync('git', ['add', 'pnpm-workspace.yaml'], { cwd });
      return runActionStep(linked, 'release-age-exceptions', 'Check the release-age exceptions', { cwd });
    };
    expect(await step('@1.3.0')).toMatchObject({ status: 0, outputs: 'checked=true\n' });
    expect(await step('')).toMatchObject({ status: 1, outputs: '' });
  });

  it('pr-issue-reference', async () => {
    const pull = { body: 'Closes #1', labels: [], head: { ref: 'fix/a' }, base: { ref: 'main', repo: { default_branch: 'main' } } };
    const server = createServer((_request, response) => response.end(JSON.stringify(pull)));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const env = {
      PR_NUMBER: '7',
      GITHUB_REPOSITORY: 'example/repository',
      GITHUB_API_URL: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
      GITHUB_TOKEN: 'job-token',
      DEFAULT_BRANCH: 'main',
    };
    const step = () => runActionStep(linked, 'pr-issue-reference', 'Assert the pull request names an issue', { cwd: work, env });
    try {
      expect(await step()).toMatchObject({ status: 0, outputs: 'checked=true\n' });
      pull.body = 'No issue';
      expect(await step()).toMatchObject({ status: 1, outputs: '' });
    } finally {
      server.close();
    }
  });

  it('apply-override-change', async () => {
    const before = 'packages:\n  - .\noverrides:\n  stale: 1.0.0\n  kept: 2.0.0\n';
    const after = before.replace('  stale: 1.0.0\n', '');
    const step = async (artifact: string) => {
      const workspace = folder({ 'pnpm-workspace.yaml': before });
      const env = { ARTIFACT_DIR: folder({ 'pnpm-workspace.yaml': artifact }), GITHUB_WORKSPACE: workspace };
      const result = await runActionStep(linked, 'apply-override-change', 'Apply the artifact', { cwd: work, env });
      return { ...result, now: readFileSync(path.join(workspace, 'pnpm-workspace.yaml'), 'utf-8') };
    };
    expect(await step(after)).toMatchObject({ status: 0, outputs: 'paths=pnpm-workspace.yaml\n', now: after });
    expect(await step(`${after}patchedDependencies: {}\n`)).toMatchObject({ status: 1, outputs: '', now: before });
  });
});
