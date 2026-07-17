/**
 * Parser and validator for packages/openapi/config.yaml.
 *
 * Exported for use by build pipeline and codegen scripts.
 */

import jsYaml from "js-yaml";
import fs from "node:fs";
import path from "node:path";

import type { ApiBlock, ComponentConfig, Config } from "./config-types.js";

export type { ApiBlock, ComponentConfig, Config };

// ---------------------------------------------------------------------------
// Default path resolution
// ---------------------------------------------------------------------------

/**
 * Resolve the default config.yaml path given a repo root directory.
 * Callers may also pass a fully qualified config file path directly.
 */
export function resolveConfigPath(repoRoot: string): string {
  return path.join(repoRoot, "packages", "openapi", "config.yaml");
}

// ---------------------------------------------------------------------------
// Raw YAML shape (before validation)
// ---------------------------------------------------------------------------

interface RawApiBlock {
  openapi?: unknown;
  prefix?: unknown;
}

interface RawComponent {
  name?: unknown;
  path?: unknown;
  api?: unknown;
  calls?: unknown;
  clientMode?: unknown;
}

const CLIENT_MODES = ["fetch", "react-query"] as const;

interface RawConfig {
  components?: unknown;
}

// ---------------------------------------------------------------------------
// Individual field validators
// ---------------------------------------------------------------------------

function validateApiBlock(raw: RawApiBlock, componentName: string): ApiBlock {
  const { openapi, prefix } = raw;

  if (typeof openapi !== "string" || openapi.trim() === "") {
    throw new Error(
      `Component "${componentName}": api.openapi must be a non-empty string`,
    );
  }
  if (typeof prefix !== "string" || !prefix.startsWith("/")) {
    throw new Error(
      `Component "${componentName}": api.prefix must start with "/"`,
    );
  }

  return { openapi, prefix };
}

function validateComponent(raw: RawComponent, index: number): ComponentConfig {
  const label = typeof raw.name === "string" ? `"${raw.name}"` : `#${index}`;

  if (typeof raw.name !== "string" || raw.name.trim() === "") {
    throw new Error(`Component ${label}: name must be a non-empty string`);
  }
  if (typeof raw.path !== "string" || raw.path.trim() === "") {
    throw new Error(`Component ${label}: path must be a non-empty string`);
  }

  const component: ComponentConfig = { name: raw.name, path: raw.path };

  if (raw.api !== undefined && raw.api !== null) {
    if (typeof raw.api !== "object" || Array.isArray(raw.api)) {
      throw new Error(`Component ${label}: api must be an object`);
    }
    component.api = validateApiBlock(raw.api, raw.name);
  }

  if (raw.calls !== undefined && raw.calls !== null) {
    if (!Array.isArray(raw.calls)) {
      throw new Error(`Component ${label}: calls must be an array`);
    }
    for (const entry of raw.calls) {
      if (typeof entry !== "string") {
        throw new Error(
          `Component ${label}: all calls entries must be strings`,
        );
      }
    }
    component.calls = raw.calls as string[];
  }

  if (raw.clientMode !== undefined && raw.clientMode !== null) {
    if (
      typeof raw.clientMode !== "string" ||
      !(CLIENT_MODES as readonly string[]).includes(raw.clientMode)
    ) {
      throw new Error(
        `Component ${label}: clientMode must be one of ${CLIENT_MODES.map((m) => `"${m}"`).join(", ")}`,
      );
    }
    component.clientMode = raw.clientMode as (typeof CLIENT_MODES)[number];
  }

  return component;
}

// ---------------------------------------------------------------------------
// Graph validation helpers
// ---------------------------------------------------------------------------

/**
 * Detect cycles in the calls graph using DFS with a colour map.
 * Returns the cycle path as an array of names if found, or null.
 */
