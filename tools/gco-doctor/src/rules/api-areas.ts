import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

import type { Component } from '../manifest.js';
import type { Rule, RuleResult } from '../types.js';

/**
 * What `create-gco-app create` and `add` refuse of a component's `area` and `internal`, found in a project's
 * `.gco.spec.json`: the same rules in the same words as its `areaProblem`. `tests/api-areas.cases.json` holds the
 * cases both are tested on.
 */

const SPECS_DIR = 'packages/openapi';
const MANIFEST = '.gco.spec.json';

/** A path segment an area is made of. */
const SEGMENT = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Areas whose spec would take the name of another file in `packages/openapi/`. */
const RESERVED_AREAS: readonly string[] = ['common', 'config', 'edge', 'redocly', 'server'];

/** Websites whose `/<name>` base would take a backend's prefix. */
const RESERVED_WEBSITE_NAMES: readonly string[] = ['api', 'edge', 'server'];

const specName = (area: string): string => `${area.replaceAll('/', '.')}.yaml`;

const isBackend = ({ type, role }: Component): boolean =>
  type === 'go' || (type === 'worker' && role !== 'durable-object');

/** A finding against `component`, before its resource and file are known. */
type Finding = Pick<RuleResult, 'message' | 'action'> & Partial<Pick<RuleResult, 'file' | 'severity'>>;

/** Why `area` cannot be an API's address, or undefined when it can. */
function areaShapeProblem(area: unknown): string | undefined {
  const [first = '', sub, ...rest] = typeof area === 'string' ? area.split('/') : [];
  if (![first, ...(sub === undefined ? [] : [sub])].every((s) => SEGMENT.test(s)) || rest.length > 0) {
    return `area ${JSON.stringify(area)} is not one plain segment, such as "user", or a nested area, such as "user/session" (lowercase letters, digits and hyphens)`;
  }
  if (RESERVED_AREAS.includes(first) && sub === undefined) {
    return `area "${first}" is reserved: ${SPECS_DIR}/${specName(first)} is another file`;
  }
  if (sub !== undefined && /^(health|v\d+)$/.test(sub)) {
    return `area "${first}/${sub}" is taken: every API serves its own health probe and versions at /health and /v1`;
  }
  return undefined;
}

/** The finding on `component`'s own `area` and `internal`, read without the rest of the project. */
function ownFinding(component: Component): Finding | undefined {
  const { type, name, area, internal } = component;
  const label = `${type} "${name}"`;
  if (type === 'website' && RESERVED_WEBSITE_NAMES.includes(name)) {
    return {
      message: `Component name "${name}" is reserved: a website named "${name}" would serve at /${name}, a backend's prefix`,
      action: 'Rename the website',
    };
  }
  if (!isBackend(component)) {
    if (area === undefined && internal === undefined) return undefined;
    return {
      message: `${label} takes no --area and no --internal: only an HTTP Worker or a Go service serves an API`,
      action: `Remove its "area" and "internal" from ${MANIFEST}`,
    };
  }
  if (area !== undefined && internal !== undefined) {
    return {
      message: `${label} takes one of --area and --internal, not both`,
      action: `Keep "area" or "internal" in ${MANIFEST}, whichever its routes say`,
    };
  }
  if (internal !== undefined && internal !== true) {
    return { message: `${label} has "internal": ${JSON.stringify(internal)}`, action: 'Write "internal": true, or remove the key' };
  }
  if (area === undefined && internal === undefined) {
    return {
      severity: 'warn',
      message: `${label} needs --area <area>, to serve at /api/<area>, or --internal, for no public address`,
      action:
        `Its address is from before areas, and it keeps working there. To move it, record "area" or "internal": true ` +
        `in ${MANIFEST} and change its prefix, routes and spec to match`,
    };
  }
  if (area === undefined) return undefined;
  const shape = areaShapeProblem(area);
  return shape === undefined
    ? undefined
    : { message: `${label}: ${shape}`, action: `Give it another "area" in ${MANIFEST}, and move its prefix and spec to it` };
}

/** The first path segments of the spec of `area`, or why they cannot be read. */
async function firstSegments(projectRoot: string, area: string): Promise<string[] | { unreadable: string }> {
  try {
    const doc = parseYaml(await readFile(path.join(projectRoot, SPECS_DIR, specName(area)), 'utf-8')) as {
      paths?: Record<string, unknown>;
    } | null;
    return Object.keys(doc?.paths ?? {}).flatMap((p) => p.split('/').find((s) => s !== '') ?? []);
  } catch (error) {
    return { unreadable: error instanceof Error ? error.message : String(error) };
  }
}

/** What `parent`'s spec says against `nested`, a component whose area is inside its own. */
async function nestedFinding(projectRoot: string, parent: string, nested: string): Promise<Finding | undefined> {
  const file = `${SPECS_DIR}/${specName(parent)}`;
  const name = nested.slice(parent.length + 1);
  const segments = await firstSegments(projectRoot, parent);
  if (!Array.isArray(segments)) {
    return {
      file,
      message: `Cannot read ${file}, whose paths area "${nested}" is checked against: ${segments.unreadable}`,
      action: 'Restore the spec',
    };
  }
  const parameter = segments.find((s) => s.startsWith('{'));
  if (parameter !== undefined) {
    return {
      file,
      message: `a path in ${file} starts with ${parameter}, a path parameter, which matches /api/${nested} too`,
      action: 'Give that path a fixed first segment',
    };
  }
  if (!segments.includes(name)) return undefined;
  return {
    file,
    message: `${file} has a path that starts with /${name}, which /api/${nested} would take`,
    action: 'Rename the path, or give the nested API another area',
  };
}

export const apiAreasRule: Rule = {
  name: 'api-areas',
  async run(projectRoot, manifest) {
    const { components } = manifest.spec;
    const results: RuleResult[] = [];
    for (const component of components) {
      const report = (finding: Finding): number =>
        results.push({ resource: component.path, file: MANIFEST, severity: 'error', ...finding });
      const own = ownFinding(component);
      if (own !== undefined) {
        report(own);
        continue;
      }
      const { area } = component;
      if (typeof area !== 'string') continue;
      const label = `${component.type} "${component.name}"`;
      const others = components.filter((c) => c !== component && isBackend(c));
      const taken = others.find((c) => c.area === area);
      if (taken !== undefined) {
        report({
          message: `${label}: area "${area}" is ${taken.type} "${taken.name}"'s already`,
          action: `Give one of the two another "area" in ${MANIFEST}, and move its prefix and spec to it`,
        });
        continue;
      }
      const parent = area.includes('/') ? area.split('/')[0]! : area;
      const nested = area.includes('/')
        ? others.some((c) => c.area === parent) ? [area] : []
        : others.flatMap((c) => (typeof c.area === 'string' && c.area.startsWith(`${area}/`) ? [c.area] : []));
      for (const inner of nested) {
        const finding = await nestedFinding(projectRoot, parent, inner);
        if (finding !== undefined) report({ ...finding, message: `${label}: ${finding.message}` });
      }
    }
    return results;
  },
};
