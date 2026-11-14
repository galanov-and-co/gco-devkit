/**
 * structure structural assertions (execution plan §6.2, §6.4).
 *
 * Structural checks run in seconds with NO install: parse files, walk the
 * tree, resolve references. They are the cheapest tier and the foundation for
 * the proof-of-life test.
 *
 * Provided here:
 *  - `dockerComposeConfig` — run `docker compose config` and parse the result.
 *  - `assertComposeServices` — assert expected service keys are present.
 *  - `findDanglingRefs` — scan for file paths referenced by config that do not
 *    exist on disk (Dockerfile `COPY`, `extends`, workflow `uses: ./…`).
 */

import { createHash } from 'node:crypto';
import { lstat, readFile, readlink, stat } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { Scenario } from '../scenarios.js';
import { runCommand } from './exec.js';
import { generateViaCreate } from './generate.js';
import { cleanupDir, listScaffoldFiles } from './workspace.js';

/** Parsed `docker compose config` output. */
export interface ComposeConfig {
  /** Top-level `services` map. */
  readonly services: Record<string, unknown>;
  /** Service keys, sorted. */
  readonly serviceKeys: readonly string[];
  /** The raw parsed document. */
  readonly raw: unknown;
}

/**
 * Run `docker compose -f <compose.yaml> config` and return the parsed result.
 * `docker compose config` both VALIDATES (non-zero exit on a malformed file)
 * and NORMALIZES the compose document — exactly the structure contract.
 *
 * Throws when `docker compose config` exits non-zero (a malformed compose file
 * is a template bug). Capability gating (is Docker present?) is the caller's
 * job — see `requireCapabilities('docker')`.
 */
export async function dockerComposeConfig(
  projectDir: string,
  composeFile = 'compose.yaml',
): Promise<ComposeConfig> {
  const composePath = path.join(projectDir, composeFile);
  const result = await runCommand(
    'docker',
    ['compose', '-f', composePath, 'config'],
    { cwd: projectDir, timeout: 60_000 },
  );
  if (result.exitCode !== 0) {
    throw new Error(
      `docker compose config failed for ${composePath} ` +
        `(exit ${result.exitCode}):\n${result.output}`,
    );
  }
  const raw: unknown = parseYaml(result.stdout);
  const services: Record<string, unknown> = {};
  if (raw && typeof raw === 'object' && 'services' in raw) {
    const rawServices: unknown = raw.services;
    if (rawServices && typeof rawServices === 'object') {
      Object.assign(services, rawServices);
    }
  }
  return {
    raw,
    services,
    serviceKeys: Object.keys(services).sort(),
  };
}

/**
 * Assert a parsed compose config contains EXACTLY the expected service keys
 * (set equality). Throws a descriptive error listing missing/unexpected keys.
 * This is the §6.4 "expected service keys present, not just valid YAML" rule.
 */
export function assertComposeServices(
  config: ComposeConfig,
  expected: readonly string[],
): void {
  const actual = new Set(config.serviceKeys);
  const want = new Set(expected);
  const missing = [...want].filter((k) => !actual.has(k));
  const unexpected = [...actual].filter((k) => !want.has(k));
  if (missing.length > 0 || unexpected.length > 0) {
    throw new Error(
      `compose service keys mismatch:\n` +
        `  missing:    ${missing.join(', ') || '(none)'}\n` +
        `  unexpected: ${unexpected.join(', ') || '(none)'}\n` +
        `  actual:     ${config.serviceKeys.join(', ')}`,
    );
  }
}

/** True when a path exists on disk. */
async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** A reference from a config file to a path that does not exist on disk. */
export interface DanglingRef {
  /** The file that contains the reference, relative to the project root. */
  readonly source: string;
  /** The referenced path, as written. */
  readonly reference: string;
  /** The reference resolved to an absolute path. */
  readonly resolved: string;
}

/** Options for `findDanglingCopyRefs`. */
export interface DanglingCopyOptions {
  /**
   * `COPY` source paths to treat as expected even when absent — build-time
   * artifacts a clean (pre-install) scaffold legitimately lacks. `pnpm-lock.yaml`
   * is the canonical example: the frontend/worker Dockerfiles `COPY` it, but it
   * only exists after `pnpm install` / Phase-1 lockfile generation (§6.8). A
   * dangling-ref test for the F4 class (`COPY packages/`) should keep this on
   * its default so it does not flag the lockfile.
   */
  readonly ignore?: readonly string[];
}

