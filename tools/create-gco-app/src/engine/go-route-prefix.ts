import path from 'node:path';
import { parse as parseYaml } from 'yaml';

/**
 * Where a Go service serves its API routes.
 *
 * A product's backend is reached at `<product-domain>/server/*`. Traefik in the dev stack, and the hub
 * gateway once it is built, forward that path unchanged, `/server` included (gco-infra's hub
 * two-server RFC, T2 "one hub gateway Worker"). A modulith therefore serves at `/server`. The project's first Go
 * component is that modulith; every later one serves under `/server/<name>`.
 *
 * The prefix is a default, not a contract: the hub reads a service's public paths from the `routes`
 * the product's app file declares, so each prefix chosen here must be declared there.
 *
 * Templates read it as `it.goRoutePrefix(name, components)`; compose.yaml's router rule and the
 * OpenAPI component config call it too, so the prefix has one source.
 */
export const SERVER_ROUTE_PREFIX = '/server';

/** Where the first Go component's routes are declared, relative to the project root. */
export const SERVER_SPEC_PATH = path.join('packages', 'openapi', 'server.yaml');

/**
 * The first path segments of an OpenAPI document's `paths`: `/health` and `/payments/{id}` give `health` and
 * `payments`. The first Go component serves every path in `packages/openapi/server.yaml`, so these are the
 * names a later Go component's `/server/<name>` would take from it.
 */
export function firstPathSegments(openapiYaml: string): string[] {
  const doc = parseYaml(openapiYaml) as { paths?: Record<string, unknown> } | null;
  const segments = Object.keys(doc?.paths ?? {}).map((p) => p.split('/').find((s) => s !== ''));
  return [...new Set(segments.filter((s): s is string => s !== undefined))];
}

interface NamedComponent {
  type: string;
  name: string;
}

function firstGo(components: readonly NamedComponent[]): NamedComponent | undefined {
  return components.find((c) => c.type === 'go');
}

export function goRoutePrefix(name: string, components: readonly NamedComponent[]): string {
  const first = firstGo(components);
  return first === undefined || first.name === name
    ? SERVER_ROUTE_PREFIX
    : `${SERVER_ROUTE_PREFIX}/${name}`;
}

/**
 * A Traefik router rule that matches `prefix` only as whole path segments. Traefik's `PathPrefix` is a plain
 * string prefix, so `PathPrefix(/server)` would also take `/servers`, and `PathPrefix(/edge/api)` a Worker
 * named `apix`.
 */
export function pathSegmentRule(prefix: string): string {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `PathRegexp(\`^${escaped}(/|$)\`)`;
}

/**
 * The dev stack's Traefik router rule for a Go service: it matches only the service's own path segment, so
 * `/server/bill` never takes the first service's `/server/billing`. Traefik ranks rules by length, so a later
 * service's longer rule wins over the first's for the paths it matches.
 */
export function goRouterRule(name: string, components: readonly NamedComponent[]): string {
  return pathSegmentRule(goRoutePrefix(name, components));
}

/**
 * Names no frontend may take: a frontend serves under `/<name>` once a product has two, so these would take
 * the backends' prefixes.
 */
const RESERVED_ROUTE_NAMES: Readonly<Record<string, string>> = { server: SERVER_ROUTE_PREFIX, edge: '/edge' };

/** Refuse a frontend named after a backend prefix (`server`, `edge`). Other types serve under a prefix of their own. */
export function assertNotReservedRouteName(type: string, name: string): void {
  const prefix = RESERVED_ROUTE_NAMES[name];
  if (type !== 'frontend' || prefix === undefined) return;
  throw new Error(
    `Component name "${name}" is reserved: a frontend named "${name}" would serve at ${prefix}, a backend's ` +
      `prefix. Choose another name.`,
  );
}

/**
 * Refuse a later Go component whose `/server/<name>` would take a route the first Go component serves:
 * `firstServiceSegments` are the first path segments of the first component's spec (`firstPathSegments`). A
 * segment that is a path parameter (`{tenant}`) matches every name. Given `only`, check that component alone;
 * otherwise check every later one.
 */
export function assertGoRouteNames(
  components: readonly NamedComponent[],
  firstServiceSegments: readonly string[],
  only?: string,
): void {
  const first = firstGo(components);
  if (first === undefined) return;
  const parameter = firstServiceSegments.find((s) => s.startsWith('{'));
  for (const c of components) {
    if (c.type !== 'go' || c === first || (only !== undefined && c.name !== only)) continue;
    const served = `Go component "${c.name}" would serve at ${SERVER_ROUTE_PREFIX}/${c.name}, which the first Go component "${first.name}" serves`;
    if (parameter !== undefined) {
      throw new Error(
        `${served}: a path in ${SERVER_SPEC_PATH} starts with ${parameter}, a path parameter, which matches ` +
          `every ${SERVER_ROUTE_PREFIX}/<name>. Give that path a fixed first segment first.`,
      );
    }
    if (firstServiceSegments.includes(c.name)) throw new Error(`${served}. Choose another name.`);
  }
}
