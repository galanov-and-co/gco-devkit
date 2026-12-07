/**
 * The scaffolded Postgres service's healthcheck (gco-devkit#1255). `schemas-<db>` waits on it with
 * `service_healthy` (pinned in `add.integration.test.ts`), then connects over TCP. On a fresh
 * volume, the postgres image's entrypoint first runs a temporary server that listens only on the
 * unix socket, stops it, then starts the real one. A socket probe passes against that temporary
 * server, so the service can turn healthy while TCP is still refused, and `schemas-<db>` fails
 * with psql exit 2. A TCP probe can only pass against the real server.
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { Component } from '../../engine/template.js';
import { TEMPLATES_DIR } from '../templates-dir.js';
import { updateCompose, updateComposeForComponent, updateComposeForDatabase } from './compose.js';

let root: string | undefined;

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

describe('the scaffolded Postgres healthcheck', () => {
  it('probes the dev database and role over TCP, which the init-time server never listens on', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'cga-compose-pg-'));
    await updateComposeForDatabase(root, {
      type: 'postgres',
      name: 'main',
      path: 'server/postgres/main',
      schemas: ['main'],
    });
    const { services } = parseYaml(await readFile(path.join(root, 'compose.yaml'), 'utf-8')) as {
      services: Record<string, Record<string, unknown>>;
    };
    expect((services['postgres-main']!['healthcheck'] as Record<string, unknown>)['test']).toEqual([
      'CMD-SHELL',
      'pg_isready -h 127.0.0.1 -p 5432 -U app -d main_dev',
    ]);
  });
});

describe('a worker service keyed on role and bindings', () => {
  type Service = Record<string, unknown> & {
    labels?: string[];
    command?: string[];
    healthcheck?: { test: string[] };
    develop?: { watch: { action: string; path: string; target?: string }[] };
  };

  const tenant: Component = { name: 'tenant', type: 'worker', path: 'edge/workers/tenant', role: 'durable-object', classes: ['Tenant'] };
  const ledger: Component = {
    name: 'ledger',
    type: 'worker',
    path: 'edge/workers/ledger',
    role: 'durable-object',
    classes: ['Ledger'],
    i18n: true,
  };
  const api: Component = { name: 'api', type: 'worker', path: 'edge/workers/api' };

  async function servicesAfter(steps: (r: string) => Promise<unknown>): Promise<Record<string, Service>> {
    root = await mkdtemp(path.join(tmpdir(), 'cga-compose-worker-'));
    await steps(root);
    return (parseYaml(await readFile(path.join(root, 'compose.yaml'), 'utf-8')) as { services: Record<string, Service> })
      .services;
  }

  /** The probe a healthcheck runs, executed with `node -e` against `port` on loopback; resolves to its exit code. */
  async function probeExit(test: string[], listen: boolean): Promise<number | null> {
    expect(test.slice(0, 3)).toEqual(['CMD', 'node', '-e']);
    const server = createServer((socket) => socket.end());
    if (listen) await new Promise<void>((resolve) => server.listen(8787, '127.0.0.1', resolve));
    try {
      const child = spawnSync(process.execPath, ['-e', test[3]!], { timeout: 10_000 });
      return child.status;
    } finally {
      if (listen) await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it('gives a host no Traefik route and a TCP healthcheck on its port, and no command of its own', async () => {
    const services = await servicesAfter((r) => updateCompose(r, tenant, [], [tenant]));
    const host = services['worker-tenant']!;
    expect(host.labels).toBeUndefined();
    expect(host.command).toBeUndefined();
    const test = host.healthcheck!.test;
    expect(test[3]).toContain("require('node:net').connect(8787, '127.0.0.1')");
    expect(test[3]).not.toContain('fetch(');
    // The probe passes on a listening port and fails on a closed one.
    expect(await probeExit(test, true)).toBe(0);
    expect(await probeExit(test, false)).toBe(1);
  });

  it('keeps an HTTP worker with no host binding as it was: routed, health fetched, no command', async () => {
    const services = await servicesAfter((r) => updateCompose(r, api, [], [api]));
    const worker = services['worker-api']!;
    expect(Object.keys(worker)).toEqual(['build', 'labels', 'healthcheck', 'volumes', 'develop']);
    expect(worker.labels).toContain('traefik.enable=true');
    expect(worker.healthcheck!.test[3]).toContain("fetch('http://127.0.0.1:8787/edge/api/health')");
    expect(worker.command).toBeUndefined();
    expect(worker.develop!.watch.filter((w) => w.action === 'sync').map((w) => w.path)).toEqual(['./edge/workers/api/src']);
  });

  it.each([
    ['a plain host', tenant],
    ['a localized host', ledger],
  ])('re-emits a caller of %s with its -c and a watch rule for its src', async (_label, bound) => {
    const caller: Component = { ...api, bindings: [{ kind: 'durable-object', to: bound.name, class: bound.classes![0]! }] };
    const services = await servicesAfter(async (r) => {
      await updateCompose(r, bound, [], [bound]);
      await updateCompose(r, api, [], [bound, api]);
      await updateComposeForComponent(r, caller, [], [bound, caller]);
    });
    const worker = services['worker-api']!;
    expect(worker.command).toEqual([
      'pnpm',
      'wrangler',
      'dev',
      '--local',
      '--ip',
      '0.0.0.0',
      '--persist-to',
      '/app/edge/.wrangler',
      '-c',
      'wrangler.toml',
      '-c',
      `../${bound.name}/wrangler.toml`,
    ]);
    // The command restates the worker Dockerfile's CMD before its `-c` flags: a CMD change must move both.
    const dockerfile = await readFile(path.join(TEMPLATES_DIR, 'components/worker/base/Dockerfile.eta'), 'utf-8');
    const cmd = JSON.parse(/^CMD (\[.*\])$/m.exec(dockerfile)![1]!) as string[];
    expect(worker.command!.slice(0, cmd.length)).toEqual(cmd);
    expect(worker.develop!.watch.filter((w) => w.action === 'sync')).toEqual([
      { action: 'sync', path: './edge/workers/api/src', target: '/app/edge/workers/api/src' },
      { action: 'sync', path: `./${bound.path}/src`, target: `/app/${bound.path}/src` },
    ]);
    // The caller keeps its own route and health fetch; the host's service is untouched.
    expect(worker.labels).toContain('traefik.enable=true');
    expect(services[`worker-${bound.name}`]!.labels).toBeUndefined();
  });

  it('names each bound host once, in binding order, and no -c for a service binding or a D1', async () => {
    const web: Component = { name: 'web', type: 'worker', path: 'edge/workers/web' };
    const all = [tenant, ledger, web];
    const caller: Component = {
      ...api,
      bindings: [
        { kind: 'durable-object', to: 'ledger', class: 'Ledger' },
        { kind: 'worker', to: 'web' },
        { kind: 'd1', to: 'main' },
        { kind: 'durable-object', to: 'tenant', class: 'Tenant' },
        { kind: 'durable-object', to: 'ledger', class: 'Audit' },
      ],
    };
    const services = await servicesAfter((r) => updateComposeForComponent(r, caller, [], [...all, caller]));
    expect(services['worker-api']!.command!.slice(8)).toEqual([
      '-c',
      'wrangler.toml',
      '-c',
      '../ledger/wrangler.toml',
      '-c',
      '../tenant/wrangler.toml',
    ]);
    const gateway: Component = { ...api, bindings: [{ kind: 'worker', to: 'web' }] };
    const plain = await servicesAfter((r) => updateComposeForComponent(r, gateway, [], [web, gateway]));
    expect(plain['worker-api']!.command).toBeUndefined();
  });
});