/** Default ignore-list — build-time artifacts not present in a clean scaffold. */
const DEFAULT_COPY_IGNORE = ['pnpm-lock.yaml'] as const;

/**
 * Scan a single Dockerfile for `COPY <src> <dst>` source paths that do not
 * exist relative to the build context (the project root by convention here).
 * Catches the F4-class bug (`COPY packages/` when no packages exist).
 *
 * `--from=` stage copies and URLs are skipped (not local files). Build-time
 * artifacts (`pnpm-lock.yaml` by default — see `DanglingCopyOptions.ignore`)
 * are NOT flagged: a clean pre-install scaffold legitimately lacks them.
 */
export async function findDanglingCopyRefs(
  projectDir: string,
  dockerfileRelPath: string,
  opts: DanglingCopyOptions = {},
): Promise<DanglingRef[]> {
  const ignore = new Set(opts.ignore ?? DEFAULT_COPY_IGNORE);
  const dockerfilePath = path.join(projectDir, dockerfileRelPath);
  let content: string;
  try {
    content = await readFile(dockerfilePath, 'utf-8');
  } catch {
    return [];
  }
  const dangling: DanglingRef[] = [];
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!/^COPY\s/i.test(line)) continue;
    if (/--from=/i.test(line)) continue; // stage copy — not a local file
    const tokens = line
      .replace(/^COPY\s+/i, '')
      .split(/\s+/)
      .filter((t) => !t.startsWith('--'));
    // Every token except the last is a source path; the last is the dest.
    const sources = tokens.slice(0, -1);
    for (const src of sources) {
      if (src.includes('*') || src.includes('://')) continue; // glob/URL
      if (ignore.has(src)) continue; // build-time artifact — expected absent
      const resolved = path.join(projectDir, src);
      if (!(await exists(resolved))) {
        dangling.push({ source: dockerfileRelPath, reference: src, resolved });
      }
    }
  }
  return dangling;
}

/**
 * Scan EVERY Dockerfile a scaffold's `compose.yaml` `build:` blocks reference,
 * each against ITS OWN build context, and return all dangling `COPY` sources.
 *
 * This is the scenario-wide F4-class check (§6.6 "no dangling file refs"):
 * `findDanglingCopyRefs` alone resolves a single Dockerfile against the
 * project root, but the Go service's compose build uses `context: ./server/api`
 * — a `COPY go.mod ./` there must be checked against `server/api/`, not the
 * project root. This helper reads each `build: { context, dockerfile }` pair
 * from `compose.yaml` and resolves COPY sources against the declared context.
 *
 * `ignore` (default `pnpm-lock.yaml`) is forwarded to the per-file scan —
 * build-time artifacts a clean pre-install scaffold legitimately lacks.
 */
export async function findDanglingComposeBuildRefs(
  projectDir: string,
  composeFile = 'compose.yaml',
  opts: DanglingCopyOptions = {},
): Promise<DanglingRef[]> {
  let composeDoc: unknown;
  try {
    composeDoc = parseYaml(
      await readFile(path.join(projectDir, composeFile), 'utf-8'),
    );
  } catch {
    return [];
  }
  const dangling: DanglingRef[] = [];
  if (!composeDoc || typeof composeDoc !== 'object') return dangling;
  const services = (composeDoc as { services?: unknown }).services;
  if (!services || typeof services !== 'object') return dangling;

  for (const svc of Object.values(services)) {
    if (!svc || typeof svc !== 'object') continue;
    const build = (svc as { build?: unknown }).build;
    if (!build || typeof build !== 'object') continue;
    const context = (build as { context?: unknown }).context;
    const dockerfile = (build as { dockerfile?: unknown }).dockerfile;
    if (typeof context !== 'string') continue;
    // The build context dir, project-relative; the Dockerfile path is relative
    // to the project root in these scaffolds (`dockerfile:` is repo-rooted).
    const contextDir = path.join(projectDir, context);
    const dfRel =
      typeof dockerfile === 'string' ? dockerfile : 'Dockerfile';
    const dockerfileAbs = path.isAbsolute(dfRel)
      ? dfRel
      : path.join(projectDir, dfRel);
    dangling.push(
      ...(await scanDockerfileCopy(dockerfileAbs, contextDir, dfRel, opts)),
    );
  }
  return dangling;
}

