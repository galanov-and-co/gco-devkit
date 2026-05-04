/**
 * Integration test for client codegen orchestration.
 *
 * Uses the real dist/server.yaml spec and generates a fetch client into a temp
 * directory (via a small orchestration script), then asserts the generated
 * files have the expected content.
 *
 * Orval is invoked through the orchestration module (via tsx) rather than
 * imported directly, because Orval's package.json uses non-standard export
 * conditions that are incompatible with vitest's bundler-mode resolution.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ComponentConfig } from "../config-types.js";
import {
  buildClientTs,
  clientOutputDir,
  clientTsPath,
} from "../generate-client-codegen-lib.js";

// ---------------------------------------------------------------------------
// Resolve paths
// ---------------------------------------------------------------------------

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOLKIT_DIR = path.resolve(__dirname, "../..");
// OPENAPI_TEST_REPO_ROOT can be set to the consuming project root that has packages/openapi/dist/
// When running in gco-devkit without a consuming project, tests that need real specs are skipped.
const TEST_REPO_ROOT =
  process.env["OPENAPI_TEST_REPO_ROOT"] ?? path.resolve(TOOLKIT_DIR, "../..");
const OPENAPI_DIST_DIR = path.join(
  TEST_REPO_ROOT,
  "packages",
  "openapi",
  "dist",
);
const TSX_BIN = path.join(TOOLKIT_DIR, "node_modules", ".bin", "tsx");

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const BACKEND_API: ComponentConfig = {
  name: "backend-api",
  path: "backend/api",
  api: { openapi: "server.yaml", prefix: "/api" },
};

// ---------------------------------------------------------------------------
// Setup: generate into temp directory once for all assertions
// ---------------------------------------------------------------------------

let tmpCallerDir: string;
let tmpRoot: string;

// Skip integration tests if the consuming project's openapi dist is not available.
// This allows the package to be tested in gco-devkit without a consuming project.
const OPENAPI_DIST_AVAILABLE = fs.existsSync(
  path.join(OPENAPI_DIST_DIR, "server.yaml"),
);

beforeAll(() => {
  if (!OPENAPI_DIST_AVAILABLE) return;
  tmpRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), "openapi-client-codegen-test-"),
  );
  tmpCallerDir = path.join(tmpRoot, "caller");

  const outDir = clientOutputDir(tmpCallerDir, "backend-api");
  const clientTsFile = clientTsPath(tmpCallerDir, "backend-api");

  // Step 1: Write client.ts BEFORE invoking Orval (Orval reads the mutator path).
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    clientTsFile,
    buildClientTs({ apiPrefix: BACKEND_API.api!.prefix }),
    "utf8",
  );

  // Step 2: Write a small orchestration script inside a tmp subdirectory of
  // the toolkit directory and run it via tsx. This avoids importing `orval`
  // directly in the test file — orval uses a non-standard "development" export
  // condition that vitest's bundler cannot resolve. Running it through tsx
  // (Node.js) works fine.
  //
  // The script lives inside TOOLKIT_DIR/tmp so Node.js ESM module resolution
  // finds `orval` in the toolkit's node_modules (ESM resolves packages
  // relative to the importing file, not CWD or NODE_PATH).
  //
  // Use .mts extension so tsx treats it as ESM (supports top-level await).
  const scriptDir = path.join(TOOLKIT_DIR, "tmp");
  fs.mkdirSync(scriptDir, { recursive: true });
  const scriptPath = path.join(scriptDir, "run-orval-integration-test.mts");
  const scriptContent = [
    `import { generate } from "orval";`,
    `import { buildClientOrvalConfig } from ${JSON.stringify(path.join(TOOLKIT_DIR, "src", "generate-client-codegen-lib.ts"))};`,
    ``,
    `const called = ${JSON.stringify(BACKEND_API)};`,
    `const configRecord = buildClientOrvalConfig({`,
    `  callerAbsPath: ${JSON.stringify(tmpCallerDir)},`,
    `  openapiDistDir: ${JSON.stringify(OPENAPI_DIST_DIR)},`,
    `  called,`,
    `});`,
    `// Orval's generate() expects a single Options object, not Record<string, Options>.`,
    `const options = configRecord[called.name];`,
    `await generate(options, ${JSON.stringify(tmpCallerDir)});`,
  ].join("\n");

  fs.writeFileSync(scriptPath, scriptContent, "utf8");

  const result = spawnSync(TSX_BIN, [scriptPath], {
    cwd: TOOLKIT_DIR,
    encoding: "utf8",
    timeout: 60000,
  });

  if (result.status !== 0) {
    const output = (result.stdout ?? "") + (result.stderr ?? "");
    throw new Error(`Orval generation failed:\n${output}`);
  }
});

afterAll(() => {
  if (tmpRoot) {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  // Clean up the tmp directory written into the toolkit dir.
  const scriptDir = path.join(TOOLKIT_DIR, "tmp");
  if (fs.existsSync(scriptDir)) {
    fs.rmSync(scriptDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------

describe.skipIf(!OPENAPI_DIST_AVAILABLE)(
  "client codegen integration — generated files",
  () => {
    it("generates api.schemas.ts (shared types) in the output directory", () => {
      const schemasFile = path.join(
        clientOutputDir(tmpCallerDir, "backend-api"),
        "api.schemas.ts",
      );
      expect(
        fs.existsSync(schemasFile),
        `api.schemas.ts should exist at ${schemasFile}`,
      ).toBe(true);
    });

    it("generates health/health.ts tag file in the output directory", () => {
      const tagFile = path.join(
        clientOutputDir(tmpCallerDir, "backend-api"),
        "health",
        "health.ts",
      );
      expect(
        fs.existsSync(tagFile),
        `health/health.ts should exist at ${tagFile}`,
      ).toBe(true);
    });

    it("generates client.ts in the expected output directory", () => {
      const clientFile = clientTsPath(tmpCallerDir, "backend-api");
      expect(
        fs.existsSync(clientFile),
        `client.ts should exist at ${clientFile}`,
      ).toBe(true);
    });

    it("client.ts imports createClient from the toolkit subpath", () => {
      const content = fs.readFileSync(
        clientTsPath(tmpCallerDir, "backend-api"),
        "utf8",
      );
      expect(content).toContain(
        `import { createClient } from "@galanov-and-co/openapi-toolkit/client"`,
      );
    });

    it("client.ts uses /api as the base URL (from backend-api api.prefix)", () => {
      const content = fs.readFileSync(
        clientTsPath(tmpCallerDir, "backend-api"),
        "utf8",
      );
      expect(content).toContain(`createClient("/api")`);
    });

    it("client.ts exports customInstance as a named function", () => {
      const content = fs.readFileSync(
        clientTsPath(tmpCallerDir, "backend-api"),
        "utf8",
      );
      expect(content).toContain("export async function customInstance");
    });

    it("client.ts exports configure", () => {
      const content = fs.readFileSync(
        clientTsPath(tmpCallerDir, "backend-api"),
        "utf8",
      );
      expect(content).toContain("export const configure");
    });

    it("health/health.ts contains Orval-generated exports", () => {
      const tagFile = path.join(
        clientOutputDir(tmpCallerDir, "backend-api"),
        "health",
        "health.ts",
      );
      const content = fs.readFileSync(tagFile, "utf8");
      expect(content).toContain("export");
    });

    it("health/health.ts imports customInstance from client.ts (mutator wiring)", () => {
      const tagFile = path.join(
        clientOutputDir(tmpCallerDir, "backend-api"),
        "health",
        "health.ts",
      );
      const content = fs.readFileSync(tagFile, "utf8");
      expect(content).toContain("customInstance");
    });

    it("health/health.ts references getHealth (from server.yaml getHealth operation)", () => {
      const tagFile = path.join(
        clientOutputDir(tmpCallerDir, "backend-api"),
        "health",
        "health.ts",
      );
      const content = fs.readFileSync(tagFile, "utf8");
      // server.yaml defines operationId: getHealth
      expect(content).toContain("getHealth");
    });

    it("health/health.ts references getGetHealthUrl (from server.yaml getHealth operation)", () => {
      const tagFile = path.join(
        clientOutputDir(tmpCallerDir, "backend-api"),
        "health",
        "health.ts",
      );
      const content = fs.readFileSync(tagFile, "utf8");
      // server.yaml defines operationId: getHealth → Orval emits getGetHealthUrl
      expect(content).toContain("getGetHealthUrl");
    });
  },
);
