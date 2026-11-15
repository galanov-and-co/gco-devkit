/**
 * The scaffolded Postgres service's healthcheck (gco-devkit#1255). `schemas-<db>` waits on it with
 * `service_healthy` (pinned in `add.integration.test.ts`), then connects over TCP. On a fresh
 * volume, the postgres image's entrypoint first runs a temporary server that listens only on the
 * unix socket, stops it, then starts the real one. A socket probe passes against that temporary
 * server, so the service can turn healthy while TCP is still refused, and `schemas-<db>` fails
 * with psql exit 2. A TCP probe can only pass against the real server.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { updateComposeForDatabase } from './compose.js';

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
