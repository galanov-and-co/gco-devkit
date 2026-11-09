/**
 * Shared library for check-manifest-coverage.ts — exported for unit testing.
 */

import fs from 'node:fs';
import path from 'node:path';

import { parseConfig } from './config-parser.js';

/** A repo-relative path as `/`-separated segments, without `./` or a trailing slash. */
function pathSegments(relPath: string): string[] {
  return relPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').split('/');
}

/**
 * The one definition of a Go service's path: `server/<name>`, or one group deeper, `server/<group>/<name>`.
 * `discoverGoServices` and the root codegen selector both use it.
 */
export function isGoServicePath(relPath: string): boolean {
  const parts = pathSegments(relPath);
  return (
    parts[0] === 'server' &&
    (parts.length === 2 || parts.length === 3) &&
    parts.every((p) => p !== '')
  );
}

/** A Worker's path, as the scaffold writes it: `edge/workers/<name>`. */
export function isWorkerServicePath(relPath: string): boolean {
  const parts = pathSegments(relPath);
  return parts.length === 3 && parts[0] === 'edge' && parts[1] === 'workers' && parts[2] !== '';
}

/**
 * Walk `edge/workers/*` directories.
 * Returns relative paths (from REPO_ROOT) for any service whose package.json
 * contains an `openapi:codegen` script.
 */
export function discoverWorkersServices(workersRoot: string, repoRoot: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(workersRoot)) {
    return results;
  }
  for (const entry of fs.readdirSync(workersRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgPath = path.join(workersRoot, entry.name, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        scripts?: Record<string, string>;
      };
      if (pkg.scripts?.['openapi:codegen']) {
        results.push(path.relative(repoRoot, path.join(workersRoot, entry.name)));
      }
    } catch {
      // Ignore unparseable package.json
    }
  }
  return results;
}

/**
 * Walk `server/*` directories (one level deep).
 * Returns relative paths (from REPO_ROOT) for any service whose Makefile
 * contains an `openapi-codegen` target.
 */
export function discoverGoServices(serverRoot: string, repoRoot: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(serverRoot)) {
    return results;
  }
  for (const entry of fs.readdirSync(serverRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    // Walk one level deeper (e.g., server/api/)
    const serviceDir = path.join(serverRoot, entry.name);
    const makefilePath = path.join(serviceDir, 'Makefile');
    if (fs.existsSync(makefilePath)) {
      const content = fs.readFileSync(makefilePath, 'utf8');
      const relPath = path.relative(repoRoot, serviceDir);
      if (hasOpenApiCodegenTarget(content) && isGoServicePath(relPath)) {
        results.push(relPath);
      }
    } else {
      // Try one more level for nested services (e.g., server/group/api/)
      try {
        for (const sub of fs.readdirSync(serviceDir, { withFileTypes: true })) {
          if (!sub.isDirectory()) continue;
          const subMakefile = path.join(serviceDir, sub.name, 'Makefile');
          if (fs.existsSync(subMakefile)) {
            const content = fs.readFileSync(subMakefile, 'utf8');
            const relPath = path.relative(repoRoot, path.join(serviceDir, sub.name));
            if (hasOpenApiCodegenTarget(content) && isGoServicePath(relPath)) {
              results.push(relPath);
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
export function hasMakefileTarget(makefileContent: string, targetName: string): boolean {
  return makefileContent.split('\n').some((line) => {
    // A recipe line (tab-indented) declares nothing; `X := y` and `X ?= y` are assignments.
    if (line.startsWith('\t')) return false;
    const match = /^([^:=#]+):(?!=)/.exec(line);
    if (match === null) return false;
    // A rule line may name several targets: `openapi-codegen openapi-codegen-check:`.
    return (match[1] ?? '').trim().split(/\s+/).includes(targetName);
  });
}

/**
 * Returns true if a Makefile contains an `openapi-codegen` target declaration.
 */
export function hasOpenApiCodegenTarget(makefileContent: string): boolean {
  return hasMakefileTarget(makefileContent, 'openapi-codegen');
}

/**
 * Load packages/openapi/config.yaml and return a Set of component paths
 * registered in the manifest. The check pairs this with discovered codegen
 * services (workers w/ `openapi:codegen` script + go services w/
 * `openapi-codegen` Makefile target) to assert every service is registered.
 *
 * INCLUDES bare entries (components without an `api:` block): per the scaffolder
 * contract, the `api:` block is carried by the FIRST component of each type
 * (the surface owner); additional same-type components are listed as bare
 * entries and run their OWN per-component `openapi:codegen` against the shared
 * surface. They are codegen targets too — a previous version of this helper
 * filtered them out, causing every second-and-beyond worker/go in a multi-
 * instance project to be falsely flagged "MISSING".
 *
 * Frontend components (no codegen target) are included here but never matched
 * by `discoverWorkersServices`/`discoverGoServices`, so they are inert.
 */
export function loadComponentPaths(configPath: string, openapiDir?: string): Set<string> {
  const config = parseConfig(configPath, openapiDir);
  return new Set(config.components.map((c) => c.path));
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
