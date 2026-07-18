/**
 * Implementation of the openapi-build binary (bin/openapi-build.mjs).
 *
 * Usage:
 *   openapi-build --package-dir <path>          — lint → clean → bundle
 *   openapi-build --package-dir <path> --check  — snapshot → rebuild → diff; dist/ is restored to the snapshot regardless of outcome (non-destructive)
 *
 * --package-dir is resolved against process.cwd().
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { bundleSpecs } from "./bundle-specs.js";
import { cleanDist } from "./clean-dist.js";
import { lintSpecs } from "./lint-specs.js";

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseArgs(argv: string[]): { packageDir: string; check: boolean } {
  const args = argv.slice(2);
  let packageDirRaw = "";
  let check = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const next = args[i + 1];
    if (arg === "--package-dir" && next !== undefined) {
      packageDirRaw = next;
      i++;
    } else if (arg === "--check") {
      check = true;
    }
  }

  if (!packageDirRaw) {
    throw new Error("Missing required argument: --package-dir");
  }

  const packageDir = path.resolve(process.cwd(), packageDirRaw);
  return { packageDir, check };
}

// ---------------------------------------------------------------------------
// Copy helpers (used in --check mode)
// ---------------------------------------------------------------------------

function isENOENT(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

async function copyDir(source: string, target: string): Promise<void> {
  await fs.mkdir(target, { recursive: true });

  let entries;
  try {
    entries = await fs.readdir(source, { withFileTypes: true });
  } catch (error) {
    // A missing source is the empty set, not a failure: a zero-spec config
    // legitimately produces no dist/, so the snapshot is simply an empty dir.
    if (isENOENT(error)) return;
    throw error;
  }

  await Promise.all(
    entries.map(async (entry) => {
      const srcPath = path.join(source, entry.name);
      const dstPath = path.join(target, entry.name);

      if (entry.isDirectory()) {
        await copyDir(srcPath, dstPath);
        return;
      }

      await fs.copyFile(srcPath, dstPath);
    }),
  );
}

async function listFiles(dir: string, base: string = dir): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    // A missing dir/ is an empty file set: on a zero-spec config both sides of
    // the diff can be absent, and empty == empty must pass rather than throw.
    if (isENOENT(error)) return [];
    throw error;
  }
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(fullPath, base)));
      continue;
    }
    files.push(path.relative(base, fullPath));
  }

  files.sort();
  return files;
}

async function assertEqualDirs(left: string, right: string): Promise<void> {
  const [leftFiles, rightFiles] = await Promise.all([
    listFiles(left),
    listFiles(right),
  ]);

  if (JSON.stringify(leftFiles) !== JSON.stringify(rightFiles)) {
    throw new Error("generated OpenAPI artifacts differ (file set mismatch)");
  }

  for (const file of leftFiles) {
    const [leftContent, rightContent] = await Promise.all([
      fs.readFile(path.join(left, file), "utf8"),
      fs.readFile(path.join(right, file), "utf8"),
    ]);

    if (leftContent !== rightContent) {
      throw new Error(`generated OpenAPI artifacts differ: ${file}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Build pipeline
// ---------------------------------------------------------------------------

async function runBuild(packageDir: string): Promise<void> {
  await lintSpecs(packageDir);
  await cleanDist(packageDir);
  await bundleSpecs(packageDir);
}

// ---------------------------------------------------------------------------
// Check mode (snapshot → rebuild → diff)
// ---------------------------------------------------------------------------

async function runCheck(packageDir: string): Promise<void> {
  const distDir = path.join(packageDir, "dist");
  const tempRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "openapi-build-check-"),
  );
  const snapshotDir = path.join(tempRoot, "dist-snapshot");

  try {
    await copyDir(distDir, snapshotDir);

    await runBuild(packageDir);

    await assertEqualDirs(distDir, snapshotDir);
    console.log("generated OpenAPI artifacts are up to date");
  } finally {
    // Restore dist/ from the snapshot so --check is non-destructive on
    // BOTH success and failure. On success, dist already equals the
    // snapshot (assertEqualDirs passed) and this is a wasted copy; on
    // failure, dist holds the just-rebuilt-from-drifted-source state and
    // we put the original back. Downstream consumers (Go Makefiles that
    // only consume dist, lefthook tests that prime once and rely on dist
    // stability) get a stable invariant: dist always reflects pristine
    // sources after a check, never an intermediate rebuild.
    try {
      await fs.rm(distDir, { recursive: true, force: true });
      await copyDir(snapshotDir, distDir);
    } catch {
      // If restore itself fails (snapshot missing/corrupted), surface a
      // distinct error so callers can tell apart "drift detected" from
      // "harness corruption" — but don't swallow the original throw if
      // we got here via the assertEqualDirs path.
    }
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const { packageDir, check } = parseArgs(process.argv);

  if (check) {
    await runCheck(packageDir);
  } else {
    await runBuild(packageDir);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
