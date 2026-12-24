import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildOverlayDockerfile,
  liveStackProjectName,
  publishedPeerRange,
  startLiveStack,
  unhealthyServices,
} from './live-stack.js';

// The real composeBuildEnv, with a hook to stand for the time its engine turn takes, and the builder
// a run exports, set once the turn is past so no test takes a real one.
const turn = vi.hoisted(() => ({
  before: undefined as (() => void) | undefined,
  builder: undefined as string | undefined,
}));
vi.mock('./compose-build-env.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./compose-build-env.js')>();
  return {
    ...real,
    composeBuildEnv: async () => {
      turn.before?.();
      const env = await real.composeBuildEnv();
      if (turn.builder !== undefined) vi.stubEnv('BUILDX_BUILDER', turn.builder);
      return env;
    },
  };
});

// A `docker` on PATH that logs each call and answers it from the environment:
// `version --short` prints FAKE_COMPOSE_VERSION and is not logged,
// `config` prints the services, a `build` naming FAKE_DOCKER_FAIL fails, one
// naming FAKE_DOCKER_HANG sleeps until the harness kills it, one naming
// FAKE_DOCKER_SLOW takes a second, `up` fails when
// FAKE_DOCKER_UP_FAIL is set, `logs` prints its services, `ps --all --format json`
// prints FAKE_DOCKER_PS_JSON, the rest succeed.
// A build naming FAKE_DOCKER_PROMPT reads stdin and fails when it gets none.
// Every build also logs BUILDX_BAKE_ENTITLEMENTS_FS as it saw it (gco-devkit#1100),
// and every `up` the host ports it was given.
const FAKE_DOCKER = `#!/bin/sh
if [ "$*" = "compose version --short" ]; then
  echo "$FAKE_COMPOSE_VERSION"
  exit 0
fi
printf '%s\\n' "$*" >> "$FAKE_DOCKER_LOG"
case " $* " in
  *" build "*) printf '%s | %s\\n' "$*" "\${BUILDX_BAKE_ENTITLEMENTS_FS-<unset>}" >> "$FAKE_DOCKER_ENV_LOG" ;;
  *" up "*) printf 'HOST_PORT=%s HOST_POSTGRES_MAIN_PORT=%s\\n' "\${HOST_PORT-<unset>}" "\${HOST_POSTGRES_MAIN_PORT-<unset>}" >> "$FAKE_DOCKER_UP_LOG" ;;
esac
case " $* " in
  *" config "*) cat "$FAKE_DOCKER_CONFIG" ;;
  *" up "*) [ -n "$FAKE_DOCKER_UP_FAIL" ] && { echo 'service "schemas-main" didn'"'"'t complete successfully: exit 2' >&2; exit 1; } ;;
  *" logs "*) echo "logs of: $(echo "$*" | sed 's/.* --tail 200 //')" ;;
  *" ps --all --format json "*) printf '%s\\n' "$FAKE_DOCKER_PS_JSON" ;;
  *" build "*)
    for a in "$@"; do
      [ "$a" = "$FAKE_DOCKER_FAIL" ] && { echo "failed to solve: $a" >&2; exit 1; }
      [ "$a" = "$FAKE_DOCKER_HANG" ] && exec sleep 30
      [ "$a" = "$FAKE_DOCKER_SLOW" ] && sleep 1
      [ "$a" = "$FAKE_DOCKER_PROMPT" ] && { read -r answer || { echo "build prompt got no input: $a" >&2; exit 3; }; }
    done ;;
esac
exit 0
`;

// Three built services among two pulled ones, in the order `compose config` lists them.
const SERVICES = {
  services: {
    traefik: { image: 'traefik:v3' },
    'website-main': { build: { context: '.' } },
    'worker-api': { build: { context: '.' } },
    postgres: { image: 'postgres:17-alpine' },
    'go-server': { build: { context: '.' } },
  },
};