function findCycle(components: ComponentConfig[]): string[] | null {
  const graph = new Map<string, string[]>();
  for (const c of components) {
    graph.set(c.name, c.calls ?? []);
  }

  // white = unvisited, gray = in-stack, black = done
  const color = new Map<string, "white" | "gray" | "black">();
  for (const c of components) {
    color.set(c.name, "white");
  }

  const stack: string[] = [];

  function dfs(node: string): string[] | null {
    color.set(node, "gray");
    stack.push(node);

    for (const neighbour of graph.get(node) ?? []) {
      const nc = color.get(neighbour);
      if (nc === "gray") {
        // Cycle detected — slice from where the cycle starts
        const cycleStart = stack.indexOf(neighbour);
        return [...stack.slice(cycleStart), neighbour];
      }
      if (nc === "white") {
        const result = dfs(neighbour);
        if (result !== null) return result;
      }
    }

    stack.pop();
    color.set(node, "black");
    return null;
  }

  for (const c of components) {
    if (color.get(c.name) === "white") {
      const result = dfs(c.name);
      if (result !== null) return result;
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Cross-component validation
// ---------------------------------------------------------------------------

/**
 * Run all cross-component validation rules.
 * Returns an array of error messages (empty if valid).
 */
export function validateComponents(
  components: ComponentConfig[],
  openapiDir: string,
): string[] {
  const errors: string[] = [];

  // Rule 2: unique names
  const names = components.map((c) => c.name);
  const seenNames = new Set<string>();
  for (const name of names) {
    if (seenNames.has(name)) {
      errors.push(`Duplicate component name: "${name}"`);
    }
    seenNames.add(name);
  }

  // Rule 3: unique paths
  const seenPaths = new Set<string>();
  for (const c of components) {
    if (seenPaths.has(c.path)) {
      errors.push(
        `Duplicate component path: "${c.path}" (component "${c.name}")`,
      );
    }
    seenPaths.add(c.path);
  }

  // Rule 8: no duplicate api.openapi values
  const seenOpenapi = new Map<string, string>();
  for (const c of components) {
    if (c.api) {
      const existing = seenOpenapi.get(c.api.openapi);
      if (existing !== undefined) {
        errors.push(
          `Duplicate api.openapi value "${c.api.openapi}" in components "${existing}" and "${c.name}"`,
        );
      } else {
        seenOpenapi.set(c.api.openapi, c.name);
      }
    }
  }

  // Build name → component map for calls validation
  const byName = new Map<string, ComponentConfig>();
  for (const c of components) {
    byName.set(c.name, c);
  }

  // Rules 4 & 5: calls references
  for (const c of components) {
    for (const dep of c.calls ?? []) {
      const target = byName.get(dep);
      if (target === undefined) {
        // Rule 4: unknown reference
        errors.push(`Component "${c.name}" calls unknown component "${dep}"`);
      } else if (target.api === undefined) {
        // Rule 5: called component has no api block
        errors.push(
          `Component "${c.name}" calls "${dep}", but "${dep}" has no api block`,
        );
      }
    }
  }

  // Rule 6: no cycles
  const cycle = findCycle(components);
  if (cycle !== null) {
    errors.push(`Cycle detected in calls graph: ${cycle.join(" → ")}`);
  }

  // Rule 7: api.openapi files must exist under packages/openapi/
  for (const c of components) {
    if (c.api) {
      const specPath = path.join(openapiDir, c.api.openapi);
      if (!fs.existsSync(specPath)) {
        errors.push(
          `Component "${c.name}": api.openapi file not found: ${specPath}`,
        );
      }
    }
  }

  return errors;
}

// ---------------------------------------------------------------------------
// Main parser
// ---------------------------------------------------------------------------

/**
 * Parse and validate packages/openapi/config.yaml.
 *
 * @param configPath - Path to the config.yaml file (defaults to
 *   `<repoRoot>/packages/openapi/config.yaml` when only repoRoot is provided).
 * @param openapiDir - Directory that contains the OpenAPI spec files.
 *   Defaults to the directory containing configPath.
 * @returns Validated Config object.
 * @throws Descriptive error if the file is missing, unparseable, or invalid.
 *
 * @example
 * // Canonical usage from the build pipeline and codegen runner (Phase 2–3):
 * import path from "node:path";
 * import { parseConfig, resolveConfigPath } from "./config-parser.js";
 *
 * const root = process.cwd(); // repo root
 * const config = parseConfig(
 *   resolveConfigPath(root),
 *   path.join(root, "packages", "openapi"),
 * );
 */
export function parseConfig(configPath: string, openapiDir?: string): Config {
  if (!fs.existsSync(configPath)) {
    throw new Error(`Config file not found: ${configPath}`);
  }

  const raw = fs.readFileSync(configPath, "utf8");
  let parsed: RawConfig;
  try {
    parsed = jsYaml.load(raw) as RawConfig;
  } catch (err) {
    throw new Error(`Failed to parse config.yaml: ${String(err)}`);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid config.yaml: root must be an object`);
  }

  // Rule 1: components must be an array. It MAY be empty — a zero-spec /
  // clean-slate config (no components, or none with an api block) is valid;
  // the build and codegen pipelines no-op cleanly on an empty component set.
  if (!Array.isArray(parsed.components)) {
    throw new Error(`Invalid config.yaml: "components" must be an array`);
  }

  const components: ComponentConfig[] = parsed.components.map(
    (raw: unknown, i: number) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error(`Component #${i}: must be an object`);
      }
      return validateComponent(raw, i);
    },
  );

  const resolvedOpenapiDir = openapiDir ?? path.dirname(configPath);
  const errors = validateComponents(components, resolvedOpenapiDir);

  if (errors.length > 0) {
    throw new Error(
      `config.yaml validation failed:\n${errors.map((e) => `  - ${e}`).join("\n")}`,
    );
  }

  return { components };
}
