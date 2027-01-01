/**
 * UNIT — the deploy action's set, its production tag check and its step (`.github/actions/deploy/src/set.ts`,
 * `resolve.ts`, `deploy.ts`).
 *
 * Each runs against a fixture checkout (release-please config and manifest, a Go service, a Postgres database
 * package, a frontend) and a fake GitHub API and GHCR behind an injected `fetch`. The step's deploys go
 * through a local fake door.
 *
 * The red cases each block exists for: a package left out of the set (a web release without its migration
 * image, or a database release alone deploying one image); a set with an unreleased package deploying part of
 * itself; a production dispatch gated on its staging run, or reaching a door before its images are known; the
 * step calling the door without the client's own User-Agent.
 */

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { USER_AGENT, run } from '../../../../.github/actions/deploy/src/deploy.ts';
import { resolveTag } from '../../../../.github/actions/deploy/src/resolve.ts';
import { readSet, SetError, type Registry } from '../../../../.github/actions/deploy/src/set.ts';
import { linkedActions, runActionStep } from '../harness/action-step.js';

const REPOSITORY = 'galanov-and-co/gco-app-stub';
const WEB = 'ghcr.io/galanov-and-co/gco-app-stub/go-web';
const MIGRATION = 'ghcr.io/galanov-and-co/gco-app-stub/postgres-app_stub';

interface FakeHub {
  /** Git tags the repository holds. */
  tags: Set<string>;
  /** GitHub releases the repository holds. */
  releases: Set<string>;
  /** `image:tag` → manifest body GHCR holds. */
  manifests: Map<string, string>;
  calls: string[];
}

function digestOf(body: string): string {
  return `sha256:${createHash('sha256').update(body).digest('hex')}`;
}

function fakeFetch(hub: FakeHub): Registry['fetch'] {
  return (input) => Promise.resolve(answer(hub, input));
}

function answer(hub: FakeHub, input: string): Response {
  hub.calls.push(input);
  const url = new URL(input);
  const tag = /\/repos\/[^/]+\/[^/]+\/git\/ref\/tags\/(.+)$/.exec(url.pathname);
  if (tag) return new Response('{}', { status: hub.tags.has(decodeURIComponent(tag[1] ?? '')) ? 200 : 404 });
  const release = /\/repos\/[^/]+\/[^/]+\/releases\/tags\/(.+)$/.exec(url.pathname);
  if (release) {
    return new Response('{}', { status: hub.releases.has(decodeURIComponent(release[1] ?? '')) ? 200 : 404 });
  }
  if (url.pathname === '/token') return Response.json({ token: 'pull' });
  const manifest = /^\/v2\/(.+)\/manifests\/(.+)$/.exec(url.pathname);
  if (manifest) {
    const body = hub.manifests.get(`ghcr.io/${manifest[1] ?? ''}:${decodeURIComponent(manifest[2] ?? '')}`);
    if (body === undefined) return new Response('', { status: 404 });
    return new Response(body, { status: 200, headers: { 'docker-content-digest': digestOf(body) } });
  }
  if (url.searchParams.has('audience')) return Response.json({ value: 'oidc-token' });
  return new Response('', { status: 599 });
}

let root: string;
let hub: FakeHub;

/** The fixture checkout: web 1.4.0 (Go), app_stub 1.2.0 (Postgres), a frontend that publishes no image. */
async function checkout(manifest: Record<string, string> = {}): Promise<void> {
  const files: Record<string, string> = {
    '.github/release-please-config.json': JSON.stringify({
      packages: {
        'server/web': { component: 'go-web' },
        'server/postgres/app_stub': { component: 'postgres-app_stub' },
        'frontend/site': { component: 'site' },
      },
    }),
    '.release-please-manifest.json': JSON.stringify({
      'server/web': '1.4.0',
      'server/postgres/app_stub': '1.2.0',
      'frontend/site': '2.0.0',
      ...manifest,
    }),
    'server/web/go.mod': 'module example.test/web\n',
    'server/postgres/app_stub/package.json': '{}',
    'server/postgres/app_stub/Dockerfile': 'FROM scratch\n',
    'frontend/site/package.json': '{}',
  };
  for (const [file, body] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), body);
  }
}

/** Every package released and both images held. */
function released(): void {
  hub.tags = new Set(['go-web-v1.4.0', 'postgres-app_stub-v1.2.0', 'site-v2.0.0']);
  hub.releases = new Set(hub.tags);
  hub.manifests = new Map([
    [`${WEB}:1.4.0`, '{"web":"1.4.0"}'],
    [`${MIGRATION}:1.2.0`, '{"migration":"1.2.0"}'],
  ]);
}

