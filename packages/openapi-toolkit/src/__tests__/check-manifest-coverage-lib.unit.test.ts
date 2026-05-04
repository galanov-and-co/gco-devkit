import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  discoverWorkersServices,
  discoverGoServices,
  hasMakefileTarget,
  hasOpenApiCodegenTarget,
  loadComponentPaths,
  checkCoverage,
} from "../check-manifest-coverage-lib.js";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "coverage-check-test-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeTmp(relPath: string, content: string): string {
  const fullPath = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
  return fullPath;
}

/**
 * Write a valid config.yaml with two api-bearing components and one calls-only
 * component. Stub spec files are written under openapiDir.
 */
function writeConfig(openapiDir: string, configContent?: string): string {
  fs.mkdirSync(openapiDir, { recursive: true });
  fs.writeFileSync(path.join(openapiDir, "server.yaml"), "openapi: '3.0.0'\n");
  fs.writeFileSync(path.join(openapiDir, "edge.yaml"), "openapi: '3.0.0'\n");

  const content =
    configContent ??
    `
components:
  - name: backend-api
    path: backend/api
    api:
      openapi: server.yaml
      prefix: /api

  - name: workers-api
    path: cloudflare/workers/api
    api:
      openapi: edge.yaml
      prefix: /edge

  - name: frontend
    path: frontend
    calls: [backend-api, workers-api]
`.trim();

  const configPath = path.join(openapiDir, "config.yaml");
  fs.writeFileSync(configPath, content, "utf8");
  return configPath;
}

// ---------------------------------------------------------------------------
// hasMakefileTarget
// ---------------------------------------------------------------------------

