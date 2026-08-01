/**
 * Client codegen orchestration — iterates `calls` edges and produces:
 *   {caller}/src/generated/clients/{called}/client.ts          — toolkit createClient instance
 *   {caller}/src/generated/clients/{called}/api.schemas.ts     — Orval-generated shared types
 *   {caller}/src/generated/clients/{called}/{tag}/{tag}.ts     — Orval-generated tag files
 *
 * Entry points:
 *   runClientCodegen(config, repoRoot)        — generate mode
 *   runClientCodegenCheck(config, repoRoot)   — check mode (diff against current output)
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generate } from "orval";

import type { ComponentConfig, Config } from "./config-types.js";
import {
  buildClientOrvalConfig,
  buildClientTs,
  clientOutputDir,
  clientTsPath,
  clientsRootDir,
  expectedClientDirNames,
  findOrphanClientDirs,
  resolveCallsEdges,
} from "./generate-client-codegen-lib.js";
import { detectLanguage } from "./run-codegen-lib.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ClientCodegenOptions {
  /** When true, generate to temp dir and diff against current output. */
  check?: boolean;
}

export interface EdgeResult {
  caller: string;
  called: string;
  status: "pass" | "fail";
  error?: string;
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

/**
 * Generate HTTP clients for all TS components that declare `calls` edges.
 *
 * For each edge:
 *   1. Write client.ts (BEFORE invoking Orval — Orval reads the mutator path)
 *   2. Invoke Orval with the generated config
 *
 * @param config   - Validated Config from config.yaml.
 * @param repoRoot - Absolute path to the repository root.
 * @returns Array of per-edge results.
 */
export async function runClientCodegen(
  config: Config,
  repoRoot: string,
): Promise<EdgeResult[]> {
  return runEdges(config, repoRoot, false);
}

/**
 * Check mode: generate to a temp directory and diff against current output.
 * Returns results indicating pass (no drift) or fail (drift detected).
 *
 * @param config   - Validated Config from config.yaml.
 * @param repoRoot - Absolute path to the repository root.
 * @returns Array of per-edge results.
 */
export async function runClientCodegenCheck(
  config: Config,
  repoRoot: string,
): Promise<EdgeResult[]> {
  return runEdges(config, repoRoot, true);
}

// ---------------------------------------------------------------------------
// Internal
// ---------------------------------------------------------------------------

async function runEdges(
  config: Config,
  repoRoot: string,
  checkMode: boolean,
): Promise<EdgeResult[]> {
  const openapiDistDir = path.join(repoRoot, "packages", "openapi", "dist");
  const edges = resolveCallsEdges(config);
  const results: EdgeResult[] = [];

  for (const { caller, called } of edges) {
    const callerAbsPath = path.resolve(repoRoot, caller.path);

    // Only process TS callers — Go client generation is out of scope.
    let language: string;
    try {
      language = detectLanguage(callerAbsPath);
    } catch {
      // Skip components whose language cannot be detected (e.g. non-existent dir).
      results.push({
        caller: caller.name,
        called: called.name,
        status: "fail",
        error: `Cannot detect language for caller "${caller.name}" at ${callerAbsPath}`,
      });
      continue;
    }

    if (language !== "ts") {
      // Go client generation is deferred; skip silently.
      continue;
    }

    try {
      if (checkMode) {
        await runEdgeCheck(
          caller.name,
          called,
          callerAbsPath,
          openapiDistDir,
          caller.clientMode,
        );
      } else {
        await runEdgeGenerate(
          called,
          callerAbsPath,
          openapiDistDir,
          caller.clientMode,
        );
      }
      results.push({
        caller: caller.name,
        called: called.name,
        status: "pass",
      });
    } catch (err) {
      results.push({
        caller: caller.name,
        called: called.name,
        status: "fail",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Orphan cleanup / detection
  //
  // After processing all edges, check every TS component in the config for
  // orphaned client directories — subdirs under src/generated/clients/ that no
  // longer correspond to a calls edge. These accumulate when an edge is removed
  // from config.yaml without deleting the previously-generated output.
  // ---------------------------------------------------------------------------

  for (const component of config.components) {
    const callerAbsPath = path.resolve(repoRoot, component.path);

    // Only scan directories that exist and are TypeScript components.
    let language: string;
    try {
      language = detectLanguage(callerAbsPath);
    } catch {
      continue;
    }

    if (language !== "ts") {
      continue;
    }

    // Skip when src/generated/clients/ doesn't exist — nothing to prune.
    const clientsRoot = clientsRootDir(callerAbsPath);
    if (!fs.existsSync(clientsRoot)) {
      continue;
    }

    const expected = expectedClientDirNames(config, component.name);
    const orphans = findOrphanClientDirs(callerAbsPath, expected);

    for (const orphanDir of orphans) {
      const orphanName = path.basename(orphanDir);
      if (checkMode) {
        // In check mode, report orphans as failures without deleting them.
        results.push({
          caller: component.name,
          called: orphanName,
          status: "fail",
          error:
            `Orphaned client directory detected: "${orphanName}" exists under ` +
            `${path.relative(repoRoot, clientsRoot)} but is not in the current calls ` +
            `list for "${component.name}". Run "pnpm openapi:codegen" to remove it.`,
        });
      } else {
        // In generate mode, delete the orphan.
        fs.rmSync(orphanDir, { recursive: true, force: true });
        console.log(
          `  Removed orphaned client directory: ${path.relative(repoRoot, orphanDir)}`,
        );
      }
    }
  }

  return results;
}

async function runEdgeGenerate(
  called: ComponentConfig,
  callerAbsPath: string,
  openapiDistDir: string,
  clientMode: ComponentConfig["clientMode"],
): Promise<void> {
  if (!called.api) {
    throw new Error(
      `Called component "${called.name}" has no api block — cannot generate client`,
    );
  }

  const outDir = clientOutputDir(callerAbsPath, called.name);
  const clientTsFile = clientTsPath(callerAbsPath, called.name);

  // Step 1: Wipe the output directory so stale tag files from previous runs
  // (e.g. tag directories that were renamed or removed) are cleaned up.
  // client.ts is re-written below, all other files are re-generated by Orval.
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    clientTsFile,
    buildClientTs({ apiPrefix: called.api.prefix }),
    "utf8",
  );

  // Step 2: Generate Orval config and invoke Orval.
  // Orval's generate() accepts a single Options object (not a Record<string, Options>).
  // We extract the entry from the Record returned by buildClientOrvalConfig.
  const orvalConfigRecord = buildClientOrvalConfig({
    callerAbsPath,
    openapiDistDir,
    called,
    clientMode,
  });

  // Write config to a temp file so Orval loads it as a named Record — this
  // ensures the component name (not the default "api") appears in its output.
  //
  // The DIRECTORY carries the entropy, not the filename. `${Date.now()}` is not
  // unique: two processes started in the same millisecond produce the same path,
  // and `os.tmpdir()` is one directory for every checkout on the host — so two
  // concurrent runs generating the same component name overwrite each other's
  // config. `mkdtemp` asks the OS for a name no other process holds.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orval-client-"));
  const tmpConfig = path.join(tmpDir, `${called.name}.json`);
  try {
    fs.writeFileSync(tmpConfig, JSON.stringify(orvalConfigRecord), "utf8");
    await generate(tmpConfig, callerAbsPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Recursively collect all .ts files under `dir` as relative-path → content. */
function readDirSnapshotSync(dir: string): Map<string, string> {
  const snapshot = new Map<string, string>();
  function walk(absDir: string, relDir: string) {
    if (!fs.existsSync(absDir)) return;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(absPath, relPath);
      } else if (entry.isFile() && entry.name.endsWith(".ts")) {
        snapshot.set(relPath, fs.readFileSync(absPath, "utf8"));
      }
    }
  }
  walk(dir, "");
  return snapshot;
}

async function runEdgeCheck(
  callerName: string,
  called: ComponentConfig,
  callerAbsPath: string,
  openapiDistDir: string,
  clientMode: ComponentConfig["clientMode"],
): Promise<void> {
  if (!called.api) {
    throw new Error(
      `Called component "${called.name}" has no api block — cannot check client`,
    );
  }

  // Self-heal: sweep any stale check temp dirs a prior crash/SIGKILL orphaned
  // between mkdtemp and the finally-cleanup below. They live under the caller
  // (see below) where they are NOT gitignored, so a leftover would trip a later
  // `format:check` / `eslint .` / `git status`; each run also makes a new one.
  // Prefix-matched so real source is never touched.
  for (const entry of fs.readdirSync(callerAbsPath, { withFileTypes: true })) {
    if (
      entry.isDirectory() &&
      entry.name.startsWith(".openapi-client-check-")
    ) {
      fs.rmSync(path.join(callerAbsPath, entry.name), {
        recursive: true,
        force: true,
      });
    }
  }

  // Generate into a temp dir UNDER the caller — NOT os.tmpdir() — so Node
  // module resolution on the lookup path matches the real generation. Orval's
  // react-query client probes the installed `@tanstack/react-query` version
  // (relative to the output dir) to pick its emitted hook shape; under
  // os.tmpdir() there is no node_modules to resolve, so orval emits a
  // version-fallback client that differs from the real one and the diff reports
  // false drift. Dot-prefixed + removed in `finally` so it never lands on disk.
  const tmpRoot = fs.mkdtempSync(
    path.join(callerAbsPath, ".openapi-client-check-"),
  );

  try {
    // Mirror the caller directory structure inside tmp so relative paths work.
    const tmpCallerDir = path.join(tmpRoot, "caller");
    const tmpOutDir = clientOutputDir(tmpCallerDir, called.name);
    const tmpClientTs = clientTsPath(tmpCallerDir, called.name);

    // Write client.ts to temp dir.
    fs.mkdirSync(tmpOutDir, { recursive: true });
    fs.writeFileSync(
      tmpClientTs,
      buildClientTs({ apiPrefix: called.api.prefix }),
      "utf8",
    );

    // Generate into temp dir.
    const orvalConfigRecord = buildClientOrvalConfig({
      callerAbsPath: tmpCallerDir,
      openapiDistDir,
      called,
      clientMode,
    });

    // Same reasoning as the generation path above: the directory carries the
    // entropy, because `${Date.now()}` collides between two processes started in
    // the same millisecond.
    const tmpConfigDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "orval-client-check-"),
    );
    const tmpConfig = path.join(tmpConfigDir, `${called.name}.json`);
    try {
      fs.writeFileSync(tmpConfig, JSON.stringify(orvalConfigRecord), "utf8");
      await generate(tmpConfig, tmpCallerDir);
    } finally {
      fs.rmSync(tmpConfigDir, { recursive: true, force: true });
    }

    // Diff entire output directory (all .ts files) against temp output.
    const currentOut = clientOutputDir(callerAbsPath, called.name);
    const tmpOut = clientOutputDir(tmpCallerDir, called.name);
    const currentSnapshot = readDirSnapshotSync(currentOut);
    const tmpSnapshot = readDirSnapshotSync(tmpOut);

    const driftErrors: string[] = [];

    for (const [file] of tmpSnapshot) {
      if (!currentSnapshot.has(file)) {
        driftErrors.push(
          `${file}: missing in current output (run codegen to generate it)`,
        );
      }
    }

    for (const [file, currentContent] of currentSnapshot) {
      const generated = tmpSnapshot.get(file);
      if (generated === undefined) {
        driftErrors.push(
          `${file}: no longer generated (run codegen to remove it)`,
        );
        continue;
      }
      if (currentContent !== generated) {
        driftErrors.push(
          `${file}: content differs from what would be generated (run "pnpm openapi:codegen" to update)`,
        );
      }
    }

    if (driftErrors.length > 0) {
      throw new Error(
        `Client drift detected for ${callerName} → ${called.name}:\n` +
          driftErrors.map((e) => `  - ${e}`).join("\n"),
      );
    }
  } finally {
    // Clean up temp dir.
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}