function registry(): Registry {
  return { repository: REPOSITORY, token: 'job-token', userAgent: USER_AGENT, fetch: fakeFetch(hub) };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'devkit-deploy-set-'));
  hub = { tags: new Set(), releases: new Set(), manifests: new Map(), calls: [] };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('set.ts — the whole set', () => {
  it('a web release carries the migration image at its manifest version', async () => {
    await checkout();
    released();
    const set = await readSet(root, registry());
    expect(set.complete).toBe(true);
    if (!set.complete) return;
    expect(set.images).toEqual([
      `${MIGRATION}@${digestOf('{"migration":"1.2.0"}')}`,
      `${WEB}@${digestOf('{"web":"1.4.0"}')}`,
    ]);
    // The frontend publishes no image, so it is not in the set.
    expect(set.packages.map((p) => p.path)).toEqual(['server/postgres/app_stub', 'server/web']);
  });

  it('a database package release alone yields the whole set', async () => {
    // Only the database moved: 1.3.0 is released, web stays at its own 1.4.0.
    await checkout({ 'server/postgres/app_stub': '1.3.0' });
    released();
    hub.tags.add('postgres-app_stub-v1.3.0');
    hub.manifests.set(`${MIGRATION}:1.3.0`, '{"migration":"1.3.0"}');
    const set = await readSet(root, registry());
    expect(set.complete && set.images).toEqual([
      `${MIGRATION}@${digestOf('{"migration":"1.3.0"}')}`,
      `${WEB}@${digestOf('{"web":"1.4.0"}')}`,
    ]);
  });

  it('a package with no release yet deploys nothing and names it', async () => {
    await checkout();
    released();
    hub.tags.delete('postgres-app_stub-v1.2.0');
    const set = await readSet(root, registry());
    expect(set.complete).toBe(false);
    if (set.complete) return;
    expect(set.waiting.map((p) => p.releaseTag)).toEqual(['postgres-app_stub-v1.2.0']);
    // Nothing is read from GHCR for an incomplete set.
    expect(hub.calls.some((c) => c.includes('/manifests/'))).toBe(false);
  });

  it('a released version GHCR no longer holds is an error naming it', async () => {
    await checkout();
    released();
    hub.manifests.delete(`${WEB}:1.4.0`);
    await expect(readSet(root, registry())).rejects.toThrow(
      new SetError(`go-web 1.4.0 was released (go-web-v1.4.0), but GHCR no longer holds ${WEB}:1.4.0`),
    );
  });

  it('every request carries the client User-Agent', async () => {
    await checkout();
    released();
    const agents: (string | null)[] = [];
    const inner = fakeFetch(hub);
    await readSet(root, {
      ...registry(),
      fetch: async (input, init) => {
        agents.push(new Headers(init?.headers).get('user-agent'));
        return inner(input, init);
      },
    });
    expect(agents.length).toBeGreaterThan(0);
    expect(new Set(agents)).toEqual(new Set([USER_AGENT]));
  });
});

describe('resolve.ts — the production tag check', () => {
  it('admits a release tag whatever its staging run did: it never reads a run', async () => {
    await checkout();
    released();
    const resolved = await resolveTag(root, registry(), 'go-web-v1.4.0');
    expect(resolved.images).toHaveLength(2);
    expect(hub.calls.some((c) => c.includes('/actions/'))).toBe(false);
  });

  it('refuses a tag with no release, before reading the set', async () => {
    await checkout();
    released();
    hub.releases.delete('go-web-v1.4.0');
    await expect(resolveTag(root, registry(), 'go-web-v1.4.0')).rejects.toThrow(
      `${REPOSITORY} has no release go-web-v1.4.0`,
    );
    expect(hub.calls.some((c) => c.includes('ghcr') || c.includes('/v2/') || c.includes('/git/ref/'))).toBe(false);
  });

  it('refuses a name that is not a release tag without a request', async () => {
    await checkout();
    await expect(resolveTag(root, registry(), 'main')).rejects.toThrow('is not a release tag');
    expect(hub.calls).toEqual([]);
  });

  it('refuses a tag whose set is incomplete, naming the package', async () => {
    await checkout();
    released();
    hub.tags.delete('postgres-app_stub-v1.2.0');
    await expect(resolveTag(root, registry(), 'go-web-v1.4.0')).rejects.toThrow(
      'postgres-app_stub (server/postgres/app_stub) had no release yet',
    );
  });

  it('refuses a tag whose image version GHCR no longer holds', async () => {
    await checkout();
    released();
    hub.manifests.delete(`${MIGRATION}:1.2.0`);
    await expect(resolveTag(root, registry(), 'go-web-v1.4.0')).rejects.toThrow('GHCR no longer holds');
  });
});

