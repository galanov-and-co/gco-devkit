import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isHttpWorker, type Component } from './template.js';

/**
 * Where a backend component, an HTTP Worker or a Go service, serves its API, and which OpenAPI spec it implements.
 *
 * A component records an `area` and serves at `/api/<area>`, or records `internal` and has no public address. The one
 * place that turns either into a prefix is `apiPrefix`: the Worker's `basePath` and routes, the Go service's
 * `StripPrefix`, compose.yaml's router rules, the website's dev proxy and the OpenAPI component config all read it.
 *
 * A component with neither is of a project from before areas. It keeps its address: the first Go service at `/server`,
 * a later one at `/server/<name>`, and a Worker at `/edge/<name>`. `create` and `add` make no new one.
 */
type Backend = Pick<Component, 'type' | 'name' | 'role' | 'area' | 'internal'>;

/** A component that serves HTTP requests: an HTTP Worker or a Go service. A host of Durable Object classes does not. */
export function isBackend(component: Pick<Component, 'type' | 'role'>): boolean {
  return component.type === 'go' || isHttpWorker(component);
}

/** Whether `component` is from before areas: a backend with neither `area` nor `internal`. */
export function isWithoutArea(component: Backend): boolean {
  return isBackend(component) && component.area === undefined && component.internal !== true;
}

/** Whether `component` is the first of its type without an area, which owns that type's shared spec. */
function isFirstWithoutArea(component: Backend, components: readonly Backend[]): boolean {
  const first = components.find((c) => c.type === component.type && isWithoutArea(c));
  return first === undefined || first.name === component.name;
}

/** The path prefix `component` serves its API under; undefined for one with no public API. */
export function apiPrefix(component: Backend, components: readonly Backend[]): string | undefined {
  if (!isBackend(component) || component.internal === true) return undefined;
  if (component.area !== undefined) return `/api/${component.area}`;
  if (component.type === 'worker') return `/edge/${component.name}`;
  return isFirstWithoutArea(component, components) ? '/server' : `/server/${component.name}`;
}

/** The backends of `components` with a public address, each with its prefix: the longest first, so a nested area wins. */
export function publicBackends<T extends Backend>(components: readonly T[]): { component: T; prefix: string }[] {
  return components
    .flatMap((component) => {
      const prefix = apiPrefix(component, components);
      return prefix === undefined ? [] : [{ component, prefix }];
    })
    .sort((a, b) => b.prefix.length - a.prefix.length);
}

/**
 * A Traefik router rule that matches `prefix` only as whole path segments. Traefik's `PathPrefix` is a plain
 * string prefix, so `PathPrefix(/api/user)` would also take `/api/users`.
 */
export function pathSegmentRule(prefix: string): string {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return `PathRegexp(\`^${escaped}(/|$)\`)`;
}

/** The directory of the project's shared OpenAPI specs. */
const SPECS_DIR = 'packages/openapi';

/** The file under `packages/openapi/` that describes an area's API: `user.yaml`, `user.session.yaml` when nested. */
export function areaSpecName(area: string): string {
  return `${area.replaceAll('/', '.')}.yaml`;
}

/** An internal component's spec, in its own directory. */
const OWN_SPEC = 'openapi.yaml';

/** The OpenAPI spec a backend implements. */
export interface BackendSpec {
  /** The spec, relative to the project root. */
  source: string;
  /** What the component generates its code from, relative to its directory: the bundled spec, or its own file. */
  input: string;
  /** The file name `packages/openapi/config.yaml` gives the component's `api` block; undefined for one without it. */
  api?: string;
}

/**
 * The spec `component` implements: its area's, its own `openapi.yaml` when it is internal, or its type's shared one
 * (`server.yaml`, `edge.yaml`) when it has no area. The toolkit takes a spec on one component only, so of those
 * without an area the first of each type owns the shared one.
 */
export function backendSpec(component: Backend & Pick<Component, 'path'>, components: readonly Backend[]): BackendSpec {
  if (component.internal === true) {
    return { source: path.posix.join(component.path, OWN_SPEC), input: OWN_SPEC };
  }
  const name =
    component.area !== undefined ? areaSpecName(component.area) : component.type === 'go' ? 'server.yaml' : 'edge.yaml';
  const owns = component.area !== undefined || isFirstWithoutArea(component, components);
  return {
    source: path.posix.join(SPECS_DIR, name),
    input: path.posix.relative(component.path, path.posix.join(SPECS_DIR, 'dist', name)),
    ...(owns ? { api: name } : {}),
  };
}

/** The backends whose API a website or an app generates a client of, those that own a spec: Go services, then Workers. */
export function apiOwners<T extends Backend & Pick<Component, 'path'>>(components: readonly T[]): T[] {
  const owners = components.filter((c) => isBackend(c) && backendSpec(c, components).api !== undefined);
  return [...owners.filter((c) => c.type === 'go'), ...owners.filter((c) => c.type !== 'go')];
}

