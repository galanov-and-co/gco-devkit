/**
 * UNIT — the `deploy-workers` route guard, EXECUTED.
 *
 * The guard is `.github/actions/deploy-workers/route-guard.mjs`. These rows run it:
 *
 * - the pure comparison and form checks;
 * - `runGuard` against wrangler's real config reader (`unstable_readConfig` from the
 *   workspace's own wrangler) and a local HTTP server standing in for Cloudflare's zone
 *   and route reads, in both modes;
 * - the script's command line once per mode, so the step's `::error::` text, exit code
 *   and `routes` output are what CI would see.
 *
 * nightale's web `wrangler.toml` is copied in with comments trimmed (origin/main 2bc7447): staging
 * gives its one route, and production, which declares none, passes with no route. nightale's `api` config
 * (main 64bc2d2, trimmed to what the guard reads) holds routes and legacy `[[migrations]]` and
 * takes the path it always took; a Durable Object host with no route, a class, a `scheduled`
 * handler and `triggers.crons` passes.
 *
 * The script is loaded through a computed `import()`: it is plain JavaScript run by node in
 * the composite, outside this package's TypeScript project.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { linkedActions, runActionStep } from '../harness/action-step.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const ACTION = path.join(DEVKIT_ROOT, '.github/actions/deploy-workers');
const GUARD = path.join(ACTION, 'route-guard.mjs');

interface Route {
  pattern: string;
  zone_name: string;
}
interface LiveRoute {
  pattern: string;
  script?: string;
  zone_name: string;
}
interface Diff {
  added: Route[];
  removed: LiveRoute[];
  unchanged: Route[];
  foreign: (Route & { holder: string })[];
}
type Read = (configPath: string, env: string) => unknown;
interface GuardModule {
  checkForms: (routes: unknown[]) => { ok: Route[]; errors: string[] };
  diffRoutes: (declared: Route[], live: LiveRoute[], script: string) => Diff;
  readRoutes: (read: Read, configPath: string, env: string) => { script?: string; routes: unknown[] };
  runGuard: (options: {
    mode: 'pre' | 'post';
    environment: string;
    routeChange: boolean;
    configPath: string;
    read: Read;
    fetch: typeof fetch;
    token: string;
    base: string;
  }) => Promise<{ lines: string[]; routes: Route[]; command?: 'versions' | 'deploy'; leaveRoutesOut?: boolean }>;
}
interface ReaderModule {
  loadReader: (dir: string) => Promise<{ version: string; read: Read }>;
  deployOnlyFeatures: (config: Record<string, unknown>) => string[];
}

const guard = (await import(pathToFileURL(GUARD).href)) as GuardModule;
const readerModule = (await import(pathToFileURL(path.join(ACTION, 'wrangler-reader.mjs')).href)) as ReaderModule;

/** nightale `frontend/nightale/wrangler.toml` at origin/main 2bc7447, comments trimmed. */
const NIGHTALE_WEB = `name = "nightale-web"
main = "src/locale-router.ts"
compatibility_date = "2026-08-15"
workers_dev = false
preview_urls = false

[assets]
directory = "dist"
binding = "ASSETS"
run_worker_first = ["/"]
not_found_handling = "404-page"

[env.staging]
name = "nightale-web-staging"
workers_dev = false
preview_urls = false
routes = [ { pattern = "staging.nightale.co/*", zone_name = "nightale.co" } ]

[env.production]
name = "nightale-web-production"
workers_dev = false
preview_urls = false
# NO routes. Going live adds { pattern = "nightale.co/*", zone_name = "nightale.co" } — owner-only (README § Go-live).
`;

/** nightale `edge/workers/api/wrangler.toml` at main 64bc2d2, trimmed to what the guard reads: role `http`, routes, legacy `[[migrations]]`. */
const NIGHTALE_API = `name = "nightale-api"
main = "src/index.ts"
upload_source_maps = true
minify = true
compatibility_date = "2026-02-24"
compatibility_flags = ["nodejs_compat"]

[[rules]]
type = "Text"
globs = ["**/*.md"]
fallthrough = true

[dev]
port = 8787

[observability]
enabled = true

[vars]
ENVIRONMENT = "development"

[[durable_objects.bindings]]
name = "HOUSEHOLD"
class_name = "Household"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["Household"]

[env.staging]
name = "nightale-api-staging"
main = "dist/index.js"
no_bundle = true
minify = false
workers_dev = false
preview_urls = false
routes = [
    { pattern = "staging.nightale.co/api/*", zone_name = "nightale.co" }
]

[env.staging.vars]
ENVIRONMENT = "staging"

[[env.staging.durable_objects.bindings]]
name = "HOUSEHOLD"
class_name = "Household"
script_name = "nightale-api-staging"

[[env.staging.migrations]]
tag = "v1"
new_sqlite_classes = ["Household"]

[[env.staging.services]]
binding = "IAM"
service = "gco-iam-api-staging"

[env.production]
name = "nightale-api-production"
main = "dist/index.js"
no_bundle = true
minify = false
workers_dev = false
preview_urls = false
routes = [
    { pattern = "nightale.co/api/*", zone_name = "nightale.co" }
]

[env.production.vars]
ENVIRONMENT = "production"

[[env.production.durable_objects.bindings]]
name = "HOUSEHOLD"
class_name = "Household"
script_name = "nightale-api-production"

[[env.production.migrations]]
tag = "v1"
new_sqlite_classes = ["Household"]

[[env.production.services]]
binding = "IAM"
service = "gco-iam-api-production"
`;

/**
 * A Durable Object host (role `durable-object`): no route, one class, a `scheduled` handler with
 * `triggers.crons`, and `exports` in the generated region, which every environment inherits. The
 * shape freerun deploys as `edge/workers/tenant` (main c1f5c8a), plus the crons.
 */
const HOST = `name = "host"
main = "src/index.ts"
compatibility_date = "2026-11-17"
compatibility_flags = ["nodejs_compat"]
workers_dev = false
preview_urls = false

[observability]
enabled = true

[observability.logs]
invocation_logs = false

[triggers]
crons = ["*/5 * * * *"]

[env.staging]
name = "host-staging"
workers_dev = false
preview_urls = false

[env.production]
name = "host-production"
workers_dev = false
preview_urls = false

# BEGIN generated: bindings — change with \`create-gco-app add\`; edit only the ids it leaves for you
[exports.Tenant]
type = "durable-object"
storage = "sqlite"
# END generated: bindings
`;

