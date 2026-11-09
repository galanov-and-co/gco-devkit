/**
 * Routed-health readiness for the acceptance live stack (gco-devkit#552).
 *
 * `docker compose up --wait` returns once every container that declares a
 * healthcheck reports healthy. Traefik's Docker provider filters such a
 * container out until then, and adds its router only on a later configuration
 * pass. On the 2026-09-25 runs that came about 2 s after the healthy event. A
 * request in that window gets Traefik's own `404 page not found`, and the e2e
 * smoke's first backend probe landed there in 4 of 14 local runs. So after
 * `up --wait`, the harness polls each routed health path THROUGH Traefik
 * until it answers 2xx.
 *
 * The paths come from `compose.yaml` itself, from every service that Traefik
 * routes (`traefik.enable=true`) and that declares a healthcheck:
 *
 * - a healthcheck probing an HTTP URL on its own container (a worker): the
 *   path of that URL, which is the path the service serves behind its router;
 * - a healthcheck running the image's `healthcheck` command (a Go service,
 *   whose command probes its process-only root /health): the path its router
 *   rule matches, plus `/health`, which the service serves under its API
 *   prefix. That path is the rule's `PathPrefix`, or for a Go service, the
 *   first included, the literal path of its segment-bounded
 *   `PathRegexp(^<prefix>(/|$))`.
 *
 * A routed service without a healthcheck (a frontend) is not filtered by
 * Traefik, so it has no unhealthy window to wait out and no health path to
 * poll.
 */

import { parse as parseYaml } from 'yaml';

