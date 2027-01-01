/**
 * UNIT — the `verify-deployment` composite, EXECUTED.
 *
 * `.github/actions/verify-deployment/verify.mjs` runs against a local HTTP server. The www
 * check's `https://www.<host>/…` request is rewritten onto that server by an injected
 * `fetch`. The version probe's `wrangler tail` is a stub node process that prints a JSON event
 * for every marked request the server received once it is connected, which is what a real
 * tail filtered by version does.
 *
 * The status window is counted on an injected clock that moves only when the script sleeps,
 * so it holds a fixed number of attempts however long each request takes. The other waits
 * are failure guards set far beyond any startup a loaded runner needs: the version probe's
 * timeout and the wait for a killed process to be reaped. A passing check ends before them,
 * so the bounds cost nothing. Only the test of the probe's timeout runs a short one, and its
 * outcome does not depend on the speed of the machine.
 *
 * The last block runs the script as the composite does, and requires a run with several
 * failures to list every one and exit 1.
 */

import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { linkedActions, runActionStep } from '../harness/action-step.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const SCRIPT = path.join(DEVKIT_ROOT, '.github/actions/verify-deployment/verify.mjs');

interface Row {
  check: string;
  result: 'pass' | 'fail' | 'skip';
  detail: string;
}
interface Options {
  siteUrl: string;
  environment: string;
  expectWwwRedirect?: boolean;
  versionId?: string;
  versionProbePath?: string;
  servicePath: string;
  hasMain?: boolean;
  /** The config arguments the tail ran with; absent, `--env <environment>`. */
  tailTarget?: string[];
  /** A Build Output release's Worker, probed by `cf observability tail`, and why it cannot be. */
  cfWorker?: string;
  probeBlocker?: string;
  marker: string;
}
interface VerifyModule {
  runChecks: (options: Options, deps?: Record<string, unknown>) => Promise<Row[]>;
  hasNoindex: (headers: Headers, body: string) => boolean;
  spawnDetached: (command: string, args: string[]) => ChildProcess;
  FETCH_TIMEOUT_MS: number;
  configFor: (servicePath: string, environment: string, readerDir: string) => Promise<{ hasMain: boolean; target: string[] }>;
}
const verify = (await import(pathToFileURL(SCRIPT).href)) as VerifyModule;

// ---- the site --------------------------------------------------------------------------------

interface Site {
  status: number;
  headers: Record<string, string>;
  body: string;
  www: { status: number; location?: string };
}
let site: Site;
const marked: { marker: string; at: number }[] = [];
const seenHeaders: IncomingHttpHeaders[] = [];
/** Every request's path and query, in order. */
const seenPaths: string[] = [];
let server: Server;
let origin = '';
let work = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/__seen') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(marked));
      return;
    }
    seenHeaders.push(req.headers);
    seenPaths.push(`${url.pathname}${url.search}`);
    const marker = req.headers['x-deploy-check'];
    if (typeof marker === 'string') marked.push({ marker, at: Date.now() });
    if (url.pathname.startsWith('/__www/')) {
      res.statusCode = site.www.status;
      if (site.www.location !== undefined) res.setHeader('location', site.www.location);
      res.end();
      return;
    }
    res.statusCode = site.status;
    for (const [k, v] of Object.entries(site.headers)) res.setHeader(k, v);
    res.end(site.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  work = mkdtempSync(path.join(tmpdir(), 'gco-verify-'));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (work) rmSync(work, { recursive: true, force: true });
});

const PAGE = '<!doctype html><html><head><title>t</title></head><body>ok</body></html>';
const NOINDEX_META = '<!doctype html><html><head><meta content="noindex, nofollow" name="robots"></head></html>';

beforeEach(() => {
  site = { status: 200, headers: {}, body: PAGE, www: { status: 404 } };
  marked.length = 0;
  seenHeaders.length = 0;
  seenPaths.length = 0;
});

/** `https://www.<host>/…` goes to this server's `/__www/…`; everything else passes through. */
const wwwFetch: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : input.toString();
  const host = new URL(origin).host;
  const rewritten = url.startsWith(`https://www.${host}/`) ? url.replace(`https://www.${host}/`, `${origin}/__www/`) : url;
  return fetch(rewritten, init);
};

/**
 * A stub `wrangler tail`. `events` prints every marked request. `late` connects after the first
 * marked request went out, so it never sees that one: only a resend can reach it, whatever the
 * timing. `silent` prints events that carry no marker; `auth-fail` exits as an API refusal does.
 */
type TailMode = 'events' | 'late' | 'silent' | 'auth-fail';