// One routed, healthchecked service, so the route wait after `up` has a path to
// poll: /server/health, from its router PathPrefix. Traefik and Postgres publish
// host ports as the scaffold's compose file does.
const COMPOSE = `
services:
  traefik:
    ports:
      - "\${HOST_PORT:-3000}:80"
  postgres-main:
    ports:
      - "\${HOST_POSTGRES_MAIN_PORT:-5432}:5432"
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
/** The host ports every start is given: Traefik's is the fake route server's. */
let hostPorts: Record<string, string>;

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
  vi.stubEnv('FAKE_DOCKER_PS_JSON', '');
  vi.stubEnv('FAKE_DOCKER_ENV_LOG', path.join(dir, 'env.log'));
  vi.stubEnv('FAKE_COMPOSE_VERSION', '5.7.0');
  vi.stubEnv('BUILDX_BAKE_ENTITLEMENTS_FS', undefined);
  vi.stubEnv('BUILDX_BUILDER', undefined);
  vi.stubEnv('FAKE_DOCKER_UP_LOG', path.join(dir, 'up.log'));
  // A caller's own `HOST_PORT` must never reach Compose or the route poll.
  vi.stubEnv('HOST_PORT', '3000');
  hostPorts = {
    HOST_PORT: String((server.address() as AddressInfo).port),
    HOST_POSTGRES_MAIN_PORT: '45432',
  };
  vi.stubEnv('GCO_ACCEPTANCE_LIVE_STACK_BUILD_CONCURRENCY', '1');
});

afterEach(async () => {
  turn.before = undefined;
  turn.builder = undefined;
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

describe('buildOverlayDockerfile', () => {
  it('adds the vendored packages and the hard-link setting before the first install', () => {
    const overlay = buildOverlayDockerfile(
      'FROM node AS base\nRUN corepack enable\nWORKDIR /app\nCOPY package.json ./\nRUN pnpm install\n',
      '.devkit-vendored',
    );
    expect(overlay?.text.split('\n').filter((line) => line !== '' && !line.startsWith('#'))).toEqual([
      'FROM node AS base',
      'RUN corepack enable',
      'WORKDIR /app',
      'COPY .devkit-vendored/ ./.devkit-vendored/',
      'ENV pnpm_config_package_import_method=hardlink',
      'COPY package.json ./',
      'RUN pnpm install',
    ]);
  });

  it('leaves a Dockerfile with no pnpm install alone', () => {
    expect(buildOverlayDockerfile('FROM golang\nWORKDIR /src\nRUN go build ./...\n', '.devkit-vendored')).toBeUndefined();
  });
});

describe('startLiveStack builds before it starts', () => {
  it('builds each built service on its own, then starts without building', async () => {
    await startLiveStack(projectDir, { hostPorts, timeoutMs: 30_000, routeTimeoutMs: 5_000 });
    expect(await calls()).toEqual([
      'config --format json',
      'build website-main',
      'build worker-api',
      'build go-server',
      'up -d --wait --no-build',
    ]);
  });

  it('reports how long each step took against the budget, in seconds', async () => {
    vi.stubEnv('FAKE_DOCKER_SLOW', 'worker-api');
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
      await startLiveStack(projectDir, { hostPorts, timeoutMs: 30_000, routeTimeoutMs: 5_000 });
      expect(info).toHaveBeenCalledTimes(1);
      const report = String(info.mock.calls[0]?.[0]);
      const match =
        /^live-stack: \S+ set up in (\d+) s of a 30 s budget \(build website-main \d+ s, build worker-api (\d+) s, build go-server \d+ s, up \d+ s\)$/.exec(
          report,
        );
      expect(match, report).not.toBeNull();
      // The one-second build reads 1 or 2, never a millisecond count.
      for (const value of [match![1], match![2]]) expect(Number(value)).toBeGreaterThanOrEqual(1);
      for (const value of [match![1], match![2]]) expect(Number(value)).toBeLessThanOrEqual(5);
    } finally {
      info.mockRestore();
    }
  });

  // TEMPORARY with the workaround (gco-devkit#1100), retired by gco-devkit#1109.
  it.each([
    ['5.6.1', '0'],
    ['5.3.1', '0'],
    ['5.7.0', '<unset>'],
  ])('on Compose %s every build sees BUILDX_BAKE_ENTITLEMENTS_FS=%s', async (version, seen) => {
    vi.stubEnv('FAKE_COMPOSE_VERSION', version);
    await startLiveStack(projectDir, { hostPorts, timeoutMs: 30_000, routeTimeoutMs: 5_000 });
    const envLog = (await readFile(path.join(dir, 'env.log'), 'utf-8')).trim().split('\n');
    expect(envLog).toHaveLength(3);
    for (const line of envLog) expect(line.endsWith(` | ${seen}`), line).toBe(true);
  });

  it('builds in batches of the configured concurrency', async () => {
    vi.stubEnv('GCO_ACCEPTANCE_LIVE_STACK_BUILD_CONCURRENCY', '2');
    await startLiveStack(projectDir, { hostPorts, timeoutMs: 30_000, routeTimeoutMs: 5_000 });
    expect(await calls()).toEqual([
      'config --format json',
      'build website-main worker-api',
      'build go-server',
      'up -d --wait --no-build',
    ]);
  });

  it('builds the services the caller rebuilds last, and empties its own builder after each batch of the others', async () => {
    turn.builder = 'gco-acceptance-aaaaaa-33-1000';
    await startLiveStack(projectDir, { hostPorts, timeoutMs: 30_000, routeTimeoutMs: 5_000, rebuilds: ['website-main'] });
    const prune = `buildx prune --builder ${turn.builder} --all --force`;
    expect(await calls()).toEqual([
      'config --format json',
      'build worker-api',
      prune,
      'build go-server',
      prune,
      'build website-main',
      'up -d --wait --no-build',
    ]);
  });

  it('never empties a builder the harness did not name', async () => {
    turn.builder = 'default';
    await startLiveStack(projectDir, { hostPorts, timeoutMs: 30_000, routeTimeoutMs: 5_000, rebuilds: ['website-main'] });
    expect((await calls()).filter((call) => call.startsWith('buildx'))).toEqual([]);
  });

  it('refuses a rebuilt service the stack does not build, before any build', async () => {
    await expect(startLiveStack(projectDir, { hostPorts, timeoutMs: 30_000, routeTimeoutMs: 5_000, rebuilds: ['website-man'] })).rejects.toThrow(
      /website-man in `rebuilds`, but .* builds only website-main, worker-api, go-server/,
    );
    expect(await calls()).toEqual(['config --format json']);
  });

  it('stops at a failed build, naming the service, and never starts the stack', async () => {
    vi.stubEnv('FAKE_DOCKER_FAIL', 'worker-api');
    await expect(startLiveStack(projectDir, { hostPorts, timeoutMs: 30_000 })).rejects.toThrow(
      /docker compose build worker-api failed in .*\(exit 1; build website-main \d+ s, build worker-api \d+ s\):\nfailed to solve: worker-api/s,
    );
    expect(await calls()).toEqual([
      'config --format json',
      'build website-main',
      'build worker-api',
    ]);
  });

  it('a build that prompts fails at once with its own message, not at the deadline (gco-devkit#1272)', async () => {
    vi.stubEnv('FAKE_DOCKER_PROMPT', 'website-main');
    const started = Date.now();
    await expect(startLiveStack(projectDir, { hostPorts, timeoutMs: 15_000 })).rejects.toThrow(
      /docker compose build website-main failed in .*\(exit 3; build website-main \d+ s\):\nbuild prompt got no input: website-main/s,
    );
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('says a build killed at the deadline timed out, naming the variable that sets it', async () => {
    // The first build hangs, so the deadline is the only thing that ends it, however slow the host.
    vi.stubEnv('FAKE_DOCKER_HANG', 'website-main');
    await expect(startLiveStack(projectDir, { hostPorts, timeoutMs: 3_000 })).rejects.toThrow(
      /docker compose build website-main hit the live-stack setup deadline \(GCO_ACCEPTANCE_LIVE_STACK_TIMEOUT_MINUTES\) and was killed/,
    );
    expect(await calls()).toEqual(['config --format json', 'build website-main']);
  });

  it('publishes every host port on the one it was given, and polls Traefik there', async () => {
    const started = await startLiveStack(projectDir, {
      hostPorts,
      timeoutMs: 30_000,
      routeTimeoutMs: 5_000,
    });
    expect((await readFile(path.join(dir, 'up.log'), 'utf-8')).trim()).toBe(
      `HOST_PORT=${hostPorts['HOST_PORT']} HOST_POSTGRES_MAIN_PORT=45432`,
    );
    expect(started.origin).toBe(`http://localhost:${hostPorts['HOST_PORT']}`);
    expect(started.hostPorts).toEqual(hostPorts);
    expect(started.routes.map((route) => route.path)).toEqual(['/server/health']);
  });

  it('refuses to leave a published port on its default, before any call', async () => {
    const partial = { HOST_PORT: hostPorts['HOST_PORT']! };
    await expect(
      startLiveStack(projectDir, { hostPorts: partial, timeoutMs: 30_000 }),
    ).rejects.toThrow(/no host port for HOST_POSTGRES_MAIN_PORT in .*compose\.yaml/);
    await expect(readFile(path.join(dir, 'calls.log'), 'utf-8')).rejects.toThrow(/ENOENT/);
  });

  it('chooses a free host port for each variable when the caller gives none', async () => {
    // No server listens on the chosen HOST_PORT, so the route poll fails after `up`.
    const failure = startLiveStack(projectDir, { timeoutMs: 30_000, routeTimeoutMs: 1_000 });
    await expect(failure).rejects.toThrow(
      /did not answer 2xx through Traefik at http:\/\/localhost:\d+/,
    );
    const [line] = (await readFile(path.join(dir, 'up.log'), 'utf-8')).trim().split('\n');
    const match = /^HOST_PORT=(\d+) HOST_POSTGRES_MAIN_PORT=(\d+)$/.exec(line ?? '');
    expect(match, line).not.toBeNull();
    const [traefik, postgres] = [Number(match![1]), Number(match![2])];
    // The poll went to the port Compose was given, not the caller's own HOST_PORT.
    await expect(failure).rejects.toThrow(`http://localhost:${traefik}`);
    expect(traefik).not.toBe(postgres);
    for (const port of [traefik, postgres]) expect([3000, 5432]).not.toContain(port);
  });

  it("starts the deadline after the engine turn, so a wait never eats the stack's time", async () => {
    // The turn takes twice the whole deadline: counted against it, every build would get 1 ms.
    const realNow = Date.now.bind(Date);
    turn.before = () => {
      vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 60_000);
    };
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    await startLiveStack(projectDir, { hostPorts, timeoutMs: 30_000, routeTimeoutMs: 5_000 });
    expect(await calls()).toEqual([
      'config --format json',
      'build website-main',
      'build worker-api',
      'build go-server',
      'up -d --wait --no-build',
    ]);
    // Nor does the setup report count it: counted, it would read 60 s or more.
    expect(info).toHaveBeenCalledTimes(1);
    const report = String(info.mock.calls[0]?.[0]);
    const match = /^live-stack: \S+ set up in (\d+) s of a 30 s budget /.exec(report);
    expect(match, report).not.toBeNull();
    expect(Number(match![1])).toBeLessThanOrEqual(5);
  });

  it('on a failed up, prints the logs of the database, its schemas job and its migration job (gco-devkit#1255)', async () => {
    vi.stubEnv('FAKE_DOCKER_UP_FAIL', '1');
    // `up`'s own error first, then the status, then the logs: diagnostics never mask the failure.
    await expect(startLiveStack(projectDir, { timeoutMs: 30_000 })).rejects.toThrow(
      new RegExp(
        String.raw`docker compose up failed in .*\(exit 1; build website-main \d+ s, build worker-api \d+ s, build go-server \d+ s, up \d+ s\):\nservice "schemas-main" didn't complete successfully: exit 2\n` +
          String.raw`.*compose ps --all \(exit 0\):` +
          String.raw`.*postgres, schemas and migration logs --tail 200 \(exit 0\):\nlogs of: postgres-main schemas-main postgres-migrate-main`,
        's',
      ),
    );
    expect((await calls()).slice(4).sort()).toEqual([
      'logs --no-color --tail 200 postgres-main schemas-main postgres-migrate-main',
      'ps --all',
      'ps --all --format json',
      'up -d --wait --no-build',
    ]);
  });

  it('on a failed up, also prints the logs of every service left unhealthy', async () => {
    vi.stubEnv('FAKE_DOCKER_UP_FAIL', '1');
    vi.stubEnv(
      'FAKE_DOCKER_PS_JSON',
      [
        { Service: 'go-worker', Health: 'unhealthy' },
        { Service: 'traefik', Health: '' },
        { Service: 'go-server', Health: 'unhealthy' },
      ]
        .map((row) => JSON.stringify(row))
        .join('\n'),
    );
    await expect(startLiveStack(projectDir, { timeoutMs: 30_000 })).rejects.toThrow(
      new RegExp(
        String.raw`postgres, schemas and migration logs --tail 200 \(exit 0\):\nlogs of: postgres-main schemas-main postgres-migrate-main\n*` +
          String.raw`\n\nunhealthy go-server, go-worker logs --tail 200 \(exit 0\):\nlogs of: go-server go-worker`,
      ),
    );
  });
  it('takes the deadline from the environment when the caller sets none', async () => {
    // An invalid value is refused only if the environment is read, and it is refused before any call.
    vi.stubEnv('GCO_ACCEPTANCE_LIVE_STACK_TIMEOUT_MINUTES', 'nope');
    await expect(startLiveStack(projectDir, { hostPorts, routeTimeoutMs: 5_000 })).rejects.toThrow(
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

describe('unhealthyServices', () => {
  it('reads the unhealthy services from Compose\'s JSON lines and from its older array', () => {
    const rows = [
      { Service: 'go-server', Health: 'unhealthy' },
      { Service: 'postgres-main', Health: 'healthy' },
      { Service: 'go-server', Health: 'unhealthy' },
      { Service: 'migrate-ready', Health: '' },
    ];
    expect(unhealthyServices(rows.map((r) => JSON.stringify(r)).join('\n'))).toEqual(['go-server']);
    expect(unhealthyServices(JSON.stringify(rows))).toEqual(['go-server']);
  });

  it('reads none from empty or unreadable output', () => {
    expect(unhealthyServices('')).toEqual([]);
    expect(unhealthyServices('not json')).toEqual([]);
  });
});
