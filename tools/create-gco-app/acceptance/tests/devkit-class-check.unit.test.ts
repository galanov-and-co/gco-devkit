/**
 * No pull request and no deploy loses a Durable Object class: the host's `check-classes-base.mjs` against the pull
 * request's base, and `deploy-workers`' `class-guard.mjs` against the classes Cloudflare holds. One table of configs
 * runs through both, read by the workspace's real wrangler; Cloudflare is a local server.
 */
import { execFile, execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { linkedActions, runActionStep } from '../harness/action-step.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const GUARD = path.join(DEVKIT_ROOT, '.github/actions/deploy-workers/class-guard.mjs');
const CI_SCRIPT = path.join(
  DEVKIT_ROOT,
  'tools/create-gco-app/templates/components/worker/durable-object/scripts/check-classes-base.mjs',
);
const HOST = 'edge/workers/tenant';

type Read = (configPath: string, env: string) => Record<string, unknown>;
interface Guard {
  runClassGuard: (options: Record<string, unknown>) => Promise<string>;
}

const config = (tables: string) => `name = "host"
main = "src/index.ts"
compatibility_date = "2026-11-17"

[env.staging]
name = "host-staging"

[env.production]
name = "host-production"

${tables}`;
const live = (name: string) => `[exports.${name}]\ntype = "durable-object"\nstorage = "sqlite"\n`;
const gone = (name: string, state: string) => `[exports.${name}]\ntype = "durable-object"\n${state}\n`;

const DELETED = 'state = "deleted"';
const ROOM = live('Room');

/** The base, or the live Worker, holds `held`; the change declares `next`; `lost` is what the failure names. */
const CASES: { name: string; held: string[]; next: string; lost?: string }[] = [
  { name: 'nothing changed', held: ['Room'], next: ROOM },
  { name: 'a new class', held: ['Room'], next: ROOM + live('Hall') },
  { name: 'a tombstone of a class no longer held', held: ['Room'], next: ROOM + gone('Hall', DELETED) },
  { name: 'a config without its exports', held: ['Room'], next: '', lost: 'Room is missing' },
  { name: 'one of two classes dropped', held: ['Hall', 'Room'], next: ROOM, lost: 'Hall is missing' },
  { name: 'a class marked deleted', held: ['Hall', 'Room'], next: ROOM + gone('Hall', DELETED), lost: 'Hall is marked deleted' },
  {
    name: 'a class marked renamed',
    held: ['Room'],
    next: live('Hall') + gone('Room', 'state = "renamed"\nrenamed_to = "Hall"'),
    lost: 'Room is marked renamed',
  },
  {
    name: 'a class marked transferred',
    held: ['Room'],
    next: gone('Room', 'state = "transferred"\ntransferred_to = "other"'),
    lost: 'Room is marked transferred',
  },
];

/** No inherited GitHub or git state, so a run in CI and a local one read the same. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const kept = Object.entries(process.env).filter(([key]) => !/^(GIT_|GITHUB_|CLOUDFLARE_)/.test(key));
  return { ...Object.fromEntries(kept), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...extra };
}

/** Asynchronous: the stand-in Cloudflare answers from this process. */
function run(script: string, cwd: string, extra: Record<string, string>): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [script], { cwd, env: cleanEnv(extra) }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : 1, out: `${stdout}${stderr}` });
    });
  });
}

let work: string;
beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), 'gco-class-check-'));
  mkdirSync(path.join(work, 'node_modules'));
  symlinkSync(
    realpathSync(path.join(DEVKIT_ROOT, 'packages/i18n/node_modules/wrangler')),
    path.join(work, 'node_modules/wrangler'),
  );
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