/** The host's entry: its class, a `scheduled` handler and no `fetch`. The guard reads only the config. */
const HOST_ENTRY = `import { DurableObject } from 'cloudflare:workers';
export class Tenant extends DurableObject {}
export default { async scheduled() {} };
`;

/** The workspace's own wrangler, the one `packages/i18n` declares. */
function workspaceWrangler(): string {
  return realpathSync(path.join(DEVKIT_ROOT, 'packages/i18n/node_modules/wrangler'));
}

// ---- a stand-in for Cloudflare's zone and route reads ------------------------------------

interface Zone {
  id: string;
  routes: { pattern: string; script?: string }[];
  status?: number;
  routesStatus?: number;
}
let zones: Record<string, Zone> = {};
// The live triggers of each script in account `acct1`; a script not listed has none.
interface Script {
  crons?: string[];
  enabled?: boolean;
  previews?: boolean;
  status?: number;
}
let scripts: Record<string, Script> = {};
const requests: { url: string; auth: string | undefined }[] = [];
let server: Server;
let base = '';

let work = '';
let readerDir = '';
let read: Read;

beforeAll(async () => {
  server = createServer((req, res) => {
    requests.push({ url: req.url ?? '', auth: req.headers.authorization });
    const url = new URL(req.url ?? '/', 'http://x');
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/zones') {
      const name = url.searchParams.get('name') ?? '';
      const zone = zones[name];
      if (zone?.status === 403) {
        res.statusCode = 403;
        res.end(JSON.stringify({ success: false, errors: [{ code: 9109, message: 'Unauthorized to access requested resource' }] }));
        return;
      }
      res.end(JSON.stringify({ success: true, result: zone ? [{ id: zone.id, name, account: { id: 'acct1' } }] : [] }));
      return;
    }
    const scriptMatch = /^\/accounts\/acct1\/workers\/scripts\/([^/]+)\/(schedules|subdomain)$/.exec(url.pathname);
    if (scriptMatch) {
      const script = scripts[decodeURIComponent(scriptMatch[1] ?? '')] ?? {};
      if (script.status !== undefined) {
        res.statusCode = script.status;
        res.end(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }));
        return;
      }
      const result =
        scriptMatch[2] === 'schedules'
          ? { schedules: (script.crons ?? []).map((cron) => ({ cron })) }
          : { enabled: script.enabled ?? false, previews_enabled: script.previews ?? false };
      res.end(JSON.stringify({ success: true, result }));
      return;
    }
    const match = /^\/zones\/([^/]+)\/workers\/routes$/.exec(url.pathname);
    const zone = Object.values(zones).find((z) => z.id === match?.[1]);
    if (zone === undefined) {
      res.statusCode = 404;
      res.end(JSON.stringify({ success: false, errors: [{ code: 7003, message: 'no route' }] }));
      return;
    }
    if (zone.routesStatus === 403) {
      res.statusCode = 403;
      res.end(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }));
      return;
    }
    res.end(
      JSON.stringify({
        success: true,
        result: zone.routes.map((r, i) => ({ id: `r${i}`, pattern: r.pattern, ...(r.script ? { script: r.script } : {}) })),
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  work = mkdtempSync(path.join(tmpdir(), 'gco-route-guard-'));
  readerDir = path.join(work, 'reader');
  mkdirSync(path.join(readerDir, 'node_modules'), { recursive: true });
  symlinkSync(workspaceWrangler(), path.join(readerDir, 'node_modules', 'wrangler'));
  read = (await readerModule.loadReader(readerDir)).read;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (work) rmSync(work, { recursive: true, force: true });
});

beforeEach(() => {
  zones = {};
  scripts = {};
  requests.length = 0;
});

function config(name: string, toml: string): string {
  const dir = path.join(work, name);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'wrangler.toml');
  writeFileSync(file, toml);
  return file;
}

function run(mode: 'pre' | 'post', environment: string, configPath: string, routeChange = false) {
  return guard.runGuard({ mode, environment, routeChange, configPath, read, fetch, token: 'test-token', base });
}

const R = (pattern: string, zone_name = 'example.com'): Route => ({ pattern, zone_name });

// ---- pure functions -----------------------------------------------------------------------

describe('diffRoutes', () => {
  const declared = [R('example.com/*'), R('example.com/api/*')];

  it('no change', () => {
    const d = guard.diffRoutes(declared, [
      { ...R('example.com/*'), script: 'w' },
      { ...R('example.com/api/*'), script: 'w' },
      { ...R('example.com/auth/*'), script: 'other' },
    ], 'w');
    expect(d).toEqual({ added: [], removed: [], unchanged: declared, foreign: [] });
  });

  it('an addition', () => {
    const d = guard.diffRoutes(declared, [{ ...R('example.com/*'), script: 'w' }], 'w');
    expect(d.added).toEqual([R('example.com/api/*')]);
    expect(d.removed).toEqual([]);
  });

  it('a removal', () => {
    const d = guard.diffRoutes([R('example.com/*')], [
      { ...R('example.com/*'), script: 'w' },
      { ...R('example.com/old/*'), script: 'w' },
    ], 'w');
    expect(d.removed.map((r) => r.pattern)).toEqual(['example.com/old/*']);
    expect(d.added).toEqual([]);
  });

  it('a pattern bound to another script, or to no Worker', () => {
    const d = guard.diffRoutes(declared, [
      { ...R('example.com/*'), script: 'other' },
      { ...R('example.com/api/*') },
    ], 'w');
    expect(d.foreign.map((r) => [r.pattern, r.holder])).toEqual([
      ['example.com/*', 'other'],
      ['example.com/api/*', '(no Worker)'],
    ]);
  });
});

describe('checkForms', () => {
  it('accepts pattern + zone_name', () => {
    expect(guard.checkForms([R('example.com/*')])).toEqual({ ok: [R('example.com/*')], errors: [] });
  });

  it('accepts no route at all', () => {
    expect(guard.checkForms([])).toEqual({ ok: [], errors: [] });
  });

  it.each([
    ['custom_domain', [{ pattern: 'example.com', custom_domain: true }], /custom domain/],
    ['zone_id', [{ pattern: 'example.com/*', zone_id: 'abc' }], /zone_id/],
    ['a bare string', ['example.com/*'], /bare string/],
    ['no zone at all', [{ pattern: 'example.com/*' }], /no zone_name/],
  ])('refuses %s', (_label, routes, message) => {
    const { ok, errors } = guard.checkForms(routes);
    expect(ok).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(message);
  });
});