/** Shared COPY-scan used by both single-file and compose-wide entry points. */
async function scanDockerfileCopy(
  dockerfileAbs: string,
  contextDir: string,
  sourceLabel: string,
  opts: DanglingCopyOptions,
): Promise<DanglingRef[]> {
  const ignore = new Set(opts.ignore ?? DEFAULT_COPY_IGNORE);
  let content: string;
  try {
    content = await readFile(dockerfileAbs, 'utf-8');
  } catch {
    return [];
  }
  const dangling: DanglingRef[] = [];
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!/^COPY\s/i.test(line)) continue;
    if (/--from=/i.test(line)) continue;
    const tokens = line
      .replace(/^COPY\s+/i, '')
      .split(/\s+/)
      .filter((t) => !t.startsWith('--'));
    const sources = tokens.slice(0, -1);
    for (const src of sources) {
      if (src.includes('*') || src.includes('://')) continue;
      if (ignore.has(src)) continue;
      const resolved = path.join(contextDir, src);
      if (!(await exists(resolved))) {
        dangling.push({ source: sourceLabel, reference: src, resolved });
      }
    }
  }
  return dangling;
}

/**
 * Read + JSON-parse a file from a scaffold (typed-`unknown` return; caller
 * narrows). Convenience for structural assertions over `package.json` etc.
 */
export async function readJsonFile(
  projectDir: string,
  relPath: string,
): Promise<unknown> {
  const content = await readFile(path.join(projectDir, relPath), 'utf-8');
  return JSON.parse(content);
}

/**
 * Read + YAML-parse a file from a scaffold. Convenience for structural
 * assertions over workflow files / `compose.yaml` / `lefthook.yml`.
 */
export async function readYamlFile(
  projectDir: string,
  relPath: string,
): Promise<unknown> {
  const content = await readFile(path.join(projectDir, relPath), 'utf-8');
  return parseYaml(content);
}

/** True when a path exists inside a scaffold (relative to its project root). */
export async function scaffoldHas(
  projectDir: string,
  relPath: string,
): Promise<boolean> {
  return exists(path.join(projectDir, relPath));
}

/**
 * Read the `scripts` map of a scaffolded `package.json`. Returns an empty map
 * when the file is absent (a root-only scaffold still has a root
 * `package.json`, but a per-step lookup may point at a workspace that does
 * not exist — the caller treats "absent" as "no such script").
 */
export async function readPackageScripts(
  projectDir: string,
  pkgRelPath: string,
): Promise<Record<string, string>> {
  let raw: unknown;
  try {
    raw = await readJsonFile(projectDir, pkgRelPath);
  } catch {
    return {};
  }
  if (raw && typeof raw === 'object' && 'scripts' in raw) {
    const scripts = raw.scripts;
    if (scripts && typeof scripts === 'object') {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(scripts)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    }
  }
  return {};
}

/**
 * Parse the target names declared by a `Makefile`. A make target is a line of
 * the form `name: …` at column 0 where `name` is not a variable assignment and
 * not a special target. Used by the §6.6 check to confirm a `make <target>` CI
 * step maps to a real scaffolded target.
 */
export async function readMakefileTargets(
  projectDir: string,
  makefileRelPath: string,
): Promise<string[]> {
  let content: string;
  try {
    content = await readFile(path.join(projectDir, makefileRelPath), 'utf-8');
  } catch {
    return [];
  }
  const targets = new Set<string>();
  for (const rawLine of content.split('\n')) {
    // Target lines start at column 0 (a leading tab/space means a recipe line).
    const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*:(?!=)/.exec(rawLine);
    if (match?.[1] && !match[1].startsWith('.')) {
      targets.add(match[1]);
    }
  }
  return [...targets].sort();
}

