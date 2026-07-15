/**
 * Reads config.yaml and runs `redocly lint` for each spec file plus common.yaml.
 * Implements Decision D4: per-file lint invocation (bypasses apis: section in redocly.yaml).
 *
 * Also checks for cross-spec path collisions: two specs sharing the same layer prefix
 * must not define the same route path, as they would conflict at runtime
 */
import yaml from "js-yaml";
import fs from "node:fs/promises";
import path from "node:path";

import { parseConfig } from "./config-parser.js";
import { runRedocly } from "./redocly.js";

interface SpecEntry {
  /** Spec filename relative to packageDir (e.g. "server.yaml"). */
  filename: string;
  /** Layer prefix for path collision detection (e.g. "/api"). */
  prefix: string;
}

type PathItem = Record<string, unknown>;

interface OpenApiDoc {
  paths?: Record<string, PathItem>;
  [key: string]: unknown;
}

async function checkPathCollisions(
  specs: SpecEntry[],
  packageDir: string,
): Promise<void> {
  // Map of "prefix + prefixed path" -> filename that claimed it first.
  const seen = new Map<string, string>();
  const errors: string[] = [];

  for (const spec of specs) {
    const specPath = path.join(packageDir, spec.filename);
    const raw = await fs.readFile(specPath, "utf8");
    const doc = yaml.load(raw) as OpenApiDoc;

    for (const routePath of Object.keys(doc.paths ?? {})) {
      const normalized = routePath.startsWith("/")
        ? routePath
        : `/${routePath}`;
      const key = `${spec.prefix}${normalized}`;
      if (seen.has(key)) {
        errors.push(
          `path collision: ${key} defined in both '${seen.get(key)}' and '${spec.filename}'`,
        );
      } else {
        seen.set(key, spec.filename);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Cross-spec path collisions detected:\n${errors.map((e) => `  - ${e}`).join("\n")}`,
    );
  }
}

function collectOperationIds(
  specName: string,
  methodSpec: unknown,
  errors: string[],
  seen: Map<string, string>,
): void {
  if (!methodSpec || typeof methodSpec !== "object") {
    return;
  }

  const operationId = (methodSpec as Record<string, unknown>)["operationId"];
  if (typeof operationId !== "string" || operationId.length === 0) {
    return;
  }

  if (seen.has(operationId)) {
    errors.push(
      `operationId collision: '${operationId}' defined in both '${seen.get(operationId)}' and '${specName}'`,
    );
    return;
  }
  seen.set(operationId, specName);
}

async function checkOperationIdCollisions(
  specs: SpecEntry[],
  packageDir: string,
): Promise<void> {
  const seen = new Map<string, string>();
  const errors: string[] = [];

  const httpMethods = new Set([
    "get",
    "put",
    "post",
    "delete",
    "options",
    "head",
    "patch",
    "trace",
  ]);

  for (const spec of specs) {
    const specPath = path.join(packageDir, spec.filename);
    const raw = await fs.readFile(specPath, "utf8");
    const doc = yaml.load(raw) as OpenApiDoc;

    for (const pathItem of Object.values(doc.paths ?? {})) {
      if (!pathItem || typeof pathItem !== "object") {
        continue;
      }

      for (const [key, methodSpec] of Object.entries(pathItem)) {
        if (!httpMethods.has(key.toLowerCase())) {
          continue;
        }
        collectOperationIds(spec.filename, methodSpec, errors, seen);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `Cross-spec operationId collisions detected:\n${errors.map((e) => `  - ${e}`).join("\n")}`,
    );
  }
}

export async function lintSpecs(packageDir: string): Promise<void> {
  const configPath = path.join(packageDir, "config.yaml");
  const config = parseConfig(configPath, packageDir);

  // Only components with api blocks have source spec files to lint.
  const specs: SpecEntry[] = config.components
    .filter((c) => c.api !== undefined)
    .map((c) => ({
      filename: c.api!.openapi,
      prefix: c.api!.prefix,
    }));

  await checkPathCollisions(specs, packageDir);
  await checkOperationIdCollisions(specs, packageDir);

  const filesToLint = ["common.yaml", ...specs.map((s) => s.filename)];
  await runRedocly(["lint", ...filesToLint], packageDir);
}