// ---- wrangler's reader on real configs ----------------------------------------------------

describe('deployOnlyFeatures', () => {
  it('names each kind only wrangler deploy applies, Durable Object exports included', () => {
    expect(readerModule.deployOnlyFeatures({})).toEqual([]);
    expect(
      readerModule.deployOnlyFeatures({
        migrations: [{ tag: 'v1' }],
        exports: { Room: { type: 'durable-object' }, Other: { type: 'worker-entrypoint' } },
        queues: { consumers: [{ queue: 'q' }, { queue: 'r' }] },
        workflows: [{ name: 'wf' }],
        containers: [{ class_name: 'C' }],
      }),
    ).toEqual([
      '1 Durable Object migration(s)',
      '1 Durable Object export(s)',
      '2 queue consumer(s)',
      '1 workflow(s)',
      '1 container(s)',
    ]);
  });
});

describe('readRoutes through unstable_readConfig', () => {
  it("nightale web: staging gives its one route, production gives none", () => {
    const file = config('nightale-web', NIGHTALE_WEB);
    expect(guard.readRoutes(read, file, 'staging')).toEqual({
      script: 'nightale-web-staging',
      routes: [{ pattern: 'staging.nightale.co/*', zone_name: 'nightale.co' }],
    });
    expect(guard.readRoutes(read, file, 'production')).toEqual({ script: 'nightale-web-production', routes: [] });
  });

  it('top-level routes inherit into an environment that declares none', () => {
    const file = config(
      'inherit',
      [
        'name = "w"',
        'main = "x.ts"',
        'compatibility_date = "2026-01-01"',
        'routes = [ { pattern = "example.com/*", zone_name = "example.com" } ]',
        '[env.staging]',
        '[env.production]',
        'routes = [ { pattern = "prod.example.com/*", zone_name = "example.com" } ]',
        '',
      ].join('\n'),
    );
    expect(guard.readRoutes(read, file, 'staging').routes).toEqual([R('example.com/*')]);
    expect(guard.readRoutes(read, file, 'production').routes).toEqual([R('prod.example.com/*')]);
  });
});

// ---- runGuard against the stand-in Cloudflare ----------------------------------------------

const TWO_ENVS = [
  'name = "w"',
  'main = "x.ts"',
  'compatibility_date = "2026-01-01"',
  '[env.staging]',
  'routes = [ { pattern = "staging.example.com/*", zone_name = "example.com" } ]',
  '[env.production]',
  'routes = [ { pattern = "example.com/*", zone_name = "example.com" } ]',
  '',
].join('\n');

