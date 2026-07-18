/**
 * Integration test for `openapi-build` on a ZERO-SPEC config — a valid config
 * that declares no `api` specs (a "clean slate"): either a lone pure-consumer
 * component (no api block) or a truly-empty `components: []`.
 *
 * Spawns the real `openapi-build` binary (which runs redocly lint → clean →
 * bundle, and in --check mode snapshot → rebuild → diff) against a temp fixture
 * that mirrors the scaffolder's stub `common.yaml` + lenient `redocly.yaml`.
 * Before the fix, `build` left no dist/ at all and `--check` exited 1 with
 * `ENOENT ... scandir '.../dist'`. The contract now: `build` writes an empty
 * dist/, and `--check` accepts empty == empty (exit 0), regardless of whether
 * dist/ exists at checkout.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILD_BIN = path.resolve(__dirname, "../../bin/openapi-build.mjs");

// Stub common.yaml (schema-only) — mirrors the scaffolder's common.yaml.eta.
const COMMON_YAML = [
  "openapi: 3.0.3",
  "info:",
  '  title: "zero-spec common schemas"',
  "  version: 0.0.1",
  "components:",
  "  schemas: {}",
  "",
].join("\n");

// Lenient lint config — mirrors the scaffolder's redocly.yaml so schema-only
// common.yaml passes lint (struct/no-empty-servers/no-unused-components off).
const REDOCLY_YAML = [
  "extends:",
  "  - minimal",
  "rules:",
  "  struct: off",
  "  no-empty-servers: off",
  "  no-unused-components: off",
  "",
].join("\n");

// A config with one pure-consumer component (no api block) and no api specs.
const NO_API_CONFIG = [
  "components:",
  "  - name: frontend-main",
  "    path: frontend",
  "",
].join("\n");

// A truly-empty config — no components at all.
const EMPTY_CONFIG = "components: []\n";

let fixtureDir: string;

beforeEach(() => {
  fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "openapi-zero-spec-"));
  fs.writeFileSync(path.join(fixtureDir, "common.yaml"), COMMON_YAML, "utf8");
  fs.writeFileSync(path.join(fixtureDir, "redocly.yaml"), REDOCLY_YAML, "utf8");
});

afterEach(() => {
  fs.rmSync(fixtureDir, { recursive: true, force: true });
});

function writeConfig(contents: string): void {
  fs.writeFileSync(path.join(fixtureDir, "config.yaml"), contents, "utf8");
}

function runBuild(check: boolean): { status: number | null; output: string } {
  const args = [BUILD_BIN, "--package-dir", fixtureDir];
  if (check) args.push("--check");
  const result = spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: 60000,
  });
  return {
    status: result.status,
    output: (result.stdout ?? "") + (result.stderr ?? ""),
  };
}

function distEntries(): string[] {
  return fs.readdirSync(path.join(fixtureDir, "dist"));
}

describe.each([
  { label: "component with no api block", config: NO_API_CONFIG },
  { label: "empty components list", config: EMPTY_CONFIG },
])("openapi-build on a zero-spec config ($label)", ({ config }) => {
  it("build exits 0 and produces an empty dist/", () => {
    writeConfig(config);

    const result = runBuild(false);

    expect(result.status, result.output).toBe(0);
    expect(fs.existsSync(path.join(fixtureDir, "dist"))).toBe(true);
    expect(distEntries()).toEqual([]);
  });

  it("--check exits 0 when dist/ already exists (empty == empty)", () => {
    writeConfig(config);
    // Prime dist/ via a build first.
    expect(runBuild(false).status).toBe(0);

    const result = runBuild(true);

    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain(
      "generated OpenAPI artifacts are up to date",
    );
    expect(fs.existsSync(path.join(fixtureDir, "dist"))).toBe(true);
  });

  it("--check exits 0 when dist/ is absent at checkout", () => {
    writeConfig(config);
    // No prior build: dist/ does not exist — the original ENOENT trigger.
    expect(fs.existsSync(path.join(fixtureDir, "dist"))).toBe(false);

    const result = runBuild(true);

    expect(result.status, result.output).toBe(0);
    expect(distEntries()).toEqual([]);
  });
});