/** The URL a container healthcheck probes on its own container. */
const CONTAINER_HEALTH_URL = /https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(\/[^\s'"`|)]*)/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Compose labels come as a list of `key=value` strings or as a map. */
function traefikEnabled(labels: unknown): boolean {
  if (Array.isArray(labels)) {
    return labels.some((label) => typeof label === 'string' && label.trim() === 'traefik.enable=true');
  }
  if (isRecord(labels)) {
    const value = labels['traefik.enable'];
    return value === true || value === 'true';
  }
  return false;
}

/** The `PathPrefix` of a Traefik router rule label. */
const ROUTER_PATH_PREFIX = /^traefik\.http\.routers\.[^.=]+\.rule=.*PathPrefix\(`([^`]+)`\)/;

/** The literal path of a segment-bounded `PathRegexp(^<path>(/|$))` router rule label (`pathSegmentRule`). */
const ROUTER_PATH_SEGMENT = /^traefik\.http\.routers\.[^.=]+\.rule=.*PathRegexp\(`\^((?:[^`\\()]|\\.)+)\(\/\|\$\)`\)/;

/** The path the service's router rule matches, from list- or map-form labels. */
function routerPathPrefix(labels: unknown): string | undefined {
  const entries = Array.isArray(labels)
    ? labels.filter((label): label is string => typeof label === 'string')
    : isRecord(labels)
      ? Object.entries(labels).map(([key, value]) => `${key}=${String(value)}`)
      : [];
  for (const entry of entries) {
    const match = ROUTER_PATH_PREFIX.exec(entry.trim());
    if (match?.[1]) return match[1];
    const segment = ROUTER_PATH_SEGMENT.exec(entry.trim());
    if (segment?.[1]) return segment[1].replace(/\\(.)/g, '$1');
  }
  return undefined;
}

/** Whether a healthcheck runs the image's own `healthcheck` command. */
function runsHealthcheckCommand(healthcheck: unknown): boolean {
  if (!isRecord(healthcheck)) return false;
  const test = healthcheck['test'];
  return Array.isArray(test) && test[0] === 'CMD' && test[1] === 'healthcheck' && test.length === 2;
}

function healthcheckText(healthcheck: unknown): string {
  if (!isRecord(healthcheck)) return '';
  const test = healthcheck['test'];
  if (typeof test === 'string') return test;
  if (Array.isArray(test)) return test.filter((part) => typeof part === 'string').join(' ');
  return '';
}

/**
 * The health path of every Traefik-routed service whose healthcheck probes an
 * HTTP URL or runs the `healthcheck` command, sorted. Services that are not
 * routed (databases, one-shot migrations) and routed services without such a
 * healthcheck are left out.
 */
export function routedHealthPaths(composeYaml: string): string[] {
  const doc: unknown = parseYaml(composeYaml);
  const services = isRecord(doc) && isRecord(doc['services']) ? doc['services'] : {};
  const paths: string[] = [];
  for (const service of Object.values(services)) {
    if (!isRecord(service) || !traefikEnabled(service['labels'])) continue;
    const match = CONTAINER_HEALTH_URL.exec(healthcheckText(service['healthcheck']));
    if (match?.[1]) {
      paths.push(match[1]);
      continue;
    }
    const prefix = runsHealthcheckCommand(service['healthcheck']) ? routerPathPrefix(service['labels']) : undefined;
    if (prefix) paths.push(`${prefix.replace(/\/$/, '')}/health`);
  }
  return paths.sort();
}

/** What the poll saw for one path, up to its first 2xx. */
export interface RouteWait {
  readonly path: string;
  /** Requests sent, including the one that answered 2xx. */
  readonly attempts: number;
  /** Milliseconds from the start of the poll to the first 2xx. */
  readonly readyAfterMs: number;
  /** Each non-2xx status or request error seen before the 2xx, in order. */
  readonly notReady: readonly string[];
}

export interface WaitForRoutesOptions {
  /** Give up after this long. Default 60 s. */
  readonly timeoutMs?: number;
  /** Pause between attempts on one path. Default 250 ms. */
  readonly intervalMs?: number;
  /** Per-request timeout. Default 5 s. */
  readonly requestTimeoutMs?: number;
  /** Injected for unit tests. */
  readonly fetchImpl?: (url: string, init: { signal: AbortSignal }) => Promise<{ status: number; ok: boolean }>;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * Poll `baseUrl + path` for every path until each answers 2xx. Resolves with
 * what each poll saw. Rejects once `timeoutMs` passes with any path not ready,
 * naming each such path, its attempts and its last answer. The deadline is
 * checked after each failed request, so the wait can run one
 * `requestTimeoutMs` past it.
 */
export async function waitForRoutedHealth(
  baseUrl: string,
  paths: readonly string[],
  options: WaitForRoutesOptions = {},
): Promise<RouteWait[]> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const intervalMs = options.intervalMs ?? 250;
  const requestTimeoutMs = options.requestTimeoutMs ?? 5_000;
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const start = now();

  const pollOne = async (routePath: string): Promise<RouteWait | { path: string; failed: string }> => {
    const notReady: string[] = [];
    let attempts = 0;
    for (;;) {
      attempts += 1;
      let answer: string;
      try {
        const response = await fetchImpl(`${baseUrl}${routePath}`, {
          signal: AbortSignal.timeout(requestTimeoutMs),
        });
        if (response.ok) {
          return { path: routePath, attempts, readyAfterMs: now() - start, notReady };
        }
        answer = String(response.status);
      } catch (error) {
        answer = `error: ${error instanceof Error ? error.message : String(error)}`;
      }
      notReady.push(answer);
      if (now() - start >= timeoutMs) {
        return { path: routePath, failed: `${routePath}: ${attempts} attempt(s), last answer ${answer}` };
      }
      await sleep(intervalMs);
    }
  };

  const results = await Promise.all(paths.map(pollOne));
  const failed = results.flatMap((result) => ('failed' in result ? [result.failed] : []));
  if (failed.length > 0) {
    throw new Error(
      `live-stack: routed health paths did not answer 2xx through Traefik at ${baseUrl} ` +
        `within ${timeoutMs + requestTimeoutMs} ms (a ${timeoutMs} ms deadline, checked after each ` +
        `request of up to ${requestTimeoutMs} ms) ` +
        `after \`docker compose up --wait\`:\n  ${failed.join('\n  ')}`,
    );
  }
  return results.filter((result): result is RouteWait => !('failed' in result));
}
