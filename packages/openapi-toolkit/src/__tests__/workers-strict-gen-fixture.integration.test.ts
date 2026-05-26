/**
 * Negative fixture test for workers-strict-gen.
 *
 * Verifies that when a handler object implementing EdgeStrictHandlers is missing
 * a required operation (getBeta), TypeScript emits a compile error that identifies
 * the missing property by name.
 *
 * The fixture at fixtures/missing-handler/src/index.ts satisfies EdgeStrictHandlers
 * with only getAlpha — getBeta is intentionally omitted to trigger tsc failure.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(__dirname, "fixtures", "missing-handler");
// Resolve the package-root tsc binary to avoid picking up a global TypeScript install.
const TSC_BIN = path.resolve(__dirname, "../../node_modules/.bin/tsc");

describe("workers-strict-gen — missing handler fixture", () => {
  it("tsc reports an error for the missing getBeta handler", () => {
    const result = spawnSync(TSC_BIN, ["--noEmit", "-p", FIXTURE_DIR], {
      encoding: "utf8",
    });

    expect(result.status).not.toBe(0);

    const output = (result.stdout ?? "") + (result.stderr ?? "");
    expect(output).toContain("getBeta");
  });
});

describe("workers-strict-gen — manual handler fixture", () => {
  it("tsc passes when manual op is absent from EdgeStrictHandlers", () => {
    const MANUAL_FIXTURE_DIR = path.join(
      __dirname,
      "fixtures",
      "manual-handler",
    );
    const result = spawnSync(TSC_BIN, ["--noEmit", "-p", MANUAL_FIXTURE_DIR], {
      encoding: "utf8",
    });

    const output = (result.stdout ?? "") + (result.stderr ?? "");
    expect(result.status, output).toBe(0);
  });
});

describe("workers-strict-gen — manual-only fixture", () => {
  // Guards the corner where operations=0 but manual>=1. The streamlined
  // emission must satisfy `noUnusedLocals` / `noUnusedParameters` /
  // `verbatimModuleSyntax` — none of which the unit-level shape assertions
  // can prove on their own.
  it("tsc passes on the streamlined manual-only emission", () => {
    const MANUAL_ONLY_FIXTURE_DIR = path.join(
      __dirname,
      "fixtures",
      "manual-only",
    );
    const result = spawnSync(
      TSC_BIN,
      ["--noEmit", "-p", MANUAL_ONLY_FIXTURE_DIR],
      { encoding: "utf8" },
    );

    const output = (result.stdout ?? "") + (result.stderr ?? "");
    expect(result.status, output).toBe(0);
  });
});