/**
 * The first path segments of an OpenAPI document's `paths`: `/health` and `/v1/users/{id}` give `health` and `v1`.
 */
export function firstPathSegments(openapiYaml: string): string[] {
  const doc = parseYaml(openapiYaml) as { paths?: Record<string, unknown> } | null;
  const segments = Object.keys(doc?.paths ?? {}).map((p) => p.split('/').find((s) => s !== ''));
  return [...new Set(segments.filter((s): s is string => s !== undefined))];
}

/** Areas whose spec would take the name of another file in `packages/openapi/`. */
const RESERVED_AREAS: readonly string[] = ['common', 'config', 'edge', 'redocly', 'server'];

/** A path segment an area is made of. */
const SEGMENT = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Why `area` cannot be an API's address, or undefined when it can. */
function areaShapeProblem(area: string): string | undefined {
  const [first = '', sub, ...rest] = area.split('/');
  if (![first, ...(sub === undefined ? [] : [sub])].every((s) => SEGMENT.test(s)) || rest.length > 0) {
    return `area "${area}" is not one plain segment, such as "user", or a nested area, such as "user/session" (lowercase letters, digits and hyphens)`;
  }
  if (RESERVED_AREAS.includes(first) && sub === undefined) {
    return `area "${area}" is reserved: ${SPECS_DIR}/${areaSpecName(area)} is another file`;
  }
  if (sub !== undefined && /^(health|v\d+)$/.test(sub)) {
    return `area "${area}" is taken: every API serves its own health probe and versions at /health and /v1`;
  }
  return undefined;
}

/**
 * Why `component`'s `area` and `internal` cannot stand in `components`, or undefined when they can. The same rules, in
 * the same words, are gco-doctor's `api-areas`; `api-areas.cases.json` holds the cases both are tested on.
 *
 * `firstSegments` gives the first path segments of an area component's spec: a nested area's requests go to its own
 * component, so its parent must serve no path of that name, and none that starts with a path parameter.
 */
export function areaProblem<T extends Backend>(
  component: T,
  components: readonly T[],
  firstSegments: (component: T) => readonly string[],
): string | undefined {
  const { area, internal } = component;
  const label = `${component.type} "${component.name}"`;
  if (!isBackend(component)) {
    return area === undefined && internal === undefined
      ? undefined
      : `${label} takes no --area and no --internal: only an HTTP Worker or a Go service serves an API`;
  }
  if (area !== undefined && internal !== undefined) {
    return `${label} takes one of --area and --internal, not both`;
  }
  if (area === undefined) {
    return internal !== undefined
      ? undefined
      : `${label} needs --area <area>, to serve at /api/<area>, or --internal, for no public address`;
  }
  const shape = areaShapeProblem(area);
  if (shape !== undefined) return `${label}: ${shape}`;

  const others = components.filter((c) => c.name !== component.name && c.area !== undefined);
  const taken = others.find((c) => c.area === area);
  if (taken !== undefined) return `${label}: area "${area}" is ${taken.type} "${taken.name}"'s already`;

  const [first, sub] = area.split('/');
  const pairs = [
    ...(sub === undefined ? [] : others.filter((c) => c.area === first).map((parent) => ({ parent, nested: component }))),
    ...(sub === undefined ? others.filter((c) => c.area?.startsWith(`${area}/`)).map((nested) => ({ parent: component, nested })) : []),
  ];
  for (const { parent, nested } of pairs) {
    const segments = firstSegments(parent);
    const name = nested.area!.split('/')[1]!;
    const parameter = segments.find((s) => s.startsWith('{'));
    const spec = `${SPECS_DIR}/${areaSpecName(parent.area!)}`;
    if (parameter !== undefined) {
      return `${label}: a path in ${spec} starts with ${parameter}, a path parameter, which matches /api/${nested.area} too. Give that path a fixed first segment first`;
    }
    if (segments.includes(name)) {
      return `${label}: ${spec} has a path that starts with /${name}, which /api/${nested.area} would take`;
    }
  }
  return undefined;
}

/**
 * Names no website may take: a website serves under `/<name>` once two share a host, so these would take the
 * backends' prefixes.
 */
const RESERVED_WEBSITE_NAMES: readonly string[] = ['api', 'edge', 'server'];

/** Refuse a website named after a backend prefix (`api`, `edge`, `server`). */
export function assertNotReservedRouteName(type: string, name: string): void {
  if (type !== 'website' || !RESERVED_WEBSITE_NAMES.includes(name)) return;
  throw new Error(
    `Component name "${name}" is reserved: a website named "${name}" would serve at /${name}, a backend's ` +
      `prefix. Choose another name.`,
  );
}