function stubTailCode(mode: TailMode): string {
  return `
    const mode = ${JSON.stringify(mode)};
    if (mode === 'auth-fail') {
      console.error('✘ [ERROR] A request to the Cloudflare API (/accounts/a/workers/scripts/w/tails) failed.');
      console.error('  Authentication error [code: 10000]');
      process.exit(1);
    }
    const printed = new Set();
    setInterval(async () => {
      if (mode === 'silent') { console.log(JSON.stringify({ event: { request: { url: '/other' } } }, null, 2)); return; }
      const seen = await (await fetch(${JSON.stringify(origin)} + '/__seen')).json();
      for (const [i, s] of seen.entries()) {
        if ((mode === 'late' && i === 0) || printed.has(s.marker + s.at)) continue;
        printed.add(s.marker + s.at);
        console.log(JSON.stringify({ event: { request: { headers: { 'x-deploy-check': s.marker } } } }, null, 2));
      }
    }, 100);
    process.on('SIGINT', () => process.exit(0));
  `;
}

function stubTail(mode: TailMode) {
  const code = stubTailCode(mode);
  return () => spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Short windows, so a failing check ends quickly. The tail timeout is a failure guard for the
 * passing probes: they end when the marker arrives, and must not fail because a loaded runner
 * took seconds to start the stub. It stays well below the 60 s test timeout, so a probe that
 * really fails reports its own detail rather than a Vitest timeout.
 */
const FAST = { statusDeadlineMs: 600, statusIntervalMs: 100, tailTimeoutMs: 20_000, probeIntervalMs: 400, pollMs: 50 };

/**
 * A correct status loop reads the clock at most twice between sleeps. A script that sleeps
 * some other way (100 ms a loop in these tests) passes this bound in about a second.
 */
const MAX_READS_WITHOUT_SLEEP = 10;

/** A correct status window of these tests sleeps at most 6 times. */
const MAX_SLEEPS = 100;

/**
 * A clock that moves only when the script sleeps. A request takes no time on it, so a status
 * window of `statusDeadlineMs` holds exactly `statusDeadlineMs / statusIntervalMs + 1`
 * attempts, however slow the machine. A script that bypasses either injected function would
 * loop forever on it: one that waits some other way never moves the clock, and one that takes
 * its deadline from the real clock never reaches it. So reading the clock too often without a
 * sleep throws, and sleeping too often rejects, and the test fails at once with that cause
 * instead of a Vitest timeout or a worker out of memory.
 *
 * A sleep resolves on a later macrotask, and `awake` wraps the script's fetch to reject any
 * request sent before then, so a script that does not await its sleep fails too.
 */
function fakeClock() {
  let t = 0;
  let reads = 0;
  let sleeping = false;
  const sleeps: number[] = [];
  return {
    sleeps,
    awake:
      (inner: typeof fetch): typeof fetch =>
      (input, init) =>
        sleeping
          ? Promise.reject(new Error('request sent while the script should be sleeping'))
          : inner(input, init),
    now: () => {
      reads += 1;
      if (reads > MAX_READS_WITHOUT_SLEEP) {
        throw new Error(
          `fake clock read ${MAX_READS_WITHOUT_SLEEP} times without the injected sleep: the script never advanced the clock`,
        );
      }
      return t;
    },
    sleep: (ms: number) => {
      if (sleeps.length >= MAX_SLEEPS) {
        return Promise.reject(
          new Error(`fake clock slept ${MAX_SLEEPS} times: the script never reached its deadline on the injected clock`),
        );
      }
      reads = 0;
      sleeps.push(ms);
      t += ms;
      sleeping = true;
      return new Promise<void>((resolve) => {
        setImmediate(() => {
          sleeping = false;
          resolve();
        });
      });
    },
  };
}

function service(name: string, hook?: string): string {
  const dir = path.join(work, name);
  mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  if (hook !== undefined) {
    writeFileSync(path.join(dir, 'scripts/verify-deploy.sh'), hook);
    chmodSync(path.join(dir, 'scripts/verify-deploy.sh'), 0o755);
  }
  return dir;
}

/**
 * Runs every check and returns the named row. The version probe sends its requests without
 * awaiting them, so one can still be in flight when the check returns; every request is
 * awaited here, so none reaches the server during the next test and lands in its record.
 */
async function check(name: string, options: Partial<Options>, deps: Record<string, unknown> = {}): Promise<Row> {
  const inner = (deps['fetch'] ?? wwwFetch) as typeof fetch;
  const inFlight: Promise<unknown>[] = [];
  const tracked: typeof fetch = (input, init) => {
    const response = inner(input, init);
    inFlight.push(response.catch(() => undefined));
    return response;
  };
  const rows = await verify.runChecks(
    { siteUrl: origin, environment: 'production', servicePath: service('plain'), marker: 'run-1-1', ...options },
    { ...FAST, ...deps, fetch: tracked },
  );
  await Promise.all(inFlight);
  const row = rows.find((r) => r.check === name);
  if (row === undefined) throw new Error(`no row ${name}`);
  return row;
}

// ---- status and indexing -------------------------------------------------------------------

describe('status', () => {
  it('a 200 passes', async () => {
    expect((await check('Status', {})).result).toBe('pass');
  });

  it('a 503 for the whole window fails and retries', async () => {
    site.status = 503;
    const { sleeps, awake, now, sleep } = fakeClock();
    const row = await check('Status', {}, { fetch: awake(wwwFetch), now, sleep });
    expect(row).toEqual({ check: 'Status', result: 'fail', detail: `${origin}/ gave HTTP 503 for 0.6 s` });
    // A 600 ms window at 100 ms intervals: attempts at 0, 100, …, 600 ms, a sleep between each pair.
    expect(seenHeaders.length).toBe(7);
    expect(sleeps).toEqual(Array.from({ length: 6 }, () => 100));
  });

  it('a 503 that turns into a 200 inside the window passes', async () => {
    site.status = 503;
    const { sleeps, awake, now, sleep } = fakeClock();
    const recovering: typeof fetch = (url, init) => {
      if (seenHeaders.length === 3) site.status = 200;
      return wwwFetch(url, init);
    };
    const row = await check('Status', {}, { fetch: awake(recovering), now, sleep });
    expect(row).toEqual({ check: 'Status', result: 'pass', detail: `${origin}/ answered 200` });
    expect(seenHeaders.length).toBe(4);
    // The pass came inside the window on the injected clock: three sleeps, at 300 of 600 ms.
    expect(sleeps).toEqual([100, 100, 100]);
  });

  it('a request that throws for the whole window fails with the error, after the same attempts', async () => {
    const { sleeps, awake, now, sleep } = fakeClock();
    let calls = 0;
    const refused = () => {
      calls += 1;
      return Promise.reject(new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') }));
    };
    const row = await check('Status', {}, { fetch: awake(refused), now, sleep });
    expect(row).toEqual({ check: 'Status', result: 'fail', detail: `${origin}/ gave connect ECONNREFUSED for 0.6 s` });
    expect(calls).toBe(7);
    expect(sleeps).toHaveLength(6);
  });
});

describe('indexing', () => {
  it('production without noindex passes', async () => {
    expect((await check('Indexing', {})).result).toBe('pass');
  });

  it('production with noindex in X-Robots-Tag fails', async () => {
    site.headers = { 'x-robots-tag': 'noindex' };
    expect((await check('Indexing', {})).result).toBe('fail');
  });

  it('production with noindex in the meta tag fails, attribute order either way', async () => {
    site.body = NOINDEX_META;
    expect((await check('Indexing', {})).result).toBe('fail');
  });

  it('staging requires noindex: present passes, absent fails', async () => {
    site.headers = { 'x-robots-tag': 'noindex' };
    expect((await check('Indexing', { environment: 'staging' })).result).toBe('pass');
    site.headers = {};
    expect((await check('Indexing', { environment: 'staging' })).result).toBe('fail');
  });

  it('a meta robots without noindex does not count', () => {
    expect(verify.hasNoindex(new Headers(), '<meta name="robots" content="index, follow">')).toBe(false);
    expect(verify.hasNoindex(new Headers(), '<meta name="description" content="noindex">')).toBe(false);
  });
});

// ---- www --------------------------------------------------------------------------------------

describe('www redirect', () => {
  const host = () => new URL(origin).host;

  it('is skipped unless expected', async () => {
    expect((await check('www redirect', {})).result).toBe('skip');
  });

  it.each([301, 308])('a %i to the apex with path and query passes', async (status) => {
    site.www = { status, location: `https://${host()}/verify-path?q=1` };
    expect((await check('www redirect', { expectWwwRedirect: true })).result).toBe('pass');
  });

  it('a redirect that drops the query fails', async () => {
    site.www = { status: 301, location: `https://${host()}/verify-path` };
    const row = await check('www redirect', { expectWwwRedirect: true });
    expect(row.result).toBe('fail');
    expect(row.detail).toContain('expected 301 or 308');
  });

  it('a 302 fails', async () => {
    site.www = { status: 302, location: `https://${host()}/verify-path?q=1` };
    expect((await check('www redirect', { expectWwwRedirect: true })).result).toBe('fail');
  });
});

// ---- version probe ----------------------------------------------------------------------------

describe('version probe', () => {
  it('is skipped without a version id, and for a Worker with no main', async () => {
    expect((await check('Version probe', {})).detail).toBe('no version-id given');
    expect((await check('Version probe', { versionId: 'v1', hasMain: false })).result).toBe('skip');
  });

  it('a tail that connects late still sees a resent request', async () => {
    const row = await check(
      'Version probe',
      { versionId: 'v1', hasMain: true, marker: 'run-late-1' },
      { spawnTail: stubTail('late') },
    );
    expect(row.result, row.detail).toBe('pass');
    // The first request went out before the tail connected and was not seen.
    expect(Number(/\((\d+) request/.exec(row.detail)?.[1])).toBeGreaterThan(1);
    expect(marked.filter((m) => m.marker === 'run-late-1').length).toBeGreaterThan(1);
  });

  it('a tail that never shows the marker fails after the timeout', async () => {
    const row = await check(
      'Version probe',
      { versionId: 'v1', hasMain: true },
      { spawnTail: stubTail('silent'), tailTimeoutMs: 1200 },
    );
    expect(row.result).toBe('fail');
    expect(row.detail).toMatch(/no tail event from version v1 carried the marker within 1\.2 s/);
  });

  it('a tail that exits names the failing command and its output, without asserting the cause', async () => {
    const row = await check('Version probe', { versionId: 'v1', hasMain: true }, { spawnTail: stubTail('auth-fail') });
    expect(row.result).toBe('fail');
    expect(row.detail).toMatch(/wrangler tail exited 1[\s\S]*code: 10000[\s\S]*`wrangler tail --env production --version-id v1`/);
    expect(row.detail).not.toMatch(/lacks|Workers Tail › Read/);
  });

  // npx leaves wrangler as a grandchild sharing the output pipe. The proof run hung for the
  // job's whole timeout after every check had passed, because that grandchild outlived the probe.
  it('stops the whole tail process tree, grandchildren included', async () => {
    const pidFile = path.join(work, 'grandchild.pid');
    const code = stubTailCode('events');
    // bash ignores SIGINT for its background job, as npx's grandchild may; only SIGKILL to the group ends it.
    const script = `sleep 300 & echo $! > '${pidFile}'; exec '${process.execPath}' -e "$STUB_CODE"`;
    const row = await check(
      'Version probe',
      { versionId: 'v1', hasMain: true },
      {
        spawnTail: () => {
          process.env['STUB_CODE'] = code;
          return verify.spawnDetached('bash', ['-c', script]);
        },
      },
    );
    expect(row.result, row.detail).toBe('pass');
    const pid = Number(readFileSync(pidFile, 'utf-8').trim());
    // SIGKILL is sent before the check returns; the wait only covers the reaping, which takes
    // milliseconds. 5 s keeps the `survived` message well inside the test timeout.
    for (let i = 0; i < 100 && alive(pid); i += 1) await new Promise((r) => setTimeout(r, 50));
    expect(alive(pid), `grandchild ${pid} survived`).toBe(false);
  });

  it('bounds every request with a 15 s abort signal', async () => {
    const signals: unknown[] = [];
    const recording = (url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return wwwFetch(url, init);
    };
    await check(
      'Version probe',
      { versionId: 'v1', hasMain: true, expectWwwRedirect: true, marker: 'run-signal-1' },
      { fetch: recording, spawnTail: stubTail('events') },
    );
    expect(signals.length).toBeGreaterThanOrEqual(3);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
    expect(verify.FETCH_TIMEOUT_MS).toBe(15_000);
  });

  it('every fetch in the deploy scripts carries AbortSignal.timeout', () => {
    for (const rel of [
      '.github/actions/verify-deployment/verify.mjs',
      '.github/actions/deploy-workers/route-guard.mjs',
      '.github/actions/deploy-workers/read-back.mjs',
    ]) {
      const text = readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8');
      const calls = text.match(/\bfetch\((?:url|from)\b/g) ?? [];
      const bounded = text.match(/signal: AbortSignal\.timeout\(FETCH_TIMEOUT_MS\)/g) ?? [];
      expect(bounded.length, rel).toBe(calls.length);
    }
  });

  it('requests the probe path with the marker header', async () => {
    await check(
      'Version probe',
      { versionId: 'v1', hasMain: true, marker: 'run-path-1', versionProbePath: '/en/' },
      { spawnTail: stubTail('events') },
    );
    expect(seenHeaders.some((h) => h['x-deploy-check'] === 'run-path-1')).toBe(true);
  });
});

// ---- a site URL with a path --------------------------------------------------------------------

describe('a site URL with a path (several frontends on one host)', () => {
  it('an origin is requested at `/`, as before', async () => {
    expect((await check('Status', {})).result).toBe('pass');
    expect(seenPaths).toEqual(['/']);
  });

  it('status and indexing read the path, with or without its trailing slash', async () => {
    for (const siteUrl of [`${origin}/admin/`, `${origin}/admin`]) {
      seenPaths.length = 0;
      site.headers = { 'x-robots-tag': 'noindex' };
      const rows = await verify.runChecks(
        { siteUrl, environment: 'staging', servicePath: service('plain'), marker: 'run-p' },
        { fetch: wwwFetch, ...FAST },
      );
      expect(rows.find((r) => r.check === 'Status')).toMatchObject({ result: 'pass', detail: `${origin}/admin/ answered 200` });
      expect(rows.find((r) => r.check === 'Indexing')?.result).toBe('pass');
      expect(seenPaths).toEqual(['/admin/']);
    }
  });

  it('the version probe path is joined under the site URL path', async () => {
    for (const [probe, want] of [
      ['/', '/admin/'],
      ['/en/', '/admin/en/'],
    ] as const) {
      seenPaths.length = 0;
      await check(
        'Version probe',
        { siteUrl: `${origin}/admin/`, versionId: 'v1', hasMain: true, marker: `run-join-${probe}`, versionProbePath: probe },
        { spawnTail: stubTail('events') },
      );
      expect(seenPaths).toContain(want);
    }
  });

  it('the www redirect is checked at the host, not under the path', async () => {
    const host = new URL(origin).host;
    site.www = { status: 301, location: `https://${host}/verify-path?q=1` };
    const row = await check('www redirect', { siteUrl: `${origin}/admin/`, expectWwwRedirect: true });
    expect(row.result).toBe('pass');
    expect(seenPaths).toContain('/__www/verify-path?q=1');
  });
});

// ---- project hook ----------------------------------------------------------------------------

describe('project hook', () => {
  it('is skipped when absent', async () => {
    expect((await check('Project hook', {})).detail).toBe('no scripts/verify-deploy.sh');
  });

  it('runs with the site URL and an allowlisted environment: no TOKEN or SECRET variable reaches it', async () => {
    const record = path.join(work, 'hook-env.txt');
    const dir = service('hook-ok', `#!/usr/bin/env bash\n{ echo "ARG=$1"; env; } > '${record}'\n`);
    const planted: Record<string, string> = {
      CLOUDFLARE_API_TOKEN: 'must-not-leak-1',
      GH_PACKAGES_TOKEN: 'must-not-leak-2',
      GITHUB_TOKEN: 'must-not-leak-3',
      SOME_SECRET: 'must-not-leak-4',
      GITHUB_APP_SECRET: 'must-not-leak-5',
      UNRELATED_SETTING: 'must-not-leak-6',
      GITHUB_RUN_ID: '4242',
    };
    const saved = Object.fromEntries(Object.keys(planted).map((k) => [k, process.env[k]]));
    Object.assign(process.env, planted);
    try {
      const row = await check('Project hook', { servicePath: dir, environment: 'staging' });
      expect(row.result).toBe('pass');
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    const text = readFileSync(record, 'utf-8');
    expect(text).toContain(`ARG=${origin}\n`);
    expect(text).toContain('DEPLOY_ENVIRONMENT=staging\n');
    expect(text).toContain('GITHUB_RUN_ID=4242\n');
    expect(text).not.toContain('must-not-leak');
    const names = text
      .split('\n')
      .slice(1)
      .map((l) => /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(l)?.[1])
      .filter((n): n is string => n !== undefined);
    expect(names.filter((n) => /TOKEN|SECRET/i.test(n))).toEqual([]);
    // What bash adds itself, beside the allowlist.
    const BASH_OWN = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);
    const allowed = (n: string) => ['PATH', 'HOME', 'DEPLOY_ENVIRONMENT'].includes(n) || n.startsWith('GITHUB_') || BASH_OWN.has(n);
    expect(names.filter((n) => !allowed(n))).toEqual([]);
  });

  it('a failing hook fails the row', async () => {
    const dir = service('hook-fail', '#!/usr/bin/env bash\nexit 3\n');
    expect(await check('Project hook', { servicePath: dir })).toMatchObject({ result: 'fail', detail: 'scripts/verify-deploy.sh exited 3' });
  });
});

// ---- the command line the composite runs ----------------------------------------------------

describe('verify.mjs as the composite runs it', () => {
  // Asynchronous: the site lives in this process, so a synchronous child would wait forever.
  async function cli(env: Record<string, string>): Promise<{ code: number; out: string }> {
    try {
      const { stdout } = await promisify(execFile)('node', [SCRIPT], { env: { ...process.env, ...env }, encoding: 'utf-8' });
      return { code: 0, out: stdout };
    } catch (error) {
      const e = error as { code?: unknown; stdout?: string };
      if (typeof e.code !== 'number') throw error;
      return { code: e.code, out: e.stdout ?? '' };
    }
  }

  it('runs every check, lists every failure and exits 1 at the end', async () => {
    // Production with noindex (fail), a www redirect that cannot be reached (fail) and a
    // failing hook (fail); status passes, so the run is not cut short by the first failure.
    site.headers = { 'x-robots-tag': 'noindex' };
    const dir = service('cli-hook', '#!/usr/bin/env bash\nexit 2\n');
    const summary = path.join(work, 'summary.md');
    writeFileSync(summary, '');
    const { code, out } = await cli({
      SITE_URL: `${origin}/`,
      ENVIRONMENT: 'production',
      EXPECT_WWW_REDIRECT: 'true',
      VERSION_ID: '',
      SERVICE_PATH: dir,
      GITHUB_STEP_SUMMARY: summary,
    });
    expect(code).toBe(1);
    expect(out).toMatch(/\| Status \| pass \|/);
    expect(out).toMatch(/\| Version probe \| skip \|/);
    const errors = out.split('\n').filter((l) => l.startsWith('::error::'));
    expect(errors.map((l) => /^::error::Verify ([^:]+):/.exec(l)?.[1])).toEqual(['Indexing', 'www redirect', 'Project hook']);
    expect(readFileSync(summary, 'utf-8')).toContain('## Deployment verification (production)');
  });

  it('accepts an origin and a path', async () => {
    site.headers = { 'x-robots-tag': 'noindex' };
    const { code, out } = await cli({ SITE_URL: `${origin}/admin/`, ENVIRONMENT: 'staging', SERVICE_PATH: service('cli-path') });
    expect(out).toMatch(/\| Status \| pass \| .*\/admin\/ answered 200 \|/);
    expect(code).toBe(0);
  });

  it("the action's step, by a symlinked path, fails on a check that failed and passes on none", async () => {
    const actions = linkedActions(work);
    const step = (environment: string) =>
      runActionStep(actions, 'verify-deployment', 'Verify ${{ inputs.site-url }}', {
        cwd: work,
        env: { SITE_URL: `${origin}/`, ENVIRONMENT: environment, SERVICE_PATH: service('cli-step') },
      });
    site.headers = { 'x-robots-tag': 'noindex' };
    const failed = await step('production');
    expect(failed.out).toMatch(/^::error::Verify Indexing: /m);
    expect(failed.status).toBe(1);
    expect(await step('staging')).toMatchObject({ status: 0, outputs: 'checked=true\n' });
  });

  it("the action's step passes when the project hook leaves an unfinished line in the output file", async () => {
    site.headers = { 'x-robots-tag': 'noindex' };
    const hook = `#!/usr/bin/env bash\nprintf 'report=ok' >> "$GITHUB_OUTPUT"\n`;
    const result = await runActionStep(linkedActions(work), 'verify-deployment', 'Verify ${{ inputs.site-url }}', {
      cwd: work,
      env: { SITE_URL: `${origin}/`, ENVIRONMENT: 'staging', SERVICE_PATH: service('cli-hook-output', hook) },
      before: '',
    });
    expect(result.status, result.out).toBe(0);
    expect(result.outputs).toBe('report=ok\nchecked=true\n');
  });

  it('refuses a site URL with a query or fragment, or no scheme', async () => {
    for (const siteUrl of [`${origin}/?q=1`, `${origin}/admin#top`, 'example.com']) {
      const { code, out } = await cli({ SITE_URL: siteUrl, ENVIRONMENT: 'production' });
      expect(code, siteUrl).toBe(1);
      expect(out, siteUrl).toMatch(/::error::Verify: SITE_URL .* is not an origin, or an origin and a path/);
    }
  });
});

// The version probe's tail reads the config the deploy read: wrangler.toml with --env, or a Build Output's Worker.
describe('configFor: the config the tail reads', () => {
  let dir = '';
  let readerDir = '';
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gco-verify-config-'));
    readerDir = path.join(dir, 'reader');
    mkdirSync(path.join(readerDir, 'node_modules'), { recursive: true });
    symlinkSync(
      realpathSync(path.join(DEVKIT_ROOT, 'packages/i18n/node_modules/wrangler')),
      path.join(readerDir, 'node_modules', 'wrangler'),
    );
  });
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const TOML = ['name = "w"', 'compatibility_date = "2026-01-01"', '[env.staging]', '[env.production]', ''].join('\n');

  it('the static path: wrangler.toml with --env; a Worker with no main has none', async () => {
    const service = path.join(dir, 'static');
    mkdirSync(path.join(service, 'dist'), { recursive: true });
    writeFileSync(path.join(service, 'wrangler.toml'), TOML);
    expect(await verify.configFor(service, 'staging', readerDir)).toEqual({
      hasMain: false,
      target: ['--env', 'staging'],
    });
  });

  it('a Wrangler SSR build is refused, as the deploy refuses it', async () => {
    const service = path.join(dir, 'ssr');
    mkdirSync(path.join(service, 'dist', 'production', 'server'), { recursive: true });
    writeFileSync(path.join(service, 'wrangler.toml'), TOML);
    writeFileSync(path.join(service, 'dist', 'production', 'server', 'wrangler.json'), '{}');
    await expect(verify.configFor(service, 'production', readerDir)).rejects.toThrow(/holds a Wrangler SSR build/);
  });
});

// ---- a Build Output release (deployed by cf) -------------------------------------------------

interface CfVerifyModule {
  cfTailArgs: (worker: string, versionId: string) => string[];
  cfProbeBlocker: (worker: unknown) => string | undefined;
  runMarker: (env: Record<string, string>) => string;
  configFor: (
    servicePath: string,
    environment: string,
    readerDir: string,
  ) => Promise<{ hasMain: boolean; target: string[]; cfWorker?: string; probeBlocker?: string }>;
}
const cfVerify = verify as unknown as CfVerifyModule;
const CF_FIXTURE = path.join(DEVKIT_ROOT, 'tools/create-gco-app/acceptance/fixtures/cf-build-output');

describe('the version probe of a Build Output release', () => {
  it('cfTailArgs: cf observability tail of the Worker, filtered to the version', () => {
    const args = cfVerify.cfTailArgs('spk-web-staging', 'v1');
    expect(args.slice(0, 5)).toEqual(['observability', 'tail', '--worker', 'spk-web-staging', '--filters']);
    expect(JSON.parse(args[5] ?? '')).toEqual({
      filterCombination: 'and',
      filters: [{ key: '$workers.scriptVersion.id', type: 'string', operation: 'eq', value: 'v1' }],
    });
    expect(args).toHaveLength(6);
  });

  it.each([
    [undefined, /does not turn observability on/],
    [{ enabled: false }, /does not turn observability on/],
    [{ enabled: true, logs: { enabled: false } }, /turns Workers Logs off/],
  ])('cfProbeBlocker: observability %j cannot show the probe', (observability, reason) => {
    expect(cfVerify.cfProbeBlocker({ name: 'w', observability })).toMatch(reason);
  });

  it('cfProbeBlocker: observability on is no blocker, with invocation logs on or off', () => {
    expect(cfVerify.cfProbeBlocker({ observability: { enabled: true } })).toBeUndefined();
    expect(cfVerify.cfProbeBlocker({ observability: { enabled: true, logs: { invocationLogs: true } } })).toBeUndefined();
    expect(cfVerify.cfProbeBlocker({ observability: { enabled: true, logs: { invocationLogs: false } } })).toBeUndefined();
  });

  it('the marker has the one form the website logs, in CI and by hand', () => {
    const source = readFileSync(
      path.join(DEVKIT_ROOT, 'tools/create-gco-app/templates/components/website/src/utils/deploy-check.ts'),
      'utf-8',
    );
    const form = new RegExp(/^const MARK = \/(.+)\/;$/m.exec(source)?.[1] ?? 'the template has no MARK');
    expect(cfVerify.runMarker({ GITHUB_RUN_ID: '19283746551', GITHUB_RUN_ATTEMPT: '2' })).toBe('19283746551-2');
    expect(cfVerify.runMarker({ GITHUB_RUN_ID: '19283746551', GITHUB_RUN_ATTEMPT: '2' })).toMatch(form);
    expect(cfVerify.runMarker({})).toMatch(form);
  });

  // The log a website with invocation logs off gives: its own lines, each under the version that wrote it, of which
  // the tail prints those its filter asks for.
  it.each([
    ['the released version answers', 'v2', 'pass'],
    ['another version answers', 'v1', 'fail'],
  ] as const)('log lines alone: %s', async (_case, answering, result) => {
    const marker = `4711-${answering.slice(1)}`;
    const [, , , , , filters] = cfVerify.cfTailArgs('spk-web-staging', 'v2');
    const recorded = ['other_event', 'deploy_check'].map((event) => ({
      source: { event, level: 'info', ...(event === 'deploy_check' ? { mark: marker } : {}) },
      $workers: { event: { request: { path: '/' } }, scriptVersion: { id: answering } },
    }));
    const code = `
      const { value } = JSON.parse(process.argv[1]).filters[0];
      for (const line of ${JSON.stringify(recorded)})
        if (line.$workers.scriptVersion.id === value) console.log(JSON.stringify(line));
      setInterval(() => {}, 1000);`;
    const row = await check(
      'Version probe',
      { versionId: 'v2', hasMain: true, cfWorker: 'spk-web-staging', marker },
      {
        spawnTail: () => spawn(process.execPath, ['-e', code, filters ?? ''], { stdio: ['ignore', 'pipe', 'pipe'] }),
        ...(result === 'fail' ? { tailTimeoutMs: 1200 } : {}),
      },
    );
    expect(row.result, row.detail).toBe(result);
    if (result === 'fail') expect(row.detail).toContain('must write the `deploy_check` line');
  });

  it('configFor: the Worker by name, its bundle as main, with no wrangler reader', async () => {
    const service = path.join(work, 'cf-config');
    cpSync(path.join(CF_FIXTURE, 'staging'), path.join(service, 'dist', 'staging'), { recursive: true });
    expect(await cfVerify.configFor(service, 'staging', '')).toEqual({
      hasMain: true,
      target: ['--worker', 'spk-web-staging'],
      cfWorker: 'spk-web-staging',
      probeBlocker: undefined,
    });
  });

  it('configFor: an assets-only Build Output has no main, and a config with Workers Logs off a blocker', async () => {
    const service = path.join(work, 'cf-config-assets');
    cpSync(path.join(CF_FIXTURE, 'staging'), path.join(service, 'dist', 'staging'), { recursive: true });
    const file = path.join(service, 'dist', 'staging', 'workers', 'default', 'worker.config.json');
    const stripped = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
    delete stripped['manifest'];
    delete stripped['observability'];
    writeFileSync(file, JSON.stringify(stripped));
    const config = await cfVerify.configFor(service, 'staging', '');
    expect(config.hasMain).toBe(false);
    expect(config.probeBlocker).toMatch(/does not turn observability on/);
  });

  it('a tail that sees the marker passes', async () => {
    const row = await check(
      'Version probe',
      { versionId: 'v1', hasMain: true, cfWorker: 'spk-web-staging', marker: 'run-cf-1' },
      { spawnTail: stubTail('events') },
    );
    expect(row.result, row.detail).toBe('pass');
  });

  it('a tail that exits names the cf command that ran and what it needs', async () => {
    const row = await check(
      'Version probe',
      { versionId: 'v1', hasMain: true, cfWorker: 'spk-web-staging' },
      { spawnTail: stubTail('auth-fail') },
    );
    expect(row.result).toBe('fail');
    expect(row.detail).toMatch(/^cf observability tail exited 1/);
    expect(row.detail).toContain('`cf observability tail --worker spk-web-staging --filters {"filterCombination":"and"');
    expect(row.detail).toMatch(/Worker metadata access[\s\S]*Workers Logs on/);
    expect(row.detail).not.toContain('wrangler');
  });

  it('a blocker fails the row with its reason, and no tail is started', async () => {
    let spawned = false;
    const row = await check(
      'Version probe',
      { versionId: 'v1', hasMain: true, cfWorker: 'w', probeBlocker: 'Workers Logs off' },
      {
        spawnTail: () => {
          spawned = true;
          return stubTail('events')();
        },
      },
    );
    expect(row).toEqual({ check: 'Version probe', result: 'fail', detail: 'version probe impossible: Workers Logs off' });
    expect(spawned).toBe(false);
  });

  describe('verify.mjs on a Build Output release', () => {
    async function cli(args: string[], env: Record<string, string>) {
      try {
        const { stdout } = await promisify(execFile)('node', [SCRIPT, ...args], {
          env: { ...process.env, ...env },
          encoding: 'utf-8',
        });
        return { code: 0, out: stdout };
      } catch (error) {
        const e = error as { code?: unknown; stdout?: string };
        if (typeof e.code !== 'number') throw error;
        return { code: e.code, out: e.stdout ?? '' };
      }
    }

    function release(name: string): string {
      const service = path.join(work, name);
      cpSync(path.join(CF_FIXTURE, 'staging'), path.join(service, 'dist', 'staging'), { recursive: true });
      return service;
    }

    it('target writes the layout the deploy chose', async () => {
      const output = path.join(work, 'cf-target-output');
      writeFileSync(output, '');
      const r = await cli(['target'], { SERVICE_PATH: release('cf-target'), ENVIRONMENT: 'staging', GITHUB_OUTPUT: output });
      expect(r.code, r.out).toBe(0);
      expect(readFileSync(output, 'utf-8')).toBe('layout=cf\n');
    });

    it('the probe runs the locked cf in an empty directory outside the checkout, telemetry off', async () => {
      site.headers = { 'x-robots-tag': 'noindex' };
      const service = release('cf-cli');
      const record = path.join(work, 'cf-cli-record.json');
      // A stub cf: records where and how it ran, then prints an event for every marked request.
      const cf = path.join(work, 'cf-cli-bin');
      writeFileSync(
        cf,
        `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(record)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2), telemetry: process.env.CF_SEND_TELEMETRY, instrumentation: process.env.CLOUDFLARE_DEPENDENCIES_INSTRUMENTATION, files: require('node:fs').readdirSync(process.cwd()) }));\n${stubTailCode('events')}`,
      );
      chmodSync(cf, 0o755);
      const runnerTemp = path.join(work, 'cf-cli-runner-temp');
      mkdirSync(runnerTemp, { recursive: true });
      const r = await cli([], {
        SITE_URL: `${origin}/`,
        ENVIRONMENT: 'staging',
        VERSION_ID: 'v1',
        SERVICE_PATH: service,
        CF_BIN: cf,
        RUNNER_TEMP: runnerTemp,
        GITHUB_WORKSPACE: service,
      });
      expect(r.out).toMatch(/\| Version probe \| pass \|/);
      expect(r.code, r.out).toBe(0);
      const ran = JSON.parse(readFileSync(record, 'utf-8')) as Record<string, unknown>;
      expect(ran).toMatchObject({
        cwd: realpathSync(path.join(runnerTemp, 'gco-cf-probe')),
        telemetry: 'false',
        instrumentation: 'false',
        files: [],
      });
      expect(ran['args']).toEqual(cfVerify.cfTailArgs('spk-web-staging', 'v1'));
    });

    it('a probe directory inside the checkout is refused', async () => {
      const service = release('cf-cli-inside');
      const r = await cli([], {
        SITE_URL: `${origin}/`,
        ENVIRONMENT: 'staging',
        VERSION_ID: 'v1',
        SERVICE_PATH: service,
        CF_BIN: '/bin/false',
        PROBE_DIR: path.join(service, 'probe'),
        GITHUB_WORKSPACE: service,
      });
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/::error::Verify: .*is inside the checkout/);
    });

    it('a Build Output release with no CF_BIN fails before any check', async () => {
      const r = await cli([], {
        SITE_URL: `${origin}/`,
        ENVIRONMENT: 'staging',
        VERSION_ID: 'v1',
        SERVICE_PATH: release('cf-cli-no-bin'),
        CF_BIN: '',
      });
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/::error::Verify: CF_BIN is not set/);
    });
  });
});