describe('pre mode', () => {
  it('nightale web production declares no route: passes, wrangler deploy, no Cloudflare read', async () => {
    const result = await run('pre', 'production', config('nightale-web-pre', NIGHTALE_WEB));
    expect(result.routes).toEqual([]);
    expect(result.command).toBe('deploy');
    expect(result.lines).toEqual([
      'Worker: nightale-web-production (--env production)',
      'No route declared, so live routes were not compared.',
      'Deploy: wrangler deploy (no route declared, so no zone names the account whose cron schedules and workers.dev state would be read).',
    ]);
    expect(requests).toEqual([]);
  });

  it('a production config that drops one of its live routes is refused without route-change', async () => {
    zones['example.com'] = {
      id: 'z1',
      routes: [
        { pattern: 'example.com/*', script: 'w-production' },
        { pattern: 'example.com/old/*', script: 'w-production' },
      ],
    };
    await expect(run('pre', 'production', config('prod-drop-one', TWO_ENVS))).rejects.toThrow(
      /To remove: example\.com\/old\/\* \(example\.com\)[\s\S]*The production routes would change[\s\S]*route-change: true/,
    );
  });

  it('a production difference fails without route-change, naming what to do', async () => {
    zones['example.com'] = { id: 'z1', routes: [] };
    await expect(run('pre', 'production', config('prod-diff', TWO_ENVS))).rejects.toThrow(
      /To add: example\.com\/\* \(example\.com\)[\s\S]*Nothing has been uploaded[\s\S]*route-change: true[\s\S]*Zone › Workers Routes › Edit/,
    );
  });

  it('the same difference passes with route-change', async () => {
    zones['example.com'] = { id: 'z1', routes: [] };
    const result = await run('pre', 'production', config('prod-diff-ok', TWO_ENVS), true);
    expect(result.lines.join('\n')).toMatch(/To add: example\.com\/\*[\s\S]*The deploy applies this difference/);
  });

  it('production with no difference passes without route-change', async () => {
    zones['example.com'] = { id: 'z1', routes: [{ pattern: 'example.com/*', script: 'w-production' }] };
    const result = await run('pre', 'production', config('prod-same', TWO_ENVS));
    expect(result.lines.at(-2)).toBe('Live routes already match.');
  });

  // The deploy command: `versions` writes no trigger, `deploy` does (route-guard.mjs header).
  // NO_DEV is TWO_ENVS with workers.dev and preview URLs declared off, the gateway's shape.
  const NO_DEV = TWO_ENVS.replaceAll(/^(\[env\.\w+\])$/gm, '$1\nworkers_dev = false\npreview_urls = false');
  const STAGING_LIVE = { pattern: 'staging.example.com/*', script: 'w-staging' };

  it('routes unchanged, nothing else to write: versions, after reading the live triggers', async () => {
    zones['example.com'] = { id: 'z1', routes: [STAGING_LIVE] };
    const result = await run('pre', 'staging', config('cmd-same', NO_DEV));
    expect(result.command).toBe('versions');
    expect(result.lines.at(-1)).toMatch(/^Deploy: wrangler versions upload, then versions deploy at 100%/);
    expect(requests.map((r) => r.url)).toEqual([
      '/zones?name=example.com',
      '/zones/z1/workers/routes',
      '/accounts/acct1/workers/scripts/w-staging/schedules',
      '/accounts/acct1/workers/scripts/w-staging/subdomain',
    ]);
  });

  it('a route difference: deploy, in staging and in production with route-change, with no trigger read', async () => {
    zones['example.com'] = { id: 'z1', routes: [] };
    expect((await run('pre', 'staging', config('cmd-diff-stg', NO_DEV))).command).toBe('deploy');
    const prod = await run('pre', 'production', config('cmd-diff-prod', NO_DEV), true);
    expect(prod.command).toBe('deploy');
    expect(prod.lines.at(-1)).toBe('Deploy: wrangler deploy (routes change).');
    expect(requests.filter((r) => r.url.startsWith('/accounts/'))).toEqual([]);
  });

  it.each([
    ['an env migration', '[[env.staging.migrations]]\ntag = "v1"\nnew_sqlite_classes = ["Room"]', '1 Durable Object migration(s)'],
    ['a queue consumer', '[[env.staging.queues.consumers]]\nqueue = "q"', '1 queue consumer(s)'],
    ['a workflow', '[[env.staging.workflows]]\nname = "wf"\nbinding = "WF"\nclass_name = "Wf"', '1 workflow(s)'],
  ])('%s: deploy, even with routes unchanged', async (_label, block, reason) => {
    zones['example.com'] = { id: 'z1', routes: [STAGING_LIVE] };
    const toml = NO_DEV.replace('[env.production]', `${block}\n[env.production]`);
    const result = await run('pre', 'staging', config(`cmd-${reason.replaceAll(/\W/g, '')}`, toml));
    expect(result.command).toBe('deploy');
    expect(result.lines.at(-1)).toBe(`Deploy: wrangler deploy (${reason} declared).`);
  });

  it('a top-level migration inherited by the environment: deploy', async () => {
    zones['example.com'] = { id: 'z1', routes: [STAGING_LIVE] };
    const toml = NO_DEV.replace('[env.staging]', '[[migrations]]\ntag = "v1"\nnew_sqlite_classes = ["Room"]\n[env.staging]');
    expect((await run('pre', 'staging', config('cmd-top-migration', toml))).command).toBe('deploy');
  });

  it('workers_dev or preview_urls not declared false: deploy', async () => {
    zones['example.com'] = { id: 'z1', routes: [STAGING_LIVE] };
    for (const [name, toml] of [
      ['undeclared', TWO_ENVS],
      ['dev-on', NO_DEV.replace('workers_dev = false', 'workers_dev = true')],
      ['previews-on', NO_DEV.replace('preview_urls = false', 'preview_urls = true')],
    ] as const) {
      const result = await run('pre', 'staging', config(`cmd-subdomain-${name}`, toml));
      expect(result.command, name).toBe('deploy');
      expect(result.lines.at(-1)).toBe('Deploy: wrangler deploy (workers_dev and preview_urls are not both declared false).');
    }
  });

  it('workers.dev or preview URLs on live: deploy, which turns them off', async () => {
    zones['example.com'] = { id: 'z1', routes: [STAGING_LIVE] };
    for (const live of [{ enabled: true }, { previews: true }]) {
      scripts['w-staging'] = live;
      const result = await run('pre', 'staging', config(`cmd-live-${Object.keys(live)[0]}`, NO_DEV));
      expect(result.command).toBe('deploy');
      expect(result.lines.at(-1)).toBe('Deploy: wrangler deploy (workers.dev or preview URLs are on live).');
    }
  });

  it('cron schedules: equal sets give versions, any difference gives deploy', async () => {
    zones['example.com'] = { id: 'z1', routes: [STAGING_LIVE] };
    const withCrons = NO_DEV.replace('[env.production]', '[env.staging.triggers]\ncrons = ["0 4 * * SUN", "*/5 * * * *"]\n[env.production]');
    scripts['w-staging'] = { crons: ['*/5 * * * *', '0 4 * * SUN'] };
    expect((await run('pre', 'staging', config('cmd-crons-same', withCrons))).command).toBe('versions');
    for (const [name, live] of [
      ['changed', ['*/5 * * * *', '0 5 * * SUN']],
      ['added', ['*/5 * * * *']],
      ['removed', ['*/5 * * * *', '0 4 * * SUN', '0 0 * * *']],
    ] as const) {
      scripts['w-staging'] = { crons: [...live] };
      const result = await run('pre', 'staging', config(`cmd-crons-${name}`, withCrons));
      expect(result.command, name).toBe('deploy');
      expect(result.lines.at(-1)).toBe('Deploy: wrangler deploy (cron schedules change).');
    }
    // No `crons` key: wrangler deploy leaves live schedules alone, so they are no reason to run it.
    scripts['w-staging'] = { crons: ['0 4 * * SUN'] };
    expect((await run('pre', 'staging', config('cmd-crons-undeclared', NO_DEV))).command).toBe('versions');
    // An explicit empty list clears them, so live schedules are a difference.
    const emptyCrons = NO_DEV.replace('[env.production]', '[env.staging.triggers]\ncrons = []\n[env.production]');
    const cleared = await run('pre', 'staging', config('cmd-crons-empty', emptyCrons));
    expect(cleared.command).toBe('deploy');
    expect(cleared.lines.at(-1)).toBe('Deploy: wrangler deploy (cron schedules change).');
  });

  // `wrangler deploy` writes the whole route list of its config, so the deploy gets a config without routes only when
  // every one is unchanged: with one added or removed it needs them all.
  it('routes are left out of a wrangler deploy only when none is added or removed', async () => {
    const newCron = NO_DEV.replace('[env.production]', '[env.staging.triggers]\ncrons = ["*/5 * * * *"]\n[env.production]');
    const extra = { pattern: 'staging.example.com/old/*', script: 'w-staging' };
    const result = async (name: string, toml: string, routes: Zone['routes']) => {
      zones['example.com'] = { id: 'z1', routes };
      const { command, leaveRoutesOut } = await run('pre', 'staging', config(`leave-out-${name}`, toml));
      return { command, leaveRoutesOut };
    };
    expect(await result('unchanged', newCron, [STAGING_LIVE])).toEqual({ command: 'deploy', leaveRoutesOut: true });
    expect(await result('added', newCron, [])).toEqual({ command: 'deploy', leaveRoutesOut: false });
    expect(await result('removed', newCron, [STAGING_LIVE, extra])).toEqual({ command: 'deploy', leaveRoutesOut: false });
    // `versions` writes no trigger, so its config stays the declared one.
    expect(await result('versions', NO_DEV, [STAGING_LIVE])).toEqual({ command: 'versions', leaveRoutesOut: false });
  });

  it('a refused trigger read fails the guard, naming Workers Scripts Read', async () => {
    zones['example.com'] = { id: 'z1', routes: [STAGING_LIVE] };
    scripts['w-staging'] = { status: 403 };
    await expect(run('pre', 'staging', config('cmd-read-refused', NO_DEV))).rejects.toThrow(
      /cron schedules of w-staging returned HTTP 403\. The token needs Workers Scripts Read on w-staging/,
    );
  });

  it('post chooses no command', async () => {
    zones['example.com'] = { id: 'z1', routes: [{ pattern: 'staging.example.com/*', script: 'w-staging' }] };
    expect((await run('post', 'staging', config('cmd-post', TWO_ENVS))).command).toBeUndefined();
  });

  // A rendered deployment (gco-platform) names its one env table by the hub's environment code. The guard
  // classes the code through `deploy-environment/environments.mjs`, so `prod` is production.
  const RENDERED_PROD = [
    'name = "w"',
    'main = "x.ts"',
    'compatibility_date = "2026-01-01"',
    '[env.prod]',
    'name = "h-hub-gateway-prod"',
    'routes = [ { pattern = "example.com/*", zone_name = "example.com" } ]',
    '',
  ].join('\n');
  const RENDERED_STG = RENDERED_PROD.replaceAll('prod', 'stg');

  it('prod is production: a difference fails without route-change', async () => {
    zones['example.com'] = { id: 'z1', routes: [] };
    await expect(run('pre', 'prod', config('rendered-prod-diff', RENDERED_PROD))).rejects.toThrow(
      /h-hub-gateway-prod \(--env prod\)[\s\S]*The production routes would change[\s\S]*Nothing has been uploaded/,
    );
    const allowed = await run('pre', 'prod', config('rendered-prod-ok', RENDERED_PROD), true);
    expect(allowed.lines.at(-2)).toBe('The deploy applies this difference.');
  });

  it('stg is staging: the same difference is printed and applied', async () => {
    zones['example.com'] = { id: 'z1', routes: [] };
    const result = await run('pre', 'stg', config('rendered-stg-diff', RENDERED_STG));
    expect(result.lines.join('\n')).toMatch(/To add: example\.com\/\*[\s\S]*The deploy applies this difference/);
  });

  it('an environment that is no deploy environment fails before any request', async () => {
    zones['example.com'] = { id: 'z1', routes: [] };
    for (const environment of ['dev', 'Production', '']) {
      await expect(run('pre', environment, config(`unknown-${environment || 'empty'}`, TWO_ENVS))).rejects.toThrow(
        /is not a deploy environment \(staging, stg, production, prod\)/,
      );
    }
    expect(requests).toEqual([]);
  });

  it('a staging difference passes and is printed', async () => {
    zones['example.com'] = { id: 'z1', routes: [{ pattern: 'old.example.com/*', script: 'w-staging' }] };
    const result = await run('pre', 'staging', config('staging-diff', TWO_ENVS));
    const text = result.lines.join('\n');
    expect(text).toContain('To add: staging.example.com/* (example.com)');
    expect(text).toContain('To remove: old.example.com/* (example.com)');
    expect(result.routes).toEqual([R('staging.example.com/*')]);
  });

  it('a declared pattern another Worker holds fails, in staging too', async () => {
    zones['example.com'] = { id: 'z1', routes: [{ pattern: 'staging.example.com/*', script: 'someone-else' }] };
    await expect(run('pre', 'staging', config('foreign', TWO_ENVS))).rejects.toThrow(
      /"staging\.example\.com\/\*" in example\.com is bound to someone-else, not w-staging/,
    );
  });

  it('sends the token as a bearer credential', async () => {
    zones['example.com'] = { id: 'z1', routes: [] };
    await run('pre', 'staging', config('auth', TWO_ENVS));
    expect(requests.map((r) => r.auth)).toEqual(['Bearer test-token', 'Bearer test-token']);
    expect(requests[0]?.url).toBe('/zones?name=example.com');
  });

  it.each([
    ['returns nothing', undefined, /returned nothing[\s\S]*Zone › Zone › Read on example\.com/],
    ['returns 403', 403, /returned HTTP 403[\s\S]*Zone › Zone › Read on example\.com[\s\S]*code: 9109/],
  ])('a zone lookup that %s fails with the Zone Read message', async (_label, status, message) => {
    if (status !== undefined) zones['example.com'] = { id: 'z1', routes: [], status };
    await expect(run('pre', 'staging', config(`zone-${String(status)}`, TWO_ENVS))).rejects.toThrow(message);
  });

  it('a refused route listing names Workers Routes Read', async () => {
    zones['example.com'] = { id: 'z1', routes: [], routesStatus: 403 };
    await expect(run('pre', 'staging', config('routes-403', TWO_ENVS))).rejects.toThrow(
      /Worker routes of "example\.com" returned HTTP 403[\s\S]*Zone › Workers Routes › Read/,
    );
  });
});

