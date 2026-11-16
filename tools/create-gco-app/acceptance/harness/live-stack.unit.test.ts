import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { liveStackProjectName, publishedPeerRange, startLiveStack } from './live-stack.js';

// The real composeBuildEnv, with a hook to stand for the time its engine turn takes.
const turn = vi.hoisted(() => ({ before: undefined as (() => void) | undefined }));
vi.mock('./compose-build-env.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./compose-build-env.js')>();
  return {
    ...real,
    composeBuildEnv: async () => {
      turn.before?.();
      return real.composeBuildEnv();
    },
  };
});

// A `docker` on PATH that logs each call and answers it from the environment:
// `version --short` prints FAKE_COMPOSE_VERSION and is not logged,
// `config` prints the services, a `build` naming FAKE_DOCKER_FAIL fails, one
// naming FAKE_DOCKER_HANG sleeps until the harness kills it, `up` fails when
// FAKE_DOCKER_UP_FAIL is set, `logs` prints its services, the rest succeed.
// A build naming FAKE_DOCKER_PROMPT reads stdin and fails when it gets none.
// Every build also logs BUILDX_BAKE_ENTITLEMENTS_FS as it saw it (gco-devkit#1100).
const FAKE_DOCKER = `#!/bin/sh
if [ "$*" = "compose version --short" ]; then
  echo "$FAKE_COMPOSE_VERSION"
  exit 0
fi
printf '%s\\n' "$*" >> "$FAKE_DOCKER_LOG"
case " $* " in
  *" build "*) printf '%s | %s\\n' "$*" "\${BUILDX_BAKE_ENTITLEMENTS_FS-<unset>}" >> "$FAKE_DOCKER_ENV_LOG" ;;
esac
case " $* " in
  *" config "*) cat "$FAKE_DOCKER_CONFIG" ;;
  *" up "*) [ -n "$FAKE_DOCKER_UP_FAIL" ] && { echo 'service "schemas-main" didn'"'"'t complete successfully: exit 2' >&2; exit 1; } ;;
  *" logs "*) echo "logs of: $(echo "$*" | sed 's/.* --tail 200 //')" ;;
  *" build "*)
    for a in "$@"; do
      [ "$a" = "$FAKE_DOCKER_FAIL" ] && { echo "failed to solve: $a" >&2; exit 1; }
      [ "$a" = "$FAKE_DOCKER_HANG" ] && exec sleep 30
      [ "$a" = "$FAKE_DOCKER_PROMPT" ] && { read -r answer || { echo "build prompt got no input: $a" >&2; exit 3; }; }
    done ;;
esac
exit 0
`;

// Three built services among two pulled ones, in the order `compose config` lists them.
const SERVICES = {
  services: {
    traefik: { image: 'traefik:v3' },
    'frontend-main': { build: { context: '.' } },
    'worker-api': { build: { context: '.' } },
    postgres: { image: 'postgres:17-alpine' },
    'go-server': { build: { context: '.' } },
  },
};

// One routed, healthchecked service, so the route wait after `up` has a path to
// poll: /server/health, from its router PathPrefix.
const COMPOSE = `
services:
  go-server:
    labels:
      - traefik.enable=true
      - traefik.http.routers.go-server.rule=PathPrefix(\`/server\`)
    healthcheck:
      test: ['CMD', 'healthcheck']
`;

