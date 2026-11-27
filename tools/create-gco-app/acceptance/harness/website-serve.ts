/**
 * Serve a scaffolded website with one of its own servers, request each locale
 * route through it, and stop it.
 *
 * WHY. gco-devkit#552: a vite `ssr.optimizeDeps.include` in the shared
 * `astro.config.ts` made `astro dev` answer every page with 500 in static mode,
 * while `astro build` and `astro preview` stayed green. Only the e2e smoke,
 * inside the Docker live stack, saw it. This helper lets a run row run every
 * server a website has, in each mode, on the host, and read what each route
 * answers.
 *
 * The server's own output is kept whole, because the other failure of that
 * config is a mid-request dependency re-optimization, which vite reports only
 * in its log (`RELOAD_MARKERS`).
 *
 * Readiness is the first HTTP answer of any status on `/`. A server that exits
 * first, or never answers within `readyTimeoutMs`, reads `started: false` with
 * its output, and no route is requested.
 */

import { spawn } from 'node:child_process';

import { killProcessGroup, trackProcessGroup, untrackProcessGroup } from './exec.js';
import { freeLoopbackPort } from './free-port.js';

/**
 * vite's log lines for a dependency re-optimization that reloads the program.
 * Vite 8 names the package in `dependency optimized: <pkg>` and not in the
 * other two lines.
 */
export const RELOAD_MARKERS =
  /dependency optimized:|new dependencies optimized|optimized dependencies changed|program reload/;

/**
 * The packages vite re-optimized after the server started, in log order: Vite
 * 8's `dependency optimized: <pkg>` and the plural `new dependencies optimized:
 * <a>, <b>`. Reads plain and JSON (`CI=1`) log lines alike.
 */