// Concurrent: each case is a repository and a process of its own.
describe.concurrent('a pull request against its base', () => {
  let count = 0;

  /** A merge commit whose first parent holds `base` and whose second holds `next`; `base` undefined is a new host. */
  function mergeCommit(base: string | undefined, next: string): string {
    const repo = path.join(work, `repo-${(count += 1)}`);
    const host = path.join(repo, HOST);
    mkdirSync(path.join(host, 'scripts'), { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
        cwd: repo,
        env: cleanEnv({}),
        stdio: 'pipe',
      });
    const commit = (toml: string | undefined) => {
      if (toml !== undefined) writeFileSync(path.join(host, 'wrangler.toml'), toml);
      git('add', '--all');
      git('commit', '-q', '--allow-empty', '-m', 'commit');
    };
    git('init', '-q', '-b', 'main');
    copyFileSync(CI_SCRIPT, path.join(host, 'scripts/check-classes-base.mjs'));
    commit(base);
    git('checkout', '-q', '-b', 'pr');
    commit(next);
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '--no-edit', 'pr');
    return host;
  }

  const check = (host: string, extra: Record<string, string> = {}) =>
    run(path.join(host, 'scripts/check-classes-base.mjs'), host, { GITHUB_EVENT_NAME: 'pull_request', ...extra });

  it.for(CASES)('$name', async ({ held, next, lost }, { expect }) => {
    const host = mergeCommit(config(held.map(live).join('\n')), config(next));
    const { code, out } = await check(host);
    expect(out).toContain(lost ?? 'none is lost');
    expect(code, out).toBe(lost === undefined ? 0 : 1);
    if (lost !== undefined) {
      const wanted = await check(host, { CLASS_CHANGE: 'true' });
      expect(wanted.out).toContain('class change declared');
      expect(wanted.code, wanted.out).toBe(0);
    }
  });

  it('a class lost in one environment only', async ({ expect }) => {
    const own = `[env.production.exports.Hall]\ntype = "durable-object"\nstorage = "sqlite"\n`;
    const { code, out } = await check(mergeCommit(config(ROOM), config(ROOM + own)));
    expect(out).toContain('Room is missing (production)');
    expect(code).toBe(1);
  });

  it('a host the base does not have passes, and so does any event but a pull request', async ({ expect }) => {
    expect((await check(mergeCommit(undefined, config(ROOM)))).code).toBe(0);
    expect((await check(mergeCommit(config(ROOM), config('')), { GITHUB_EVENT_NAME: 'push' })).code).toBe(0);
  });
});