describe('post mode', () => {
  it('passes when live equals declared', async () => {
    zones['example.com'] = { id: 'z1', routes: [{ pattern: 'example.com/*', script: 'w-production' }] };
    const result = await run('post', 'production', config('post-ok', TWO_ENVS));
    expect(result.lines.at(-1)).toBe('Live routes match the declared routes.');
  });

  it('a route left behind by a removal gives the dashboard message', async () => {
    zones['example.com'] = {
      id: 'z1',
      routes: [
        { pattern: 'example.com/*', script: 'w-production' },
        { pattern: 'example.com/old/*', script: 'w-production' },
      ],
    };
    await expect(run('post', 'production', config('post-stale', TWO_ENVS))).rejects.toThrow(
      /no longer declares example\.com\/old\/\* \(example\.com\)[\s\S]*never deletes them[\s\S]*Delete it in the Cloudflare dashboard/,
    );
  });

  it('a declared route that is not live fails', async () => {
    zones['example.com'] = { id: 'z1', routes: [] };
    await expect(run('post', 'production', config('post-missing', TWO_ENVS))).rejects.toThrow(
      /these declared routes are not bound to w-production: example\.com\/\*/,
    );
  });
});

// ---- no route: a Durable Object host, or any config that declares none -------------------------

describe('a config with no route', () => {
  function host(name: string, toml = HOST): string {
    const file = config(name, toml);
    mkdirSync(path.join(path.dirname(file), 'src'), { recursive: true });
    writeFileSync(path.join(path.dirname(file), 'src', 'index.ts'), HOST_ENTRY);
    return file;
  }

  it.each(['staging', 'production'])(
    'a host with a class, a scheduled handler and crons, %s pre: passes with wrangler deploy and no Cloudflare read',
    async (env) => {
      const result = await run('pre', env, host(`host-pre-${env}`));
      expect(result.routes).toEqual([]);
      expect(result.command).toBe('deploy');
      expect(result.lines).toEqual([
        `Worker: host-${env} (--env ${env})`,
        'No route declared, so live routes were not compared.',
        'Deploy: wrangler deploy (1 Durable Object export(s) declared).',
      ]);
      expect(requests).toEqual([]);
    },
  );

  it('a host, post: passes, saying live routes were not compared', async () => {
    const result = await run('post', 'production', host('host-post'));
    expect(result.routes).toEqual([]);
    expect(result.lines.at(-1)).toBe('No route declared, so live routes were not compared.');
    expect(requests).toEqual([]);
  });

  it('neither route nor export: passes, with wrangler deploy', async () => {
    const bare = HOST.replace(/\[exports\.Tenant\]\ntype = "durable-object"\nstorage = "sqlite"\n/, '');
    const result = await run('pre', 'staging', host('host-bare', bare));
    expect(result.command).toBe('deploy');
    expect(result.lines.at(-1)).toMatch(/^Deploy: wrangler deploy \(no route declared/);
    expect(requests).toEqual([]);
  });

  // The guard reads live routes only in the zones the config names. A config that now names none
  // reads none, so the routes it dropped are not seen here: `wrangler deploy` with no route publishes
  // none (wrangler 4.160.1) and leaves them bound. route-guard.mjs's header states the limit.
  it('limit: a config that declares no route is not compared with live routes, so production dropping every route passes', async () => {
    zones['example.com'] = { id: 'z1', routes: [{ pattern: 'example.com/*', script: 'w-production' }] };
    const none = TWO_ENVS.replace('routes = [ { pattern = "example.com/*", zone_name = "example.com" } ]\n', '');
    const result = await run('pre', 'production', config('prod-drop-all', none));
    expect(result.command).toBe('deploy');
    expect(result.lines).toContain('No route declared, so live routes were not compared.');
    expect(result.lines).not.toContain('Live routes already match.');
    expect(requests).toEqual([]);
  });

  it('limit, post: a route still bound to a Worker that now declares none is not reported, and no match is claimed', async () => {
    zones['example.com'] = { id: 'z1', routes: [{ pattern: 'example.com/*', script: 'w-production' }] };
    const none = TWO_ENVS.replace('routes = [ { pattern = "example.com/*", zone_name = "example.com" } ]\n', '');
    const result = await run('post', 'production', config('prod-drop-all-post', none));
    expect(result.routes).toEqual([]);
    expect(result.lines.at(-1)).toBe('No route declared, so live routes were not compared.');
    expect(result.lines).not.toContain('Live routes match the declared routes.');
    expect(requests).toEqual([]);
  });

  it('a host that declares a route is checked as any routed Worker', async () => {
    const routed = HOST.replace('[env.staging]\n', '[env.staging]\nroutes = [ { pattern = "staging.example.com/*", zone_name = "example.com" } ]\n');
    zones['example.com'] = { id: 'z1', routes: [{ pattern: 'staging.example.com/*', script: 'someone-else' }] };
    await expect(run('pre', 'staging', host('host-routed', routed))).rejects.toThrow(/bound to someone-else, not host-staging/);
  });
});

describe("nightale's api config takes the same path as before", () => {
  it('staging, routes unchanged: wrangler deploy for its legacy migration', async () => {
    zones['nightale.co'] = { id: 'zn', routes: [{ pattern: 'staging.nightale.co/api/*', script: 'nightale-api-staging' }] };
    const result = await run('pre', 'staging', config('nightale-api-stg', NIGHTALE_API));
    expect(result.routes).toEqual([R('staging.nightale.co/api/*', 'nightale.co')]);
    expect(result.command).toBe('deploy');
    expect(result.lines).toEqual([
      'Worker: nightale-api-staging (--env staging)',
      'Declared: staging.nightale.co/api/* (nightale.co)',
      'Live routes already match.',
      'Deploy: wrangler deploy (1 Durable Object migration(s) declared).',
    ]);
    expect(requests.map((r) => r.url)).toEqual(['/zones?name=nightale.co', '/zones/zn/workers/routes']);
  });

  it('production: a route change still needs route-change, and post still compares', async () => {
    zones['nightale.co'] = { id: 'zn', routes: [] };
    await expect(run('pre', 'production', config('nightale-api-prod', NIGHTALE_API))).rejects.toThrow(
      /To add: nightale\.co\/api\/\* \(nightale\.co\)[\s\S]*Nothing has been uploaded/,
    );
    await expect(run('post', 'production', config('nightale-api-prod-post', NIGHTALE_API))).rejects.toThrow(
      /not bound to nightale-api-production: nightale\.co\/api\/\*/,
    );
  });
});

// ---- the command line the composite runs ----------------------------------------------------

describe('route-guard.mjs as the composite runs it', () => {
  // Asynchronous: the stand-in Cloudflare lives in this process, so a synchronous child
  // would wait forever on a server that cannot answer.
  async function cli(
    mode: string,
    environment: string,
    configToml: string,
    routeChange = 'false',
    extraEnv: Record<string, string> = {},
    serviceDir?: string,
  ) {
    const dir = serviceDir ?? path.dirname(config(`cli-${mode}-${environment}-${routeChange}`, configToml));
    const outFile = path.join(dir, 'github-output');
    writeFileSync(outFile, '');
    const env = {
      ...process.env,
      READER_DIR: readerDir,
      ENVIRONMENT: environment,
      ROUTE_CHANGE: routeChange,
      CLOUDFLARE_API_TOKEN: 'test-token',
      CLOUDFLARE_API_BASE_URL: base,
      GITHUB_OUTPUT: outFile,
      ...extraEnv,
    };
    try {
      const { stdout } = await promisify(execFile)('node', [GUARD, mode], { cwd: dir, env, encoding: 'utf-8' });
      return { status: 0, out: stdout, outputs: readFileSync(outFile, 'utf-8') };
    } catch (error) {
      const e = error as { code?: unknown; stdout?: string };
      if (typeof e.code !== 'number') throw error;
      return { status: e.code, out: e.stdout ?? '', outputs: readFileSync(outFile, 'utf-8') };
    }
  }

  it('pre: a refused production change exits 1 with ::error:: lines and no routes output', async () => {
    zones['example.com'] = { id: 'z1', routes: [] };
    const r = await cli('pre', 'production', TWO_ENVS);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/^::error::Route guard: .*route-change: true/m);
    expect(r.outputs).toBe('');
  });

  it('pre: unchanged routes exit 0 and write the routes, command and leave-routes-out outputs', async () => {
    zones['example.com'] = { id: 'z1', routes: [{ pattern: 'staging.example.com/*', script: 'w-staging' }] };
    const r = await cli('pre', 'staging', TWO_ENVS.replaceAll(/^(\[env\.\w+\])$/gm, '$1\nworkers_dev = false\npreview_urls = false'));
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toBe('routes=staging.example.com/*\ncommand=versions\nleave-routes-out=false\n');
  });

  it('pre: an empty token stops the deploy, naming the input that names its secret', async () => {
    const r = await cli('pre', 'staging', HOST, 'false', { CLOUDFLARE_API_TOKEN: '' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('the secret the deploy names with `cloudflare-api-token-secret` has no value');
    expect(r.outputs).toBe('');
  });

  it('post: a match exits 0 and writes the routes output', async () => {
    zones['example.com'] = { id: 'z1', routes: [{ pattern: 'staging.example.com/*', script: 'w-staging' }] };
    const r = await cli('post', 'staging', TWO_ENVS);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(/config read by wrangler \d+\.\d+\.\d+/);
    expect(r.outputs).toBe('routes=staging.example.com/*\n');
  });

  it('pre on a host with no route: exits 0, an empty routes output and command deploy', async () => {
    const r = await cli('pre', 'staging', HOST);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('No route declared, so live routes were not compared.');
    expect(r.outputs).toBe('routes=\ncommand=deploy\nleave-routes-out=false\n');
  });

  it.each([
    ['check-routes', 'Check routes'],
    ['deploy-workers', 'Check routes before the deploy'],
    ['deploy-workers', 'Check routes after the deploy'],
  ])('the step of %s "%s", by a symlinked path: it fails on a route that is not live and passes on one that is', async (action, name) => {
    const actions = linkedActions(work);
    const step = (toml: string) =>
      runActionStep(actions, action, name, {
        cwd: path.dirname(config('step', toml)),
        env: {
          READER_DIR: readerDir,
          ENVIRONMENT: 'production',
          ROUTE_CHANGE: 'false',
          CLOUDFLARE_API_TOKEN: 'test-token',
          CLOUDFLARE_API_BASE_URL: base,
        },
      });
    zones['example.com'] = { id: 'z1', routes: [] };
    const refused = await step(TWO_ENVS);
    expect(refused.out).toMatch(/^::error::Route guard: /m);
    expect(refused).toMatchObject({ status: 1, outputs: '' });
    zones['example.com'] = { id: 'z1', routes: [{ pattern: 'example.com/*', script: 'w-production' }] };
    const passed = await step(TWO_ENVS);
    expect(passed.status, passed.out).toBe(0);
    expect(passed.outputs).toMatch(/^routes=example\.com\/\*$/m);
    // A Worker with no route has been checked too: its `routes` is empty, not missing.
    const host = await step(HOST);
    expect(host.status, host.out).toBe(0);
    expect(host.outputs).toMatch(/^routes=$/m);
  });
});

// ---- a Build Output release (a Vite-built website deployed by cf) -----------------------------

/** The entry Worker config of `fixtures/cf-build-output/<env>/`: one fetch trigger on spike.example. */
const FIXTURE = path.join(DEVKIT_ROOT, 'tools/create-gco-app/acceptance/fixtures/cf-build-output');
function workerConfig(env: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(FIXTURE, env, 'workers/default/worker.config.json'), 'utf-8')) as Record<
    string,
    unknown
  >;
}