/**
 * The release-please package paths a scaffold declares — the concrete values
 * the `${{ matrix.path }}` / `paths_released` matrix in `release.yml` and
 * `release/upload-artifacts.yml` expands to.
 *
 * The §6.6 check needs this to resolve a matrix-parameterized `run:` step: a
 * `pnpm build` step keyed on `matrix.path` runs once per released package.
 * Returned scaffold-relative; empty for a root-only scaffold.
 */
export async function releasePackagePaths(
  projectDir: string,
): Promise<string[]> {
  let doc: unknown;
  try {
    doc = await readJsonFile(projectDir, '.github/release-please-config.json');
  } catch {
    return [];
  }
  if (doc && typeof doc === 'object' && 'packages' in doc) {
    const packages = doc.packages;
    if (packages && typeof packages === 'object') {
      return Object.keys(packages).sort();
    }
  }
  return [];
}

/**
 * Map each scaffolded workspace's pnpm package NAME (the `name` field, e.g.
 * `@worker/api`, `@d1/main`, `e2e`, `@packages/openapi`) to its directory,
 * scaffold-relative. Drives the `pnpm --filter <pkg>` resolution in the §6.6
 * check. Reads `pnpm-workspace.yaml` for the member globs, then each member's
 * `package.json` `name`.
 */
export async function workspacePackageDirs(
  projectDir: string,
): Promise<Map<string, string>> {
  const byName = new Map<string, string>();
  let wsDoc: unknown;
  try {
    wsDoc = await readYamlFile(projectDir, 'pnpm-workspace.yaml');
  } catch {
    return byName;
  }
  const memberGlobs: string[] = [];
  if (wsDoc && typeof wsDoc === 'object' && 'packages' in wsDoc) {
    const pkgs = wsDoc.packages;
    if (Array.isArray(pkgs)) {
      for (const p of pkgs) if (typeof p === 'string') memberGlobs.push(p);
    }
  }
  // The scaffolder's workspace globs are concrete dirs (no `*`), so each glob
  // IS a member directory — read its package.json name directly.
  for (const dir of memberGlobs) {
    if (dir.includes('*')) continue; // defensive — scaffold emits none
    let pkg: unknown;
    try {
      pkg = await readJsonFile(projectDir, `${dir}/package.json`);
    } catch {
      continue;
    }
    if (pkg && typeof pkg === 'object' && 'name' in pkg) {
      const name = pkg.name;
      if (typeof name === 'string') byName.set(name, dir);
    }
  }
  return byName;
}

/**
 * One scaffold-list line for a generated entry, in git's terms, because git is
 * how a project receives the tree: `<path> 100644 <sha256>` for a file,
 * `<path> 100755 <sha256>` for an executable one, `<path> 120000 -> <target>`
 * for a symlink. Only the owner's exec bit is read, as git does, so a host's
 * umask changes no line.
 */
export async function scaffoldEntryLine(root: string, file: string): Promise<string> {
  const absolute = path.join(root, file);
  const info = await lstat(absolute);
  if (info.isSymbolicLink()) return `${file} 120000 -> ${await readlink(absolute)}`;
  const mode = info.mode & 0o100 ? '100755' : '100644';
  const bytes = await readFile(absolute);
  return `${file} ${mode} ${createHash('sha256').update(bytes).digest('hex')}`;
}

/**
 * Every file a scenario's create path generates, as {@link scaffoldEntryLine}
 * lines sorted by path — the parity scaffold list's entry for the scenario.
 *
 * Taken BEFORE the harness rewrites any dependency to a local `link:` path
 * (`linkLocalDeps: false`), so the list holds the generator's own output and no
 * checkout path. `go mod tidy` is off: its `go.sum` and its `go.mod` rewrite
 * depend on the host's Go toolchain and the module proxy, so with it a runner
 * without Go lists different bytes from a laptop with it. The scaffold is
 * removed before this returns.
 */
export async function generatedFileHashes(scenario: Scenario): Promise<string[]> {
  const scaffold = await generateViaCreate(scenario, { linkLocalDeps: false, goModTidy: false });
  try {
    const files = await listScaffoldFiles(scaffold.projectDir);
    const lines: string[] = [];
    for (const file of files) lines.push(await scaffoldEntryLine(scaffold.projectDir, file));
    return lines;
  } finally {
    await cleanupDir(scaffold.scenarioDir);
  }
}