describe('a deploy against the classes Cloudflare holds', () => {
  interface Held {
    script: string;
    class: string;
  }
  let server: Server;
  let base: string;
  let held: Held[];
  let accounts: { id: string }[];
  let failing: number | undefined;
  let pageCap: number;
  let counted: boolean;
  let guard: Guard;
  let read: Read;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const answer = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (url.pathname === '/accounts') return answer(200, { success: true, result: accounts });
      if (url.pathname === '/memberships') return answer(200, { success: true, result: [] });
      if (failing !== undefined) return answer(failing, { success: false, errors: [] });
      if (url.pathname !== '/accounts/acct1/workers/durable_objects/namespaces') {
        return answer(403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] });
      }
      const size = Math.min(Number(url.searchParams.get('per_page')), pageCap);
      const start = (Number(url.searchParams.get('page')) - 1) * size;
      if (start > 0 && start >= held.length) return answer(400, { success: false, errors: [] });
      const info = counted ? { result_info: { total_count: held.length } } : {};
      return answer(200, { success: true, result: held.slice(start, start + size), ...info });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    guard = (await import(pathToFileURL(GUARD).href)) as Guard;
    const reader = (await import(pathToFileURL(path.join(path.dirname(GUARD), 'wrangler-reader.mjs')).href)) as {
      loadReader: (dir: string) => Promise<{ read: Read }>;
    };
    read = (await reader.loadReader(work)).read;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
  beforeEach(() => {
    held = [];
    accounts = [{ id: 'acct1' }];
    failing = undefined;
    pageCap = 1000;
    counted = true;
  });

  const holds = (...classes: string[]) => classes.map((name) => ({ script: 'host-production', class: name }));

  function service(next: string): string {
    const dir = mkdtempSync(path.join(work, 'service-'));
    writeFileSync(path.join(dir, 'wrangler.toml'), config(next));
    return dir;
  }

  /** The line the guard prints, or its refusal. */
  async function deploy(next: string, { classChange = false, accountId = 'acct1' } = {}) {
    const resolved = read(path.join(service(next), 'wrangler.toml'), 'production');
    try {
      const api = { fetch, token: 'test-token', base };
      return { passes: true, out: await guard.runClassGuard({ config: resolved, accountId, classChange, api }) };
    } catch (error) {
      return { passes: false, out: String(error) };
    }
  }

  it.each(CASES)('$name', async ({ held: classes, next, lost }) => {
    held = holds(...classes);
    const { passes, out } = await deploy(next);
    expect(out).toContain(lost ?? 'keeps its Durable Object classes');
    expect(passes, out).toBe(lost === undefined);
    if (lost !== undefined) {
      const wanted = await deploy(next, { classChange: true });
      expect(wanted.out).toContain('class change declared');
      expect(wanted.passes, wanted.out).toBe(true);
    }
  });

  it("a first deploy passes, whatever another Worker's classes are", async () => {
    held = [{ script: 'host-staging', class: 'Hall' }];
    const { passes, out } = await deploy(ROOM);
    expect(out).toContain('lists no Durable Object class for host-production');
    expect(passes).toBe(true);
  });

  it.each([
    ['Cloudflare lists no class', undefined],
    ['Cloudflare refuses the token the list', 403],
  ])('when %s, only a class marked deleted, renamed or transferred needs `class-change`', async (_when, status) => {
    failing = status;
    expect((await deploy(ROOM)).passes).toBe(true);
    expect((await deploy('')).passes).toBe(true);
    for (const { next, lost } of CASES.filter((row) => row.lost?.includes('marked'))) {
      const { passes, out } = await deploy(next);
      expect(out).toContain(lost);
      expect(passes).toBe(false);
      expect((await deploy(next, { classChange: true })).passes).toBe(true);
    }
  });

  it('a class on a later page of the list counts, however few entries Cloudflare puts on a page', async () => {
    pageCap = 2;
    held = [...Array.from({ length: 4 }, (_, i) => ({ script: 'other', class: `C${i}` })), ...holds('Room')];
    expect((await deploy('')).out).toContain('Room is missing');
  });

  it.each([true, false])('no page past the last is asked for, with a total count (%s) or without', async (total) => {
    counted = total;
    held = [...Array.from({ length: 1000 }, (_, i) => ({ script: 'other', class: `C${i}` })), ...holds('Room')];
    expect((await deploy('')).out).toContain('Room is missing');
    expect((await deploy(ROOM)).passes).toBe(true);
    held = held.slice(1);
    if (total) expect((await deploy(ROOM)).passes).toBe(true);
  });

  it('a Worker that still lists `migrations` is held to what they add up to', async () => {
    held = holds('Hall', 'Room');
    const steps = '[[migrations]]\ntag = "v1"\nnew_sqlite_classes = ["Lobby", "Room"]\n';
    const renamed = '[[migrations]]\ntag = "v2"\nrenamed_classes = [{ from = "Lobby", to = "Hall" }]\n';
    expect((await deploy(steps + renamed)).passes).toBe(true);
    expect((await deploy(steps)).out).toContain('Hall is missing');
  });

  it('live classes that cannot be read stop the deploy, `class-change` or not', async () => {
    failing = 500;
    const { passes, out } = await deploy(ROOM, { classChange: true });
    expect(out).toContain('reading the Durable Object classes of host-production returned HTTP 500');
    expect(passes).toBe(false);
  });

  it('with no account id it asks for the token\'s only account, and stops when there are several', async () => {
    held = holds('Room');
    expect((await deploy('', { accountId: '' })).out).toContain('Room is missing');
    accounts = [{ id: 'acct1' }, { id: 'acct2' }];
    const several = await deploy(ROOM, { accountId: '' });
    expect(several.out).toContain('the token reaches 2 accounts');
    expect(several.passes).toBe(false);
  });

  it('as the action runs it, a refusal is an ::error:: line and exit 1, and `CLASS_CHANGE` lets it through', async () => {
    held = holds('Room');
    const dir = service('');
    const environment = {
      READER_DIR: work,
      ENVIRONMENT: 'production',
      CLOUDFLARE_API_TOKEN: 'test-token',
      CLOUDFLARE_ACCOUNT_ID: 'acct1',
      CLOUDFLARE_API_BASE_URL: base,
    };
    const { code, out } = await run(GUARD, dir, { ...environment, CLASS_CHANGE: 'false' });
    expect(out).toMatch(/^::error::Class guard: host-production: Room is missing from the config/m);
    expect(code).toBe(1);
    expect((await run(GUARD, dir, { ...environment, CLASS_CHANGE: 'true' })).code).toBe(0);
  });

  it.each([
    ['check-routes', 'Check Durable Object classes'],
    ['deploy-workers', 'Check Durable Object classes before the deploy'],
  ])('the step of %s, by a symlinked path: a lost class fails it, a kept one passes it', async (action, step) => {
    held = holds('Room');
    const actions = linkedActions(work);
    const guardStep = (next: string) =>
      runActionStep(actions, action, step, {
        cwd: service(next),
        env: {
          READER_DIR: work,
          ENVIRONMENT: 'production',
          CLASS_CHANGE: 'false',
          CLOUDFLARE_API_TOKEN: 'test-token',
          CLOUDFLARE_ACCOUNT_ID: 'acct1',
          CLOUDFLARE_API_BASE_URL: base,
        },
      });
    const lost = await guardStep('');
    expect(lost.out).toMatch(/^::error::Class guard: host-production: Room is missing from the config/m);
    expect(lost).toMatchObject({ status: 1, outputs: '' });
    const kept = await guardStep(ROOM);
    expect(kept.out).toContain('host-production keeps its Durable Object classes: Room.');
    expect(kept).toMatchObject({ status: 0, outputs: 'checked=true\n' });
  });

  it('the action runs it before anything uploads, with `class-change` off by default', () => {
    const action = parseYaml(readFileSync(path.join(path.dirname(GUARD), 'action.yml'), 'utf-8')) as {
      inputs: Record<string, { default?: string }>;
      runs: { steps: { name: string; run?: string; env?: Record<string, string> }[] };
    };
    expect(action.inputs['class-change']?.default).toBe('false');
    const steps = action.runs.steps;
    const guard = steps.findIndex((step) => step.run?.includes('class-guard.mjs'));
    expect(steps[guard]?.env?.['CLASS_CHANGE']).toBe('${{ inputs.class-change }}');
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(steps.findIndex((step) => step.name.startsWith('Deploy to')));
  });
});