describe("hasMakefileTarget", () => {
  test("returns true for exact target match", () => {
    const content = `openapi-codegen:\n\trun stuff\n`;
    expect(hasMakefileTarget(content, "openapi-codegen")).toBe(true);
  });

  test("returns true when target has dependencies", () => {
    const content = `my-target: dep1 dep2\n\tdo something\n`;
    expect(hasMakefileTarget(content, "my-target")).toBe(true);
  });

  test("returns false when target does not exist", () => {
    const content = `build:\n\tgo build\n`;
    expect(hasMakefileTarget(content, "openapi-codegen")).toBe(false);
  });

  test("returns false for partial name match", () => {
    const content = `openapi-codegen-check:\n\t...\n`;
    expect(hasMakefileTarget(content, "openapi-codegen")).toBe(false);
  });

  test("handles target names with special regex characters", () => {
    const content = `openapi.codegen:\n\t...\n`;
    expect(hasMakefileTarget(content, "openapi.codegen")).toBe(true);
    expect(hasMakefileTarget(content, "openapiXcodegen")).toBe(false);
  });

  test("returns false for empty content", () => {
    expect(hasMakefileTarget("", "openapi-codegen")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// hasOpenApiCodegenTarget
// ---------------------------------------------------------------------------

describe("hasOpenApiCodegenTarget", () => {
  test("returns true when Makefile has openapi-codegen target", () => {
    const content = `.PHONY: openapi-codegen\nopenapi-codegen:\n\toapi-codegen ...\n`;
    expect(hasOpenApiCodegenTarget(content)).toBe(true);
  });

  test("returns true when target has dependencies", () => {
    const content = `openapi-codegen: fmt\n\toapi-codegen ...\n`;
    expect(hasOpenApiCodegenTarget(content)).toBe(true);
  });

  test("returns false when Makefile has no openapi-codegen target", () => {
    const content = `.PHONY: build\nbuild:\n\tgo build ./...\n`;
    expect(hasOpenApiCodegenTarget(content)).toBe(false);
  });

  test("returns false when openapi-codegen only appears in a comment", () => {
    const content = `# openapi-codegen: run this to generate\nbuild:\n\tgo build\n`;
    // It's in a comment, not a target line — the regex matches start of line
    // A comment line starts with # so ^openapi-codegen wouldn't match
    expect(hasOpenApiCodegenTarget(content)).toBe(false);
  });

  test("returns false for empty makefile", () => {
    expect(hasOpenApiCodegenTarget("")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// discoverWorkersServices
// ---------------------------------------------------------------------------

describe("discoverWorkersServices", () => {
  test("finds workers service with openapi:codegen script", () => {
    const pkg = JSON.stringify({
      name: "workers-api-template",
      scripts: {
        "openapi:codegen": "node scripts/orval-codegen.mjs",
        build: "tsc",
      },
    });
    writeTmp("cloudflare/workers/api/package.json", pkg);
    const workersRoot = path.join(tmpDir, "cloudflare/workers");
    const results = discoverWorkersServices(workersRoot, tmpDir);
    expect(results).toEqual(["cloudflare/workers/api"]);
  });

  test("ignores workers service without openapi:codegen script", () => {
    const pkg = JSON.stringify({
      name: "workers-other",
      scripts: { build: "tsc" },
    });
    writeTmp("cloudflare/workers/other/package.json", pkg);
    const workersRoot = path.join(tmpDir, "cloudflare/workers");
    const results = discoverWorkersServices(workersRoot, tmpDir);
    expect(results).toEqual([]);
  });

  test("returns empty array when workers root does not exist", () => {
    const results = discoverWorkersServices("/non/existent/path", tmpDir);
    expect(results).toEqual([]);
  });

  test("discovers multiple services", () => {
    const openApiPkg = JSON.stringify({
      scripts: { "openapi:codegen": "cmd" },
    });
    const nonOpenApiPkg = JSON.stringify({
      scripts: { build: "tsc" },
    });
    writeTmp("workers/api/package.json", openApiPkg);
    writeTmp("workers/auth/package.json", openApiPkg);
    writeTmp("workers/static/package.json", nonOpenApiPkg);
    const workersRoot = path.join(tmpDir, "workers");
    const results = discoverWorkersServices(workersRoot, tmpDir);
    expect(results).toHaveLength(2);
    expect(results).toContain("workers/api");
    expect(results).toContain("workers/auth");
  });

  test("ignores files that are not directories", () => {
    writeTmp("workers/README.md", "# README");
    const workersRoot = path.join(tmpDir, "workers");
    const results = discoverWorkersServices(workersRoot, tmpDir);
    expect(results).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// discoverGoServices
// ---------------------------------------------------------------------------

describe("discoverGoServices", () => {
  test("finds Go service with openapi-codegen target", () => {
    const makefile = `.PHONY: openapi-codegen\nopenapi-codegen:\n\toapi-codegen ...\n`;
    writeTmp("backend/api/Makefile", makefile);
    const backendRoot = path.join(tmpDir, "backend");
    const results = discoverGoServices(backendRoot, tmpDir);
    expect(results).toEqual(["backend/api"]);
  });

  test("ignores Go service without openapi-codegen target", () => {
    const makefile = `.PHONY: build\nbuild:\n\tgo build ./...\n`;
    writeTmp("backend/worker/Makefile", makefile);
    const backendRoot = path.join(tmpDir, "backend");
    const results = discoverGoServices(backendRoot, tmpDir);
    expect(results).toEqual([]);
  });

  test("returns empty array when backend root does not exist", () => {
    const results = discoverGoServices("/non/existent/path", tmpDir);
    expect(results).toEqual([]);
  });

  test("discovers multiple Go services", () => {
    const withTarget = `.PHONY: openapi-codegen\nopenapi-codegen:\n\toapi-codegen ...\n`;
    const withoutTarget = `.PHONY: build\nbuild:\n\tgo build\n`;
    writeTmp("backend/api/Makefile", withTarget);
    writeTmp("backend/worker/Makefile", withTarget);
    writeTmp("backend/utils/Makefile", withoutTarget);
    const backendRoot = path.join(tmpDir, "backend");
    const results = discoverGoServices(backendRoot, tmpDir);
    expect(results).toHaveLength(2);
    expect(results).toContain("backend/api");
    expect(results).toContain("backend/worker");
  });

  test("discovers nested Go service (backend/group/service/Makefile)", () => {
    // Simulates a group-level directory with no Makefile that contains a sub-service
    const withTarget = `.PHONY: openapi-codegen\nopenapi-codegen:\n\toapi-codegen ...\n`;
    writeTmp("backend/group/service/Makefile", withTarget);
    // group/ itself has no Makefile — should look one level deeper
    const backendRoot = path.join(tmpDir, "backend");
    const results = discoverGoServices(backendRoot, tmpDir);
    expect(results).toContain("backend/group/service");
  });

  test("ignores backend directory entries that are not directories", () => {
    writeTmp("backend/README.md", "# Backend");
    const backendRoot = path.join(tmpDir, "backend");
    const results = discoverGoServices(backendRoot, tmpDir);
    expect(results).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// loadComponentPaths
// ---------------------------------------------------------------------------

describe("loadComponentPaths", () => {
  test("returns set of paths for api-bearing components only", () => {
    const openapiDir = path.join(tmpDir, "packages", "openapi");
    const configPath = writeConfig(openapiDir);
    const paths = loadComponentPaths(configPath, openapiDir);
    // backend-api and workers-api have api blocks; frontend does not
    expect(paths.size).toBe(2);
    expect(paths.has("backend/api")).toBe(true);
    expect(paths.has("cloudflare/workers/api")).toBe(true);
    // frontend has no api block — excluded
    expect(paths.has("frontend")).toBe(false);
  });

  test("throws when config file does not exist", () => {
    expect(() => loadComponentPaths("/non/existent/config.yaml")).toThrow(
      /not found/,
    );
  });

  test("throws when config has no components array", () => {
    const configPath = writeTmp("packages/openapi/config.yaml", "foo: bar\n");
    expect(() => loadComponentPaths(configPath)).toThrow(/components/);
  });

  test("returns empty set when all components have no api block", () => {
    const openapiDir = path.join(tmpDir, "packages", "openapi");
    fs.mkdirSync(openapiDir, { recursive: true });
    const configPath = path.join(openapiDir, "config.yaml");
    fs.writeFileSync(
      configPath,
      `components:\n  - name: standalone\n    path: some/path\n`,
      "utf8",
    );
    const paths = loadComponentPaths(configPath, openapiDir);
    expect(paths.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// checkCoverage
// ---------------------------------------------------------------------------

describe("checkCoverage", () => {
  test("returns no missing when all discovered paths are in config", () => {
    const discovered = ["backend/api", "cloudflare/workers/api"];
    const componentPaths = new Set(["backend/api", "cloudflare/workers/api"]);
    const result = checkCoverage(discovered, componentPaths);
    expect(result.missing).toEqual([]);
    expect(result.covered).toEqual(["backend/api", "cloudflare/workers/api"]);
    expect(result.discovered).toEqual(discovered);
  });

  test("returns missing paths not in config", () => {
    const discovered = ["backend/api", "backend/worker"];
    const componentPaths = new Set(["backend/api"]);
    const result = checkCoverage(discovered, componentPaths);
    expect(result.missing).toEqual(["backend/worker"]);
    expect(result.covered).toEqual(["backend/api"]);
  });

  test("returns all as missing when config has no api-bearing components", () => {
    const discovered = ["backend/api"];
    const result = checkCoverage(discovered, new Set());
    expect(result.missing).toEqual(["backend/api"]);
    expect(result.covered).toEqual([]);
  });

  test("returns empty results when no services discovered", () => {
    const result = checkCoverage([], new Set(["backend/api"]));
    expect(result.missing).toEqual([]);
    expect(result.covered).toEqual([]);
    expect(result.discovered).toEqual([]);
  });
});
