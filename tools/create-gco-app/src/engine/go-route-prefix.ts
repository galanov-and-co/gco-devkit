/**
 * Where a Go service serves its API routes.
 *
 * A product's backend is reached at `<product-domain>/server/*`: the hub gateway routes that path to
 * the product's door and forwards it unchanged, `/server` included (gco-infra's hub two-server RFC,
 * T2 "one hub gateway Worker"). A modulith therefore serves at `/server`. The project's first Go
 * component is that modulith; every later one serves under `/server/<name>`.
 *
 * The prefix is a default, not a contract: the hub reads a service's public paths from the `routes`
 * the product's app file declares, so each prefix chosen here must be declared there.
 *
 * Templates read it as `it.goRoutePrefix(name, components)`; compose.yaml's router rule and the
 * OpenAPI component config call it too, so the prefix has one source.
 */
export const SERVER_ROUTE_PREFIX = '/server';

/**
 * Routes the first Go component serves under `/server` (`packages/openapi/server.yaml`'s paths). A later Go
 * component named after one would take that route from it.
 */
export const FIRST_GO_SERVICE_ROUTES: readonly string[] = ['health'];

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
 * The dev stack's Traefik router rule for a Go service. The first takes `PathPrefix(/server)`. A later one
 * matches only its own path segment: Traefik's `PathPrefix` is a plain string prefix, so
 * `PathPrefix(/server/bill)` would also take the first service's `/server/billing`. Traefik ranks rules by
 * length, so the longer `PathRegexp` rule wins over the first's `PathPrefix` for the paths it matches.
 */
export function goRouterRule(name: string, components: readonly NamedComponent[]): string {
  const prefix = goRoutePrefix(name, components);
  if (prefix === SERVER_ROUTE_PREFIX) return `PathPrefix(\`${prefix}\`)`;
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `PathRegexp(\`^${escaped}(/|$)\`)`;
}

/** Refuse a later Go component whose `/server/<name>` would take a route the first Go component serves. */
export function assertGoRouteNames(components: readonly NamedComponent[]): void {
  const first = firstGo(components);
  if (first === undefined) return;
  for (const c of components) {
    if (c.type !== 'go' || c === first || !FIRST_GO_SERVICE_ROUTES.includes(c.name)) continue;
    throw new Error(
      `Go component "${c.name}" would serve at ${SERVER_ROUTE_PREFIX}/${c.name}, which the first Go component ` +
        `"${first.name}" serves. Choose another name.`,
    );
  }
}