export function optimizedDependencies(output: string): string[] {
  return [...output.matchAll(/(?:dependency|new dependencies) optimized: ([^"\n]+)/g)].flatMap(
    (match) =>
      (match[1] ?? '')
        .split(',')
        .map((name) => name.trim())
        .filter((name) => name !== ''),
  );
}

/** What one route answered. */
export interface ServedRoute {
  readonly path: string;
  readonly status: number;
  /** The `Location` header of a redirect. */
  readonly location: string | undefined;
  /** The `lang` attribute of `<html>`, if any. */
  readonly lang: string | undefined;
  /** The text of the first `<h1>`, tags stripped and whitespace collapsed. */
  readonly h1: string | undefined;
  /** Body length in characters, and its first 200 when it has no `lang`. */
  readonly length: number;
  readonly head: string | undefined;
  /** The `Content-Type` header. */
  readonly contentType: string | undefined;
  /** The page's `og:image` URL, if it advertises one. */
  readonly ogImage: string | undefined;
}

export interface ServeResult {
  readonly started: boolean;
  /** Combined stdout and stderr, in emission order. */
  readonly output: string;
  readonly routes: readonly ServedRoute[];
  /** What the `followUp` paths answered, in order. */
  readonly followed: readonly ServedRoute[];
  /** What the `probes` answered, in order, with their bodies. */
  readonly probed: readonly ProbeAnswer[];
  readonly port: number;
}

/** A request sent with its own headers, for an answer that depends on them. */
export interface Probe {
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface ProbeAnswer extends Probe {
  readonly status: number;
  readonly body: string;
}

export interface ServeOptions {
  /** The website component directory. */
  readonly cwd: string;
  /** `pnpm exec` arguments, given the free loopback port chosen for this run. */
  readonly args: (port: number) => string[];
  /** Paths to request once the server answers, e.g. `/main/en/`. */
  readonly paths: readonly string[];
  /** More paths to request from the same server, chosen from what `paths` answered: a URL a page advertises. */
  readonly followUp?: (routes: readonly ServedRoute[]) => readonly string[];
  /** Requests sent last, each with its own headers; their bodies are kept. */
  readonly probes?: readonly Probe[];
  /** Default 180 s. */
  readonly readyTimeoutMs?: number;
}

function firstMatch(pattern: RegExp, text: string): string | undefined {
  return pattern.exec(text)?.[1];
}

/** Parse the two facts a route row asserts on out of an HTML body. */
export function readPage(html: string): { lang: string | undefined; h1: string | undefined } {
  const lang = firstMatch(/<html\b[^>]*\blang="([^"]*)"/i, html);
  const h1Raw = firstMatch(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i, html);
  const h1 = h1Raw
    ?.replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { lang, h1 };
}

/**
 * The variables a vitest worker adds to its environment, which a user's shell
 * does not have (vitest 4.1.11: `VITEST*`, `TEST`, `NODE_ENV ??= 'test'`,
 * `DEV`, `PROD`, `SSR`, `MODE`, `BASE_URL`). Unset them for every server and
 * build a row runs. Astro's dev server plugin returns before it registers its
 * request handler when `VITEST` is set
 * (`astro/dist/vite-plugin-astro-server/plugin.js`, 7.3.5), so `astro dev`
 * started from a test worker answers every page with connect's `Cannot GET`
 * 404. An SSR build inlines the environment's `BASE_URL` (`/`) as
 * `import.meta.env.BASE_URL` in server code, so a Worker built under `base:
 * '/main'` reads its catalogs at `/_i18n/` and answers every page 500. The rest
 * would build and serve with `NODE_ENV=test`, which `pnpm build` never has.
 */
export function isTestRunnerEnv(name: string): boolean {
  return (
    name.startsWith('VITEST') ||
    ['TEST', 'NODE_ENV', 'DEV', 'PROD', 'SSR', 'MODE', 'BASE_URL'].includes(name)
  );
}

function serverEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !isTestRunnerEnv(name)));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function serveAndFetch(options: ServeOptions): Promise<ServeResult> {
  const readyTimeoutMs = options.readyTimeoutMs ?? 180_000;
  const port = await freeLoopbackPort();
  const child = spawn('pnpm', ['exec', ...options.args(port)], {
    cwd: options.cwd,
    env: {
      ...serverEnv(),
      // Off the network: no telemetry, no metrics, no account for wrangler.
      CI: '1',
      ASTRO_TELEMETRY_DISABLED: '1',
      WRANGLER_SEND_METRICS: 'false',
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
  let exited = false;
  child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString('utf-8')));
  child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString('utf-8')));
  child.on('close', () => (exited = true));
  child.on('error', (err) => {
    output += `\n[serveAndFetch] spawn failed: ${err.message}\n`;
    exited = true;
  });

  const base = `http://127.0.0.1:${port}`;
  try {
    let started = false;
    const deadline = Date.now() + readyTimeoutMs;
    while (!started && !exited && Date.now() < deadline) {
      try {
        const res = await fetch(`${base}/`, {
          redirect: 'manual',
          signal: AbortSignal.timeout(5_000),
        });
        await res.arrayBuffer();
        started = true;
      } catch {
        await sleep(500);
      }
    }
    if (!started) return { started, output, routes: [], followed: [], probed: [], port };

    const request = async (routePath: string): Promise<ServedRoute> => {
      const res = await fetch(`${base}${routePath}`, {
        // A redirect is an answer to assert on, not one to follow.
        redirect: 'manual',
        signal: AbortSignal.timeout(120_000),
      });
      const body = await res.text();
      return {
        path: routePath,
        status: res.status,
        location: res.headers.get('location') ?? undefined,
        ...readPage(body),
        length: body.length,
        head: readPage(body).lang === undefined ? body.slice(0, 200) : undefined,
        contentType: res.headers.get('content-type') ?? undefined,
        ogImage: firstMatch(/<meta\b[^>]*\bproperty="og:image"[^>]*\bcontent="([^"]*)"/i, body),
      };
    };
    const routes: ServedRoute[] = [];
    for (const routePath of options.paths) routes.push(await request(routePath));
    const followed: ServedRoute[] = [];
    for (const routePath of options.followUp?.(routes) ?? [])
      followed.push(await request(routePath));
    const probed: ProbeAnswer[] = [];
    for (const probe of options.probes ?? []) {
      const res = await fetch(`${base}${probe.path}`, {
        headers: probe.headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(120_000),
      });
      probed.push({ ...probe, status: res.status, body: await res.text() });
    }
    // A reload a request causes is logged after its answer; let the log catch up before the server is stopped.
    if (followed.length > 0) await sleep(2_000);
    return { started, output, routes, followed, probed, port };
  } finally {
    if (pid !== undefined) {
      killProcessGroup(pid);
      untrackProcessGroup(pid);
    } else {
      child.kill('SIGKILL');
    }
  }
}
