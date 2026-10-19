// @vitest-environment node
/**
 * The readiness probe and the preview server must meet on the same address
 * (galanov-and-co/gco-devkit#1020).
 *
 * `astro preview` printed `Local http://localhost:4321/` on gco-runner-54-2 and
 * the check still timed out with "port 4321 never accepted a connection". Node
 * resolves `localhost` differently for the two sides: `server.listen(port,
 * 'localhost')` looks it up with no hints and binds the first address that is
 * not IPv6 link-local, while
 * `socket.connect(port, 'localhost')` adds `AI_ADDRCONFIG` on every non-Windows
 * platform. glibc's `AI_ADDRCONFIG` returns IPv6 only when a non-loopback IPv6
 * address is configured, so in a container without one the server lands on
 * `::1` and the probe only ever tries `127.0.0.1`.
 *
 * These tests run a real server process and real sockets. The fake Astro binds
 * where a real one would: the `--host` it is given, otherwise the address its
 * `localhost` resolves to (`FAKE_ASTRO_LOCALHOST`). This process's own resolver
 * is made to answer as that container's glibc does, so the result does not
 * depend on how the machine running the test resolves `localhost`.
 */
import dns from 'node:dns';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Fail in seconds rather than after the production 30s readiness budget.
vi.mock('./constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Constants>();
  return { ...actual, TIMEOUTS: { ...actual.TIMEOUTS, SERVER_READY: 3_000 } };
});

import type * as Constants from './constants.js';
import { ServerManager } from './server-manager.js';

/**
 * A stand-in for `astro preview` that binds exactly where it is told.
 *
 * It prints the banner the issue's log shows — `localhost` whatever it bound —
 * and serves until it is signalled.
 */
const FAKE_ASTRO = `
import http from 'node:http';
const argv = process.argv.slice(2);
const flag = (name) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
const port = Number(flag('--port'));
const host = flag('--host') ?? process.env.FAKE_ASTRO_LOCALHOST;
const server = http.createServer((_request, response) => response.end('ok'));
server.listen(port, host, () => {
  console.log('┃ Local    http://localhost:' + port + '/');
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`;

type Family = 4 | 6;
const LOOPBACK: Record<Family, string> = { 4: '127.0.0.1', 6: '::1' };

/** A port free on both loopbacks, so either binding can use it. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === 'object') {
          resolve(address.port);
        } else {
          reject(new Error('no port'));
        }
      });
    });
  });
}

/**
 * Make `localhost` resolve in this process as glibc does in a container with
 * no non-loopback IPv6 address: both loopbacks, `::1` first, without hints;
 * `127.0.0.1` alone under `AI_ADDRCONFIG`.
 */
function resolveLocalhostLikeAnIpv4OnlyContainer(): void {
  const original = dns.lookup.bind(dns);
  vi.spyOn(dns, 'lookup').mockImplementation(((
    hostname: string,
    options: dns.LookupOptions | ((...args: unknown[]) => void),
    callback?: (...args: unknown[]) => void,
  ) => {
    const done = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'function' ? {} : options;
    if (hostname !== 'localhost' || !done) {
      return (original as (...args: unknown[]) => void)(hostname, options, callback);
    }
    const addrconfig = ((opts.hints ?? 0) & dns.ADDRCONFIG) !== 0;
    const families: Family[] = addrconfig ? [4] : [6, 4];
    const wanted = families.filter((family) => !opts.family || opts.family === family);
    const answers = wanted.map((family) => ({ address: LOOPBACK[family], family }));
    process.nextTick(() => {
      if (opts.all) {
        done(null, answers);
      } else if (answers[0]) {
        done(null, answers[0].address, answers[0].family);
      } else {
        done(Object.assign(new Error('getaddrinfo ENOTFOUND localhost'), { code: 'ENOTFOUND' }));
      }
    });
    return undefined;
  }) as typeof dns.lookup);
}

/**
 * One directory per run, used as the project root as well as for the fake
 * binary: the manager reads and may unlink `<root>/.astro/preview.json`, so the
 * root must be this run's own, never the shared `tmpdir()`.
 */
let projectRoot: string;
let astroBin: string;

beforeAll(async () => {
  projectRoot = await mkdtemp(join(tmpdir(), 'a11y-loopback-'));
  astroBin = join(projectRoot, 'fake-astro.mjs');
  await writeFile(astroBin, FAKE_ASTRO);
});

afterAll(async () => {
  await rm(projectRoot, { recursive: true, force: true });
});

describe('ServerManager — the probe reaches the server it started', () => {
  let manager: ServerManager;

  beforeEach(() => {
    resolveLocalhostLikeAnIpv4OnlyContainer();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    manager = new ServerManager({ projectRoot, astroBin });
  });

  afterEach(async () => {
    await manager.cleanup();
    vi.restoreAllMocks();
    delete process.env['FAKE_ASTRO_LOCALHOST'];
  });

  /**
   * The case gco-runner-54-2 saw. The container resolves `localhost` to `::1`
   * for the server, and to `127.0.0.1` alone for an `AI_ADDRCONFIG` probe.
   * The fixed manager never lets the server bind `::1`, so this needs no IPv6
   * on the machine running it.
   */
  it('becomes ready where the server would otherwise bind `::1` only', async () => {
    process.env['FAKE_ASTRO_LOCALHOST'] = '::1';
    const port = await freePort();

    const info = await manager.startPreviewServer(port);

    expect(info.port).toBe(port);
    expect(await manager.isPortOpen(port)).toBe(true);
  }, 15_000);

  it('becomes ready where the server would bind `127.0.0.1` only', async () => {
    process.env['FAKE_ASTRO_LOCALHOST'] = '127.0.0.1';
    const port = await freePort();

    const info = await manager.startPreviewServer(port);

    expect(info.port).toBe(port);
    expect(await manager.isPortOpen(port)).toBe(true);
  }, 15_000);

  it('reports a URL that names the address the server is bound to', async () => {
    process.env['FAKE_ASTRO_LOCALHOST'] = '::1';
    const port = await freePort();

    const info = await manager.startPreviewServer(port);

    expect(info.url).toBe(`http://127.0.0.1:${port}`);
  }, 15_000);
});
