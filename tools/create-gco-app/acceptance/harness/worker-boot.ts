/**
 * Boot a scaffolded frontend's static-mode Worker under a real `wrangler dev`
 * and make one request against it.
 *
 * WHY THIS TIER EXISTS. A Worker's entry module has a START-UP contract that no
 * build-time gate can grade: workerd registers every named export of the entry
 * module as an entrypoint and refuses one that is not a function or an
 * `ExportedHandler`. `astro build`, `tsc`, `quality:local` and `astro preview`
 * all pass over a module that violates it — static-mode preview serves assets
 * and runs no Worker at all — so the failure surfaces first on deploy, with the
 * site root down (gco-devkit#197). The only instrument that sees it is a
 * runtime that actually starts the Worker.
 *
 * `wrangler dev` runs LOCAL (workerd, `--ip 127.0.0.1`): no Cloudflare
 * credentials, no account, no deploy, no network. The scaffold retains
 * `wrangler` as a devDependency in both modes, and `pnpm mode:static` has
 * already written the `wrangler.toml` this reads.
 *
 * THE RESULT DISTINGUISHES THREE OUTCOMES, deliberately. A boot probe with a
 * two-way result ("did I get a response?") cannot tell "the Worker refused to
 * start" from "the Worker started and the request failed" from "the port was
 * never listening because the probe itself is broken" — and a negative row that
 * accepts any of the three passes on a defect it never provoked. So `started`
 * is set ONLY by observing wrangler's own readiness line for the port this
 * probe chose, and `response` is present only when a request actually
 * completed.
 */

import { spawn } from 'node:child_process';
import { createServer } from 'node:net';

import { killProcessGroup, trackProcessGroup, untrackProcessGroup } from './exec.js';

/** What a boot attempt produced. */
export interface WorkerBootResult {
  /**
   * True only when wrangler printed its readiness line for the chosen port.
   *
   * This is the non-vacuity guard for the positive row: without it a probe that
   * never started anything, and a probe whose fetch happened to reach some
   * other listener, both read as success.
   */
  readonly started: boolean;
  /** Combined stdout+stderr from the `wrangler dev` process, in emission order. */
  readonly output: string;
  /** The response to `requestPath`, present only when a request completed. */
  readonly response?: {
    readonly status: number;
    /** Lower-cased header names → values. */
    readonly headers: Readonly<Record<string, string>>;
    /** The response body, decoded as UTF-8. */
    readonly body: string;
  };
  /** The loopback port this attempt used — for failure messages. */
  readonly port: number;
}

export interface WorkerBootOptions {
  /** The frontend component directory holding `wrangler.toml` and `dist/`. */
  readonly cwd: string;
  /**
   * Path to request once the Worker is up, e.g. `/main/?utm_source=x`.
   * Omit to assert on start-up alone (the negative row).
   */
  readonly requestPath?: string;
  /** How long to wait for readiness or for a start-up failure. Default 120s. */
  readonly readyTimeoutMs?: number;
  /**
   * Output to wait for, up to 10s, after the response: wrangler logs a
   * request, and what the Worker logged during it, after answering it.
   */
  readonly awaitOutput?: RegExp;
}

/** wrangler's own start-up failure banner. */
const FAILED_TO_START = 'The Workers runtime failed to start';

/**
 * Ask the OS for a free loopback port.
 *
 * A hardcoded port makes two acceptance files that both boot a Worker collide
 * under vitest's parallel files, and the collision reads as "the Worker failed
 * to start". Another listener can take the port between this close and the
 * caller's bind. For wrangler the window is short, and losing it produces a
 * loud `EADDRINUSE` in `output` rather than a wrong verdict.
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
      const { port } = address;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

export async function bootWorker(
  options: WorkerBootOptions,
): Promise<WorkerBootResult> {
  const readyTimeoutMs = options.readyTimeoutMs ?? 120_000;
  const port = await freeLoopbackPort();
  const ready = `Ready on http://127.0.0.1:${port}`;

  const child = spawn(
    'pnpm',
    ['exec', 'wrangler', 'dev', '--ip', '127.0.0.1', '--port', String(port)],
    {
      cwd: options.cwd,
      // `CI` keeps wrangler non-interactive; the metrics opt-out keeps the boot
      // off the network, which is what makes this row runnable on a sealed
      // runner.
      env: {
        ...process.env,
        CI: '1',
        WRANGLER_SEND_METRICS: 'false',
        CLOUDFLARE_API_TOKEN: '',
      },
      shell: false,
      detached: true,
      // No stdin (gco-devkit#1272): a prompt sees EOF and fails with its own
      // message instead of waiting out the ready timeout.
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  const { pid } = child;
  if (pid !== undefined) trackProcessGroup(pid);

  let output = '';
  let started = false;

  try {
    started = await new Promise<boolean>((resolve, reject) => {
      const settle = (value: boolean): void => {
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => {
        resolve(false);
      }, readyTimeoutMs);

      const absorb = (chunk: Buffer): void => {
        output += chunk.toString('utf-8');
        if (output.includes(ready)) settle(true);
        else if (output.includes(FAILED_TO_START)) settle(false);
      };

      child.stdout?.on('data', absorb);
      child.stderr?.on('data', absorb);
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(
          new Error(`failed to spawn wrangler dev in ${options.cwd}: ${err.message}`),
        );
      });
      // A wrangler that exits before either marker appears is a failure to
      // start too — and without this the probe would sit until the timeout.
      child.on('close', () => {
        settle(output.includes(ready));
      });
    });

    if (!started || options.requestPath === undefined) {
      return { started, output, port };
    }

    const res = await fetch(`http://127.0.0.1:${port}${options.requestPath}`, {
      // The negotiated 302 IS the subject; following it would assert on the
      // page the redirect lands on and never on the `Location` it emitted.
      redirect: 'manual',
    });
    const headers: Record<string, string> = {};
    for (const [name, value] of res.headers) headers[name.toLowerCase()] = value;
    const body = await res.text();
    const { awaitOutput } = options;
    const deadline = Date.now() + 10_000;
    while (awaitOutput && !awaitOutput.test(output) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    return { started, output, port, response: { status: res.status, headers, body } };
  } finally {
    if (pid !== undefined) {
      killProcessGroup(pid);
      untrackProcessGroup(pid);
    } else {
      child.kill('SIGKILL');
    }
  }
}
