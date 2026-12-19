/**
 * Boot a scaffolded website's Worker locally and make one request against it:
 * a static-mode Worker under a real `wrangler dev`, an SSR build's Worker under
 * `astro preview`, which serves the Build Output `pnpm build` wrote in workerd.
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
 * Both run LOCAL (workerd on 127.0.0.1): no Cloudflare credentials, no
 * account, no deploy, no network. `pnpm mode:static` has written the
 * `wrangler.toml` `wrangler dev` reads; an SSR website's `pnpm build` has
 * written the Build Output `astro preview` reads.
 *
 * THE RESULT DISTINGUISHES THREE OUTCOMES, deliberately. A boot probe with a
 * two-way result ("did I get a response?") cannot tell "the Worker refused to
 * start" from "the Worker started and the request failed" from "the port was
 * never listening because the probe itself is broken" — and a negative row that
 * accepts any of the three passes on a defect it never provoked. So `started`
 * is set ONLY by observing the server's own readiness line for the port this
 * probe chose, and `response` is present only when a request actually
 * completed.
 */

import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

import { killProcessGroup, trackProcessGroup, untrackProcessGroup } from './exec.js';
import { freeLoopbackPort } from './free-port.js';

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
  /** The website component directory holding `wrangler.toml` and `dist/`, or an SSR build. */
  readonly cwd: string;
  /** The server: `wrangler dev` (default) for a static-mode Worker, `astro preview` for an SSR build. */
  readonly server?: 'wrangler-dev' | 'astro-preview';
  /**
   * Path to request once the Worker is up, e.g. `/main/?utm_source=x`.
   * Omit to assert on start-up alone (the negative row).
   */
  readonly requestPath?: string;
  /** How long to wait for readiness or for a start-up failure. Default 120s. */
  readonly readyTimeoutMs?: number;
  /**
   * Output to wait for, up to 10s, after the response: the server logs a
   * request, and what the Worker logged during it, after answering it.
   */
  readonly awaitOutput?: RegExp;
}

/** wrangler's own start-up failure banner. */
const FAILED_TO_START = 'The Workers runtime failed to start';

export async function bootWorker(options: WorkerBootOptions): Promise<WorkerBootResult> {
  const readyTimeoutMs = options.readyTimeoutMs ?? 120_000;
  const port = await freeLoopbackPort();
  const preview = options.server === 'astro-preview';
  // `astro preview` prints its `Local` line plain, or inside a JSON log line under a detected agent. Where
  // `FORCE_COLOR` is set it colours the line, so the patterns read the output with escape codes stripped.
  const ready = preview
    ? new RegExp(`Local\\s+http://127\\.0\\.0\\.1:${port}/`)
    : new RegExp(`Ready on http://127\\.0\\.0\\.1:${port}\\b`);
  const args = preview
    ? // `--ignore-lock`: under a detected agent, Astro backgrounds a preview and exits at once.
      ['exec', 'astro', 'preview', '--ignore-lock', '--host', '127.0.0.1', '--port', String(port)]
    : ['exec', 'wrangler', 'dev', '--ip', '127.0.0.1', '--port', String(port)];

  const child = spawn('pnpm', args, {
    cwd: options.cwd,
    // `CI` keeps wrangler non-interactive; the metrics opt-out keeps the boot
    // off the network, which is what makes this row runnable on a sealed
    // runner.
    env: {
      ...process.env,
      CI: '1',
      // `CI` turns Astro's colours on, and a colour code between `Local` and the URL hides the readiness line from
      // `ready` (seen on GitHub's hosted runners).
      NO_COLOR: '1',
      WRANGLER_SEND_METRICS: 'false',
      ASTRO_TELEMETRY_DISABLED: '1',
      CLOUDFLARE_API_TOKEN: '',
    },
    shell: false,
    detached: true,
    // No stdin (gco-devkit#1272): a prompt sees EOF and fails with its own
    // message instead of waiting out the ready timeout.
    stdio: ['ignore', 'pipe', 'pipe'],
  });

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
        if (ready.test(stripVTControlCharacters(output))) settle(true);
        else if (output.includes(FAILED_TO_START)) settle(false);
      };

      child.stdout?.on('data', absorb);
      child.stderr?.on('data', absorb);
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(
          new Error(
            `failed to spawn ${args.slice(1, 3).join(' ')} in ${options.cwd}: ${err.message}`,
          ),
        );
      });
      // A server that exits before either marker appears is a failure to
      // start too — and without this the probe would sit until the timeout.
      child.on('close', () => {
        settle(ready.test(stripVTControlCharacters(output)));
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
