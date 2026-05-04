/**
 * CI manifest divergence check.
 *
 * Walks `cloudflare/workers/*` for any package.json with an `openapi:codegen` script
 * and `backend/*` for any Makefile with an `openapi-codegen` target, then asserts
 * each service path is listed in `packages/openapi/config.yaml` components.
 *
 * Exits non-zero if any service is missing from the config.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  discoverWorkersServices,
  discoverGoServices,
  loadComponentPaths,
  checkCoverage,
} from "./check-manifest-coverage-lib.js";
import { resolveConfigPath } from "./config-parser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const configPath = resolveConfigPath(REPO_ROOT);
const openapiDir = path.join(REPO_ROOT, "packages/openapi");
const workersRoot = path.join(REPO_ROOT, "cloudflare/workers");
const backendRoot = path.join(REPO_ROOT, "backend");

// Discover services
const workersServices = discoverWorkersServices(workersRoot, REPO_ROOT);
const goServices = discoverGoServices(backendRoot, REPO_ROOT);

// Load config component paths (api-bearing components only)
const componentPaths = loadComponentPaths(configPath, openapiDir);

// Check coverage
const { missing, discovered } = checkCoverage(
  [...workersServices, ...goServices],
  componentPaths,
);

// Report
console.log("Manifest coverage check");
console.log("─".repeat(60));
console.log(
  `Discovered services with openapi codegen targets: ${discovered.length}`,
);
for (const s of discovered) {
  const covered = componentPaths.has(s) ? "COVERED" : "MISSING";
  console.log(`  ${covered}  ${s}`);
}
console.log("─".repeat(60));

if (missing.length > 0) {
  console.error(
    `\nERROR: ${missing.length} service(s) have openapi codegen targets but are not listed in packages/openapi/config.yaml:`,
  );
  for (const s of missing) {
    console.error(`  - ${s}`);
  }
  console.error("\nAdd each missing service to packages/openapi/config.yaml.");
  process.exit(1);
}

console.log(
  "All services with openapi codegen targets are covered by the config.",
);