interface CfGuardModule {
  buildOutputConfig: (worker: unknown) => {
    name?: string;
    routes: unknown[];
    crons: string[];
    workersDev?: boolean;
    previewUrls?: boolean;
    deployOnly: string[];
  };
  CF_DEPLOY: string;
  runGuard: (
    options: Record<string, unknown>,
  ) => Promise<{ lines: string[]; routes: Route[]; command?: string; leaveRoutesOut?: boolean }>;
}
const cfGuard = guard as unknown as CfGuardModule;

function runBuildOutput(mode: 'pre' | 'post', environment: string, worker: unknown, routeChange = false) {
  return cfGuard.runGuard({ mode, environment, routeChange, buildOutput: worker, fetch, token: 'test-token', base });
}

describe('buildOutputConfig', () => {
  it('fetch triggers are routes with their zone; schedules are crons; the URL flags as declared', () => {
    expect(
      cfGuard.buildOutputConfig({
        name: 'w-staging',
        workersDev: false,
        previewUrls: false,
        triggers: [
          { type: 'fetch', pattern: 'staging.example.com/*', zone: 'example.com' },
          { type: 'scheduled', schedule: '0 3 * * *' },
          { type: 'queue', name: 'q' },
        ],
      }),
    ).toEqual({
      name: 'w-staging',
      routes: [R('staging.example.com/*')],
      crons: ['0 3 * * *'],
      workersDev: false,
      previewUrls: false,
      deployOnly: [],
    });
  });

  it('a fetch trigger with no zone keeps no zone_name, and a domain is a custom domain, so checkForms refuses both', () => {
    const config = cfGuard.buildOutputConfig({
      name: 'w',
      triggers: [{ type: 'fetch', pattern: 'example.com/*' }],
      domains: ['app.example.com', { hostname: 'www.example.com', production: true }],
    });
    expect(config.routes).toEqual([
      { pattern: 'example.com/*' },
      { pattern: 'app.example.com', custom_domain: true },
      { pattern: 'www.example.com', custom_domain: true },
    ]);
    expect(guard.checkForms(config.routes).errors).toHaveLength(3);
  });

  it('no triggers: no route, no cron, the URL flags undefined', () => {
    expect(cfGuard.buildOutputConfig({ name: 'w' })).toEqual({
      name: 'w',
      routes: [],
      crons: [],
      workersDev: undefined,
      previewUrls: undefined,
      deployOnly: [],
    });
  });
});