let dir: string;
let projectDir: string;
let server: Server;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'live-stack-unit-'));
  projectDir = path.join(dir, 'app');
  const bin = path.join(dir, 'bin');
  await Promise.all([mkdir(projectDir), mkdir(bin)]);
  await writeFile(path.join(bin, 'docker'), FAKE_DOCKER);
  await chmod(path.join(bin, 'docker'), 0o755);
  await writeFile(path.join(dir, 'config.json'), JSON.stringify(SERVICES));
  await writeFile(path.join(projectDir, 'compose.yaml'), COMPOSE);
  server = createServer((_request, response) => response.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env['PATH'] ?? ''}`);
  vi.stubEnv('FAKE_DOCKER_LOG', path.join(dir, 'calls.log'));
  vi.stubEnv('FAKE_DOCKER_CONFIG', path.join(dir, 'config.json'));
  vi.stubEnv('FAKE_DOCKER_FAIL', '');
  vi.stubEnv('FAKE_DOCKER_HANG', '');
  vi.stubEnv('FAKE_DOCKER_PROMPT', '');
  vi.stubEnv('FAKE_DOCKER_UP_FAIL', '');
  vi.stubEnv('FAKE_DOCKER_ENV_LOG', path.join(dir, 'env.log'));
  vi.stubEnv('FAKE_COMPOSE_VERSION', '5.7.0');
  vi.stubEnv('BUILDX_BAKE_ENTITLEMENTS_FS', undefined);
  vi.stubEnv('HOST_PORT', String((server.address() as AddressInfo).port));
  vi.stubEnv('GCO_ACCEPTANCE_LIVE_STACK_BUILD_CONCURRENCY', '1');
});

afterEach(async () => {
  turn.before = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

/** The logged calls, without the `compose -p <project> -f … -f …` prefix every call shares. */
async function calls(): Promise<string[]> {
  const prefix =
    `compose -p ${liveStackProjectName(projectDir)} ` +
    '-f compose.yaml -f compose.acceptance.yaml ';
  const lines = (await readFile(path.join(dir, 'calls.log'), 'utf-8')).trim().split('\n');
  return lines.map((line) => (line.startsWith(prefix) ? line.slice(prefix.length) : line));
}

describe('startLiveStack builds before it starts', () => {
  it('builds each built service on its own, then starts without building', async () => {
    await startLiveStack(projectDir, { timeoutMs: 30_000, routeTimeoutMs: 5_000 });
    expect(await calls()).toEqual([
      'config --format json',
      'build frontend-main',
      'build worker-api',
      'build go-server',
      'up -d --wait --no-build',
    ]);
  });

  // TEMPORARY with the workaround (gco-devkit#1100), retired by gco-devkit#1109.
  it.each([
    ['5.6.1', '0'],
    ['5.3.1', '0'],
    ['5.7.0', '<unset>'],
  ])('on Compose %s every build sees BUILDX_BAKE_ENTITLEMENTS_FS=%s', async (version, seen) => {
    vi.stubEnv('FAKE_COMPOSE_VERSION', version);
    await startLiveStack(projectDir, { timeoutMs: 30_000, routeTimeoutMs: 5_000 });
    const envLog = (await readFile(path.join(dir, 'env.log'), 'utf-8')).trim().split('\n');
    expect(envLog).toHaveLength(3);
    for (const line of envLog) expect(line.endsWith(` | ${seen}`), line).toBe(true);
  });

  it('builds in batches of the configured concurrency', async () => {
    vi.stubEnv('GCO_ACCEPTANCE_LIVE_STACK_BUILD_CONCURRENCY', '2');
    await startLiveStack(projectDir, { timeoutMs: 30_000, routeTimeoutMs: 5_000 });
    expect(await calls()).toEqual([
      'config --format json',
      'build frontend-main worker-api',
      'build go-server',
      'up -d --wait --no-build',
    ]);
  });

  it('stops at a failed build, naming the service, and never starts the stack', async () => {
    vi.stubEnv('FAKE_DOCKER_FAIL', 'worker-api');
    await expect(startLiveStack(projectDir, { timeoutMs: 30_000 })).rejects.toThrow(
      /docker compose build worker-api failed in .*\(exit 1\):\nfailed to solve: worker-api/s,
    );
    expect(await calls()).toEqual([
      'config --format json',
      'build frontend-main',
      'build worker-api',
    ]);
  });

  it('a build that prompts fails at once with its own message, not at the deadline (gco-devkit#1272)', async () => {
    vi.stubEnv('FAKE_DOCKER_PROMPT', 'frontend-main');
    const started = Date.now();
    await expect(startLiveStack(projectDir, { timeoutMs: 15_000 })).rejects.toThrow(
      /docker compose build frontend-main failed in .*\(exit 3\):\nbuild prompt got no input: frontend-main/s,
    );
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('says a build killed at the deadline timed out, naming the variable that sets it', async () => {
    // The first build hangs, so the deadline is the only thing that ends it, however slow the host.
    vi.stubEnv('FAKE_DOCKER_HANG', 'frontend-main');
    await expect(startLiveStack(projectDir, { timeoutMs: 3_000 })).rejects.toThrow(
      /docker compose build frontend-main hit the live-stack setup deadline \(GCO_ACCEPTANCE_LIVE_STACK_TIMEOUT_MINUTES\) and was killed/,
    );
    expect(await calls()).toEqual(['config --format json', 'build frontend-main']);
  });

  it("starts the deadline after the engine turn, so a wait never eats the stack's time", async () => {
    // The turn takes twice the whole deadline: counted against it, every build would get 1 ms.
    const realNow = Date.now.bind(Date);
    turn.before = () => {
      vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 60_000);
    };
    await startLiveStack(projectDir, { timeoutMs: 30_000, routeTimeoutMs: 5_000 });
    expect(await calls()).toEqual([
      'config --format json',
      'build frontend-main',
      'build worker-api',
      'build go-server',
      'up -d --wait --no-build',
    ]);
  });

  it('on a failed up, prints the logs of the database, its schemas job and its migration job (gco-devkit#1255)', async () => {
    vi.stubEnv('FAKE_DOCKER_UP_FAIL', '1');
    // `up`'s own error first, then the status, then the logs: diagnostics never mask the failure.
    await expect(startLiveStack(projectDir, { timeoutMs: 30_000 })).rejects.toThrow(
      new RegExp(
        String.raw`docker compose up failed in .*\(exit 1\):\nservice "schemas-main" didn't complete successfully: exit 2\n` +
          String.raw`.*compose ps --all \(exit 0\):` +
          String.raw`.*postgres, schemas and migration logs --tail 200 \(exit 0\):\nlogs of: postgres-main schemas-main postgres-migrate-main`,
        's',
      ),
    );
    expect((await calls()).slice(4).sort()).toEqual([
      'logs --no-color --tail 200 postgres-main schemas-main postgres-migrate-main',
      'ps --all',
      'up -d --wait --no-build',
    ]);
  });

  it('takes the deadline from the environment when the caller sets none', async () => {
    // An invalid value is refused only if the environment is read, and it is refused before any call.
    vi.stubEnv('GCO_ACCEPTANCE_LIVE_STACK_TIMEOUT_MINUTES', 'nope');
    await expect(startLiveStack(projectDir, { routeTimeoutMs: 5_000 })).rejects.toThrow(
      /GCO_ACCEPTANCE_LIVE_STACK_TIMEOUT_MINUTES must be a positive integer/,
    );
    await expect(readFile(path.join(dir, 'calls.log'), 'utf-8')).rejects.toThrow(/ENOENT/);
  });
});

describe('a vendored package peers on its sibling by the published range', () => {
  it.each([
    ['workspace:^', '^1.2.3'],
    ['workspace:~', '~1.2.3'],
    ['workspace:*', '1.2.3'],
    ['workspace:>=1.0.0', '>=1.0.0'],
  ])('%s → %s', (spec, expected) => {
    expect(publishedPeerRange(spec, '1.2.3')).toBe(expected);
  });
});
