/**
 * Locates and runs the Redocly CLI from this package's own dependency tree.
 *
 * Spawning a bare `redocly` would resolve it on PATH, which is a property of
 * the *consuming* project rather than of this package: pnpm links only direct
 * dependencies' bins into node_modules/.bin, so a consumer that does not itself
 * depend on @redocly/cli gets ENOENT even though we declare it. Resolving the
 * CLI from our own node_modules keeps the toolkit self-contained.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { run } from "./run.js";

export const REDOCLY_PACKAGE = "@redocly/cli";

const require = createRequire(import.meta.url);

interface RedoclyManifest {
  bin: Record<string, string>;
}

/** Absolute path to the Redocly CLI entry script. */
export function resolveRedoclyBin(): string {
  const manifestPath = require.resolve(`${REDOCLY_PACKAGE}/package.json`);
  const manifest = JSON.parse(
    fs.readFileSync(manifestPath, "utf8"),
  ) as RedoclyManifest;

  const binPath = manifest.bin["redocly"];
  if (binPath === undefined) {
    throw new Error(`${REDOCLY_PACKAGE} declares no "redocly" bin`);
  }

  return path.resolve(path.dirname(manifestPath), binPath);
}

/** Run the Redocly CLI with `args` in `cwd`. Rejects on a non-zero exit. */
export function runRedocly(args: string[], cwd: string): Promise<void> {
  return run(process.execPath, [resolveRedoclyBin(), ...args], cwd);
}
