/**
 * Where a Go service serves its API routes.
 *
 * A product's backend is reached at `<product-domain>/server/*`: the hub gateway routes that path to
 * the product's door and forwards it unchanged, `/server` included (gco-infra's hub two-server RFC,
 * T2 "one hub gateway Worker"). A modulith therefore serves at `/server`. The project's first Go
 * component is that modulith; every later one serves under `/server/<name>`, a longer prefix, so the
 * dev stack's Traefik (which ranks rules by length) and the gateway's prefix match send its paths to
 * it rather than to the first.
 *
 * Templates read it as `it.goRoutePrefix(name, components)`; compose.yaml's router rule and the
 * OpenAPI component config call it too, so the prefix has one source.
 */
export const SERVER_ROUTE_PREFIX = '/server';

export function goRoutePrefix(
  name: string,
  components: readonly { type: string; name: string }[],
): string {
  const first = components.find((c) => c.type === 'go');
  return first === undefined || first.name === name
    ? SERVER_ROUTE_PREFIX
    : `${SERVER_ROUTE_PREFIX}/${name}`;
}
