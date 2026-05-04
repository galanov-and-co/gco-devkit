/**
 * Shared library for check-manifest-coverage.ts — exported for unit testing.
 */

import fs from "node:fs";
import path from "node:path";

import { parseConfig } from "./config-parser.js";

/**
 * Walk `cloudflare/workers/*` directories.
 * Returns relative paths (from REPO_ROOT) for any service whose package.json
 * contains an `openapi:codegen` script.
 */
export function discoverWorkersServices(
  workersRoot: string,
  repoRoot: string,
): string[] {
  const results: string[] = [];
  if (!fs.existsSync(workersRoot)) {
    return results;
  }
  for (const entry of fs.readdirSync(workersRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgPath = path.join(workersRoot, entry.name, "package.json");
    if (!fs.existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
        scripts?: Record<string, string>;
      };
      if (pkg.scripts?.["openapi:codegen"]) {
        results.push(
          path.relative(repoRoot, path.join(workersRoot, entry.name)),
        );
      }
    } catch {
      // Ignore unparseable package.json
    }
  }
  return results;
}

/**
 * Walk `backend/*` directories (one level deep).
 * Returns relative paths (from REPO_ROOT) for any service whose Makefile
 * contains an `openapi-codegen` target.
 */
export function discoverGoServices(
  backendRoot: string,
  repoRoot: string,
): string[] {
  const results: string[] = [];
  if (!fs.existsSync(backendRoot)) {
    return results;
  }
  for (const entry of fs.readdirSync(backendRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    // Walk one level deeper (e.g., backend/api/)
    const serviceDir = path.join(backendRoot, entry.name);
    const makefilePath = path.join(serviceDir, "Makefile");
    if (fs.existsSync(makefilePath)) {
      const content = fs.readFileSync(makefilePath, "utf8");
      if (hasOpenApiCodegenTarget(content)) {
        results.push(path.relative(repoRoot, serviceDir));
      }
    } else {
      // Try one more level for nested services (e.g., backend/worker/api/)
      try {
        for (const sub of fs.readdirSync(serviceDir, { withFileTypes: true })) {
          if (!sub.isDirectory()) continue;
          const subMakefile = path.join(serviceDir, sub.name, "Makefile");
          if (fs.existsSync(subMakefile)) {
            const content = fs.readFileSync(subMakefile, "utf8");
            if (hasOpenApiCodegenTarget(content)) {
              results.push(
                path.relative(repoRoot, path.join(serviceDir, sub.name)),
              );
            }
          }
        }
      } catch {
        // Not a directory or unreadable
      }
    }
  }
  return results;
}

/**
 * Returns true if a Makefile contains a declaration for the given target name.
 * Matches lines like "target:" or "target: dep".
 */
export function hasMakefileTarget(
  makefileContent: string,
  targetName: string,
): boolean {
  return makefileContent.split("\n").some((line) => {
    const colonIndex = line.indexOf(":");
    if (colonIndex === -1) return false;
    const before = line.slice(0, colonIndex).trimEnd();
    return before === targetName;
  });
}

/**
 * Returns true if a Makefile contains an `openapi-codegen` target declaration.
 */
export function hasOpenApiCodegenTarget(makefileContent: string): boolean {
  return hasMakefileTarget(makefileContent, "openapi-codegen");
}

/**
 * Load packages/openapi/config.yaml and return a Set of component paths.
 *
 * Only components that have an `api` block are included, since those are the
 * ones with self-codegen targets. Components without an `api` block (e.g.
 * frontend) have no local codegen target.
 */
export function loadComponentPaths(
  configPath: string,
  openapiDir?: string,
): Set<string> {
  const config = parseConfig(configPath, openapiDir);
  return new Set(
    config.components.filter((c) => c.api !== undefined).map((c) => c.path),
  );
}

interface CoverageResult {
  discovered: string[];
  covered: string[];
  missing: string[];
}

/**
 * Assert each discovered service path is present in the component paths set.
 */
export function checkCoverage(
  discoveredPaths: string[],
  componentPaths: Set<string>,
): CoverageResult {
  const covered: string[] = [];
  const missing: string[] = [];
  for (const svcPath of discoveredPaths) {
    if (componentPaths.has(svcPath)) {
      covered.push(svcPath);
    } else {
      missing.push(svcPath);
    }
  }
  return { discovered: discoveredPaths, covered, missing };
}
