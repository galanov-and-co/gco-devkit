/**
 * Free host ports for the acceptance suite.
 *
 * A fixed port makes two runs collide: two checkouts on one box, or the shared
 * and private lanes of one checkout running at once (`pnpm test:acceptance`).
 * The collision reads as the check under test failing, so every port a test
 * binds on the host comes from here.
 *
 * A leaf module: it imports nothing from the harness barrel.
 */

import { createServer, type Server } from 'node:net';

/** Listen on an OS-chosen loopback port and report it, the server still open. */
function listenEphemeral(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        reject(new Error('could not resolve an ephemeral loopback port'));
        return;
      }
      resolve({ server, port: address.port });
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

/**
 * Ask the OS for `count` distinct free loopback ports.
 *
 * Every probe stays open until all are chosen, so the OS cannot hand the same
 * port out twice. Another listener can still take a port between this close
 * and the caller's bind; the window is short, and losing it produces a loud
 * `EADDRINUSE` (or Compose's "port is already allocated") rather than a wrong
 * verdict.
 */
export async function freeLoopbackPorts(count: number): Promise<number[]> {
  const held: Server[] = [];
  try {
    const ports: number[] = [];
    for (let i = 0; i < count; i++) {
      const { server, port } = await listenEphemeral();
      held.push(server);
      ports.push(port);
    }
    return ports;
  } finally {
    await Promise.all(held.map(close));
  }
}

/**
 * Ask the OS for a free loopback port.
 *
 * A hardcoded port makes two acceptance files that both boot a server collide,
 * and the collision reads as "the server failed to start". Another listener can
 * take the port between this close and the caller's bind. For wrangler the
 * window is short, and losing it produces a loud `EADDRINUSE` in `output`
 * rather than a wrong verdict.
 *
 * `run-i18n-frontend-runtime` uses it for `astro preview` under Playwright,
 * where the window is seconds: config writes, Playwright start-up and its
 * pre-launch probe all come before Astro binds. What the row reports depends
 * on how the port's holder answers that probe, and every outcome is red:
 *
 *  - HTTP 200–399: `… is already used …`, at once.
 *  - HTTP 404 or above: Astro starts and, finding the port taken, binds the
 *    next one, so `Timed out waiting …ms from config.webServer`, with Astro's
 *    own URL in the output.
 *  - Accepts and never answers: the probe has no timeout, so the row hangs
 *    until the harness kills the command (12 min). The command prints nothing;
 *    the failure message names the harness timeout.
 */
export async function freeLoopbackPort(): Promise<number> {
  const [port] = await freeLoopbackPorts(1);
  return port!;
}

/**
 * The host-port variables a compose file publishes through, in first-use
 * order: every `${HOST_…PORT:-<default>}` interpolation, such as Traefik's
 * `${HOST_PORT:-3000}` and a Postgres database's `${HOST_POSTGRES_MAIN_PORT:-5432}`.
 */
export function composeHostPortVars(composeText: string): string[] {
  const names = new Set<string>();
  for (const match of composeText.matchAll(/\$\{(HOST_[A-Z0-9_]*PORT):-\d+\}/g)) {
    names.add(match[1]!);
  }
  return [...names];
}

/**
 * A free host port for every variable {@link composeHostPortVars} finds, as
 * the environment to give each `docker compose` call on that project.
 *
 * Every call on one project needs the same values: Compose interpolates them
 * on each call, and a later `up <service>` that saw the defaults would
 * re-create a dependency on the fixed port.
 */
export async function freeComposeHostPorts(composeText: string): Promise<Record<string, string>> {
  const names = composeHostPortVars(composeText);
  const ports = await freeLoopbackPorts(names.length);
  return Object.fromEntries(names.map((name, i) => [name, String(ports[i])]));
}