describe('a Build Output release, guarded', () => {
  it('the deploy command is cf deploy --prebuilt --no-provision --force, never a versions upload', () => {
    expect(cfGuard.CF_DEPLOY).toBe('cf deploy --prebuilt --no-provision --force');
    expect(cfGuard.CF_DEPLOY).not.toMatch(/versions/);
  });

  it('pre, routes unchanged: command cf, with no trigger read', async () => {
    zones['spike.example'] = { id: 'z5', routes: [{ pattern: 'staging.spike.example/*', script: 'spk-web-staging' }] };
    const result = await runBuildOutput('pre', 'staging', workerConfig('staging'));
    expect(result.command).toBe('cf');
    expect(result.routes).toEqual([R('staging.spike.example/*', 'spike.example')]);
    expect(result.lines).toEqual([
      'Worker: spk-web-staging (Build Output)',
      'Declared: staging.spike.example/* (spike.example)',
      'Live routes already match.',
      'workers.dev: false, preview URLs: false',
      'Deploy: cf deploy --prebuilt --no-provision --force (writes every trigger but the unchanged routes).',
    ]);
    expect(result.leaveRoutesOut).toBe(true);
    expect(requests.map((r) => r.url)).toEqual(['/zones?name=spike.example', '/zones/z5/workers/routes']);
  });

  it('pre, a staging route difference: printed, command cf, which writes the routes', async () => {
    zones['spike.example'] = { id: 'z5', routes: [] };
    const added = await runBuildOutput('pre', 'staging', workerConfig('staging'));
    expect(added.command).toBe('cf');
    expect(added.leaveRoutesOut).toBe(false);
    expect(added.lines.join('\n')).toMatch(/To add: staging\.spike\.example\/\*[\s\S]*The deploy applies this difference/);
    zones['spike.example'].routes = [
      { pattern: 'staging.spike.example/*', script: 'spk-web-staging' },
      { pattern: 'staging.spike.example/old/*', script: 'spk-web-staging' },
    ];
    const removed = await runBuildOutput('pre', 'staging', workerConfig('staging'));
    expect(removed.leaveRoutesOut).toBe(false);
    expect(removed.lines.join('\n')).toMatch(/To remove: staging\.spike\.example\/old\/\*[\s\S]*writes every trigger the Build Output declares/);
  });

  it('pre, a production route difference is refused without route-change, before any deploy', async () => {
    zones['spike.example'] = { id: 'z5', routes: [] };
    await expect(runBuildOutput('pre', 'production', workerConfig('production'))).rejects.toThrow(
      /To add: spike\.example\/\* \(spike\.example\)[\s\S]*Nothing has been uploaded[\s\S]*route-change: true/,
    );
    const allowed = await runBuildOutput('pre', 'production', workerConfig('production'), true);
    expect(allowed.command).toBe('cf');
  });

  it('pre, a pattern another Worker holds is refused', async () => {
    zones['spike.example'] = { id: 'z5', routes: [{ pattern: 'staging.spike.example/*', script: 'other' }] };
    await expect(runBuildOutput('pre', 'staging', workerConfig('staging'))).rejects.toThrow(/other/);
  });

  it('pre, a custom domain is refused before any Cloudflare read', async () => {
    const worker = { ...workerConfig('staging'), domains: ['app.spike.example'] };
    await expect(runBuildOutput('pre', 'staging', worker)).rejects.toThrow(/app\.spike\.example/);
    expect(requests).toEqual([]);
  });

  it('pre prints declared cron schedules', async () => {
    zones['spike.example'] = { id: 'z5', routes: [{ pattern: 'staging.spike.example/*', script: 'spk-web-staging' }] };
    const worker = workerConfig('staging');
    worker['triggers'] = [...(worker['triggers'] as unknown[]), { type: 'scheduled', schedule: '*/5 * * * *' }];
    const result = await runBuildOutput('pre', 'staging', worker);
    expect(result.lines).toContain('Cron schedules: */5 * * * *');
  });

  it('post: live equal to declared passes; a declared route not live fails', async () => {
    zones['spike.example'] = { id: 'z5', routes: [{ pattern: 'staging.spike.example/*', script: 'spk-web-staging' }] };
    const result = await runBuildOutput('post', 'staging', workerConfig('staging'));
    expect(result.command).toBeUndefined();
    zones['spike.example'] = { id: 'z5', routes: [] };
    await expect(runBuildOutput('post', 'staging', workerConfig('staging'))).rejects.toThrow(/staging\.spike\.example/);
  });

  it('a Worker config with no name fails', async () => {
    await expect(runBuildOutput('pre', 'staging', { triggers: [] })).rejects.toThrow(/Build Output resolves to no Worker name/);
  });

  it('the command line: BUILD_OUTPUT is read with no wrangler reader, writing routes and command cf', async () => {
    const deployDir = path.join(work, 'cli-cf', 'gco-cf-deploy');
    const buildOutput = path.join(deployDir, '.cloudflare', 'output', 'v1');
    mkdirSync(path.join(buildOutput, 'workers', 'default'), { recursive: true });
    writeFileSync(path.join(buildOutput, 'workers', 'default', 'worker.config.json'), JSON.stringify(workerConfig('staging')));
    zones['spike.example'] = { id: 'z5', routes: [{ pattern: 'staging.spike.example/*', script: 'spk-web-staging' }] };
    const outFile = path.join(deployDir, '..', 'github-output');
    writeFileSync(outFile, '');
    const { stdout } = await promisify(execFile)('node', [GUARD, 'pre'], {
      cwd: deployDir,
      env: {
        ...process.env,
        READER_DIR: '',
        ENVIRONMENT: 'staging',
        ROUTE_CHANGE: 'false',
        CLOUDFLARE_API_TOKEN: 'test-token',
        CLOUDFLARE_API_BASE_URL: base,
        GITHUB_OUTPUT: outFile,
        BUILD_OUTPUT: buildOutput,
      },
      encoding: 'utf-8',
    });
    expect(stdout).toContain('Route guard (pre), config read from');
    expect(readFileSync(outFile, 'utf-8')).toBe('routes=staging.spike.example/*\ncommand=cf\nleave-routes-out=true\n');
  });
});