describe('deploy.ts — the step', () => {
  let server: Server | undefined;
  let doorAgents: (string | undefined)[] = [];
  let printed: string[] = [];
  let outputFile: string;
  let summaryFile: string;

  afterEach(async () => {
    await new Promise<void>((resolve) => {
      if (server === undefined) resolve();
      else server.close(() => resolve());
    });
    server = undefined;
  });

  /** A fake door: GET /ready answers ready, POST /deploy streams an attempt and `result`. */
  async function door(result: 'succeeded' | 'failed'): Promise<URL> {
    doorAgents = [];
    server = createServer((req: IncomingMessage, res) => {
      doorAgents.push(req.headers['user-agent']);
      req.resume();
      req.on('end', () => {
        if (req.url === '/ready') {
          res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ready"}');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.write('{"attempt":42}\n');
        res.end(`{"result":"${result}","reason":"${result === 'failed' ? 'migration failed' : ''}"}\n`);
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return new URL(`http://127.0.0.1:${String(port)}`);
  }

  async function step(env: Record<string, string>, origin?: URL): Promise<number> {
    printed = [];
    outputFile = path.join(root, 'output');
    summaryFile = path.join(root, 'summary');
    await writeFile(outputFile, '');
    await writeFile(summaryFile, '');
    return run({
      env: {
        GITHUB_OUTPUT: outputFile,
        GITHUB_STEP_SUMMARY: summaryFile,
        GITHUB_REPOSITORY: REPOSITORY,
        GITHUB_TOKEN: 'job-token',
        ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.example.test/?x=1',
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
        MODE: 'deploy',
        DOOR: 'svc-deploy-stg.example.test',
        TENANT: 'app-stub',
        TAG: 'go-web-v1.4.0',
        ACCESS_CLIENT_ID: 'id',
        ACCESS_CLIENT_SECRET: 'secret',
        ...env,
      },
      print: (line) => printed.push(line),
      fetch: fakeFetch(hub),
      cwd: root,
      origin: () => {
        if (origin === undefined) throw new Error('the door was called');
        return origin;
      },
    });
  }

  it('deploys the set read at the checkout with its own User-Agent, and writes succeeded', async () => {
    await checkout();
    released();
    const code = await step({}, await door('succeeded'));
    expect(code).toBe(0);
    expect(doorAgents).toEqual([USER_AGENT, USER_AGENT]);
    expect(await readFile(outputFile, 'utf8')).toBe('outcome=succeeded\nattempt=42\n');
    expect(printed).toContain('::add-mask::oidc-token');
  });

  it('a set waiting for a first release writes incomplete, exits 0 and calls no door', async () => {
    await checkout();
    released();
    hub.tags.delete('postgres-app_stub-v1.2.0');
    const code = await step({});
    expect(code).toBe(0);
    expect(await readFile(outputFile, 'utf8')).toBe('outcome=incomplete\nattempt=\n');
    expect(printed.join('\n')).toContain('postgres-app_stub (server/postgres/app_stub, postgres-app_stub-v1.2.0)');
  });

  it("the action's step, by a symlinked path, fails without a door and passes on the outcome it wrote", async () => {
    await checkout();
    // A GitHub that holds no tag: every package waits for its first release, so no door is called.
    server = createServer((_req, res) => res.writeHead(404).end());
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const actions = linkedActions(root);
    const deploy = (DOOR: string) =>
      runActionStep(actions, 'deploy', 'Deploy through the door', {
        cwd: root,
        env: {
          MODE: 'deploy',
          DOOR,
          TENANT: 'app-stub',
          TAG: 'go-web-v1.4.0',
          ACCESS_CLIENT_ID: 'id',
          ACCESS_CLIENT_SECRET: 'secret',
          GITHUB_API_URL: `http://127.0.0.1:${String((server?.address() as AddressInfo).port)}`,
          GITHUB_REPOSITORY: REPOSITORY,
          GITHUB_TOKEN: 'job-token',
        },
      });
    const refused = await deploy('');
    expect(refused.out).toMatch(/^::error title=Deploy::DOOR is empty/m);
    expect(refused).toMatchObject({ status: 1, outputs: '' });
    expect(await deploy('svc-deploy-stg.example.test')).toMatchObject({ status: 0, outputs: 'outcome=incomplete\nattempt=\n' });
  });

  it("the action's step in resolve mode, by a symlinked path, passes on the images it wrote", async () => {
    await checkout();
    // A GitHub that holds every tag and release, and a GHCR whose every manifest is `{}`.
    const preload = path.join(root, 'fetch.mjs');
    await writeFile(
      preload,
      "globalThis.fetch = async (url) => String(url).includes('/token?') ? Response.json({ token: 'pull' }) : new Response('{}');\n",
    );
    const resolved = await runActionStep(linkedActions(root), 'deploy', 'Deploy through the door', {
      cwd: root,
      env: {
        NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
        MODE: 'resolve',
        TAG: 'go-web-v1.4.0',
        GITHUB_REPOSITORY: REPOSITORY,
        GITHUB_TOKEN: 'job-token',
      },
    });
    expect(resolved.status, resolved.out).toBe(0);
    const images = [`${WEB}@${digestOf('{}')}`, `${MIGRATION}@${digestOf('{}')}`];
    const written = /^images=(.*)$/m.exec(resolved.outputs)?.[1] ?? '[]';
    expect((JSON.parse(written) as string[]).sort()).toEqual(images);
  });

  it('a failed deploy fails the step and names the attempt and gco-deployer status', async () => {
    await checkout();
    const images = JSON.stringify([`${WEB}@sha256:${'b'.repeat(64)}`]);
    const code = await step({ IMAGES: images }, await door('failed'));
    expect(code).toBe(1);
    expect(await readFile(outputFile, 'utf8')).toBe('outcome=failed\nattempt=42\n');
    const summary = await readFile(summaryFile, 'utf8');
    expect(summary).toContain('gco-deployer status');
    expect(summary).toContain('attempt 42');
    expect(printed.some((l) => l.startsWith('::error title=Deploy failed::') && l.includes('attempt 42'))).toBe(true);
  });

  it("Access refusing the door token fails the step, and no caller value from Access's body reaches the log", async () => {
    await checkout();
    const callerValues = ['198.51.100.7', '3f2504e0-4f89-41d3-9a0c-0305e82c3301', 'deadbeef'.repeat(4)];
    server = createServer((req: IncomingMessage, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(403, { 'content-type': 'application/json', 'cf-access-aud': 'aud' });
        res.end(JSON.stringify({ status_code: 403, ip_address: callerValues[0], device_id: callerValues[1], gateway_account_id: callerValues[2] }));
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const images = JSON.stringify([`${WEB}@sha256:${'b'.repeat(64)}`]);
    const code = await step({ IMAGES: images }, new URL(`http://127.0.0.1:${String(port)}`));
    expect(code).toBe(1);
    const log = `${printed.join('\n')}\n${await readFile(summaryFile, 'utf8')}`;
    for (const value of callerValues) expect(log).not.toContain(value);
    expect(printed).toContain('::error title=Deploy failed::GET /ready: HTTP 403 refused by Access');
  });

  it.each([
    ['DOOR', 'GCO_DEPLOY_DOOR'],
    ['TENANT', 'GCO_APP'],
    ['ACCESS_CLIENT_ID', 'GCO_DEPLOY_SECRETS'],
    ['ACCESS_CLIENT_SECRET', 'GCO_DEPLOY_SECRETS'],
  ])('an empty %s fails before any door, naming %s', async (name, variable) => {
    await checkout();
    const code = await step({ [name]: '' });
    expect(code).toBe(1);
    expect(printed.join('\n')).toContain(variable);
  });

  it('refuses IMAGES that are not digests, before any door', async () => {
    await checkout();
    const code = await step({ IMAGES: JSON.stringify([`${WEB}:1.4.0`]) });
    expect(code).toBe(1);
    expect(printed.join('\n')).toContain('not <repository>@sha256:<64 hex>');
  });

  it('resolve mode writes the images and calls no door', async () => {
    await checkout();
    released();
    const code = await step({ MODE: 'resolve' });
    expect(code).toBe(0);
    const images = /^images=(.*)$/m.exec(await readFile(outputFile, 'utf8'))?.[1] ?? '';
    expect(JSON.parse(images)).toHaveLength(2);
  });
});
