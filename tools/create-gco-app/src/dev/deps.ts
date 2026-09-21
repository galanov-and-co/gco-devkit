/**
 * `dev use-local-deps` / `dev use-published-deps` — point a generated project's
 * `@galanov-and-co/*` dependencies at a local `gco-devkit` checkout, and back.
 *
 * THE OVERRIDES GO IN `pnpm-workspace.yaml` (gco-devkit#483). pnpm 11 reads
 * `overrides` from that file alone and silently ignores a `pnpm` block in the
 * root `package.json` — no warning, no diagnostic. Every project this tool
 * serves pins pnpm 11 through `packageManager`
 * (`templates/root/package.json.eta`), so until #483 the tool reported success
 * while linking nothing: `pnpm install` went on resolving `@galanov-and-co/*`
 * from the registry. The same defect class was closed for the override checker
 * in gco-devkit#191 / #484 — see `tools/check-stale-overrides/src/workspace-file.ts`.
 *
 * The write half has exactly ONE destination. The removal half reaches BOTH,
 * because a project that ran the pre-#483 tool carries an inert `pnpm.overrides`
 * block that nothing else will ever clean up.
 *
 * The workspace file is edited with `yaml`'s `parseDocument` + `toString`, not a
 * parse/stringify roundtrip: a scaffolded `pnpm-workspace.yaml` is a commented
 * document (a `catalog:` with per-entry notes), and a roundtrip would delete
 * every one of those comments.
 */

import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isMap, isScalar, parseDocument, Document, YAMLMap } from 'yaml';
import { SPEC_FILENAME } from '../manifest/find.js';

export interface DevkitPackage {
  name: string;
  dir: string;
}

export interface UseLocalDepsOptions {
  consumerRoot: string;
  devkitRoot: string;
  dryRun?: boolean;
  force?: boolean;
  /**
   * How `consumerRoot` was decided. `package-json-fallback` means no
   * `.gco.spec.json` was found and the search settled on the highest ancestor
   * carrying a `package.json` — a root nothing identified as a gco project.
   * Defaults to `spec`, so a programmatic caller that knows its root is
   * unaffected.
   */
  consumerRootSource?: ConsumerRootSource;
}

export type ConsumerRootSource = 'spec' | 'package-json-fallback';

export interface ConsumerRootResolution {
  root: string;
  source: ConsumerRootSource;
}

export interface UsePublishedDepsOptions {
  consumerRoot: string;
  dryRun?: boolean;
}

export interface UseLocalDepsResult {
  consumerRoot: string;
  devkitRoot: string;
  linked: DevkitPackage[];
}

export interface UsePublishedDepsResult {
  consumerRoot: string;
  removed: string[];
}

const DEVKIT_PACKAGE_ROOTS = ['configs', 'packages', 'tools'] as const;
const INTERNAL_SCOPE = '@galanov-and-co/';

/** The consumer root alone, for callers that do not care how it was found. */
export async function findConsumerRoot(startDir: string): Promise<string> {
  return (await resolveConsumerRoot(startDir)).root;
}

/**
 * The consumer root AND how it was decided. The distinction matters because the
 * fallback answers with a directory nothing identified as a gco project — it is
 * simply the highest ancestor with a `package.json`, which on a developer's
 * machine can be the home directory. Writing an override into a file that is
 * already there is one thing; CREATING `pnpm-workspace.yaml` there declares that
 * directory a pnpm workspace root, so `useLocalDeps` refuses that combination.
 */
export async function resolveConsumerRoot(
  startDir: string,
): Promise<ConsumerRootResolution> {
  let current = path.resolve(startDir);
  let highestPackageRoot: string | undefined;

  while (true) {
    if (await pathExists(path.join(current, SPEC_FILENAME))) {
      return { root: current, source: 'spec' };
    }

    if (await pathExists(path.join(current, 'package.json'))) {
      highestPackageRoot = current;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  if (highestPackageRoot) {
    return { root: highestPackageRoot, source: 'package-json-fallback' };
  }

  throw new Error('Could not find a consumer package.json from the current directory.');
}

export async function useLocalDeps({
  consumerRoot,
  devkitRoot,
  dryRun = false,
  force = false,
  consumerRootSource = 'spec',
}: UseLocalDepsOptions): Promise<UseLocalDepsResult> {
  const resolvedConsumerRoot = path.resolve(consumerRoot);
  const resolvedDevkitRoot = path.resolve(devkitRoot);
  const packages = await discoverDevkitPackages(resolvedDevkitRoot);

  const workspacePath = path.join(resolvedConsumerRoot, WORKSPACE_FILENAME);
  if (
    consumerRootSource === 'package-json-fallback' &&
    !(await pathExists(workspacePath))
  ) {
    throw new Error(
      [
        `${resolvedConsumerRoot} has no ${WORKSPACE_FILENAME}, and it was found by ` +
          `climbing to the highest package.json rather than by a ${SPEC_FILENAME}.`,
        `Creating one there would declare that directory a pnpm workspace root.`,
        'Run this from inside a generated gco project, or create ' +
          `${WORKSPACE_FILENAME} yourself first.`,
      ].join('\n'),
    );
  }
  const doc = await readWorkspaceDocument(workspacePath);
  const overrides = ensureOverridesMap(doc);
  const existingInternal = overrideKeys(overrides).filter(isInternalPackageName);

  if (existingInternal.length > 0 && !force) {
    throw new Error(
      [
        `${WORKSPACE_FILENAME} overrides already contain ${INTERNAL_SCOPE}* entries:`,
        ...existingInternal.map((name) => `- ${name}`),
        'Pass --force to replace them.',
      ].join('\n'),
    );
  }

  for (const name of existingInternal) {
    overrides.delete(name);
  }

  for (const pkg of packages) {
    overrides.set(
      pkg.name,
      `link:${toPosixPath(path.relative(resolvedConsumerRoot, pkg.dir))}`,
    );
  }

  if (!dryRun) {
    await writeFile(workspacePath, doc.toString(), 'utf-8');
  }

  return {
    consumerRoot: resolvedConsumerRoot,
    devkitRoot: resolvedDevkitRoot,
    linked: packages,
  };
}

/**
 * Remove the local `link:` overrides. Reaches BOTH locations on purpose: the
 * workspace file is where the tool writes now, and `package.json` is where it
 * wrote before gco-devkit#483. A project that ran the old tool otherwise keeps
 * a block naming a local checkout forever, and nothing else ever removes it.
 */
export async function usePublishedDeps({
  consumerRoot,
  dryRun = false,
}: UsePublishedDepsOptions): Promise<UsePublishedDepsResult> {
  const resolvedConsumerRoot = path.resolve(consumerRoot);
  const removed = new Set<string>();

  // 1. pnpm-workspace.yaml — the location pnpm 11 actually reads.
  const workspacePath = path.join(resolvedConsumerRoot, WORKSPACE_FILENAME);
  if (await pathExists(workspacePath)) {
    const doc = await readWorkspaceDocument(workspacePath);
    const overrides = getOverridesMap(doc);
    if (overrides) {
      const internal = overrideKeys(overrides).filter(isInternalPackageName);
      for (const key of internal) {
        overrides.delete(key);
        removed.add(key);
      }
      if (internal.length > 0) {
        if (overrides.items.length === 0) doc.delete('overrides');
        if (!dryRun) await writeFile(workspacePath, doc.toString(), 'utf-8');
      }
    }
  }

  // 2. package.json `pnpm.overrides` — inert under pnpm 11, cleaned anyway.
  const packageJsonPath = path.join(resolvedConsumerRoot, 'package.json');
  const packageJson = await readJsonObject(packageJsonPath);
  const pnpm = getObject(packageJson, 'pnpm');
  const legacyOverrides = pnpm ? getObject(pnpm, 'overrides') : undefined;

  if (pnpm && legacyOverrides) {
    const internal = Object.keys(legacyOverrides).filter(isInternalPackageName);
    for (const key of internal) {
      delete legacyOverrides[key];
      removed.add(key);
    }
    if (internal.length > 0) {
      if (Object.keys(legacyOverrides).length === 0) delete pnpm['overrides'];
      if (Object.keys(pnpm).length === 0) delete packageJson['pnpm'];
      if (!dryRun) await writeJsonObject(packageJsonPath, packageJson);
    }
  }

  return { consumerRoot: resolvedConsumerRoot, removed: [...removed].sort() };
}

export async function discoverDevkitPackages(devkitRoot: string): Promise<DevkitPackage[]> {
  const resolvedRoot = path.resolve(devkitRoot);
  const workspacePath = path.join(resolvedRoot, 'pnpm-workspace.yaml');
  const createGcoAppDir = path.join(resolvedRoot, 'tools', 'create-gco-app');

  if (!(await pathExists(workspacePath))) {
    throw new Error(`Invalid devkit root: missing ${workspacePath}.`);
  }
  if (!(await isDirectory(createGcoAppDir))) {
    throw new Error(`Invalid devkit root: missing ${createGcoAppDir}.`);
  }

  const packageDirs = await collectPackageDirs(resolvedRoot);

  const packages: DevkitPackage[] = [];
  for (const dir of packageDirs) {
    const packageJsonPath = path.join(dir, 'package.json');
    if (!(await pathExists(packageJsonPath))) {
      continue;
    }

    const packageJson = await readJsonObject(packageJsonPath);
    const name = packageJson['name'];
    if (typeof name === 'string' && isInternalPackageName(name)) {
      packages.push({ name, dir });
    }
  }

  packages.sort((a, b) => a.name.localeCompare(b.name));

  if (packages.length === 0) {
    throw new Error(
      `Invalid devkit root: found no ${INTERNAL_SCOPE} packages under configs/*, packages/*, or tools/*.`,
    );
  }

  return packages;
}

async function collectPackageDirs(devkitRoot: string): Promise<string[]> {
  const dirs: string[] = [];

  for (const root of DEVKIT_PACKAGE_ROOTS) {
    const absRoot = path.join(devkitRoot, root);
    if (!(await isDirectory(absRoot))) {
      continue;
    }

    const entries = await readdir(absRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) {
        dirs.push(path.join(absRoot, entry.name));
      }
    }
  }

  return dirs;
}

// ─── pnpm-workspace.yaml ──────────────────────────────────────────────────────

const WORKSPACE_FILENAME = 'pnpm-workspace.yaml';

/**
 * Parse the consumer's workspace file, or start an empty document when it has
 * none. `parseDocument` keeps every comment attached to the node it precedes,
 * so `toString()` returns the original bytes for everything left untouched.
 */
async function readWorkspaceDocument(filePath: string): Promise<Document> {
  if (!(await pathExists(filePath))) return parseDocument('');
  const doc = parseDocument(await readFile(filePath, 'utf-8'));
  if (doc.errors.length > 0) {
    const first = doc.errors[0];
    throw new Error(
      `${filePath} is not valid YAML — ${first ? first.message : 'unknown error'}`,
    );
  }
  return doc;
}

/**
 * The document's `overrides` mapping, or undefined when the key is absent or
 * empty. `overrides:` with nothing under it parses as a null scalar — a PRESENT
 * but empty key, which is not the same as absence, though both mean "no entries
 * to remove" for the removal half.
 */
function getOverridesMap(doc: Document): YAMLMap | undefined {
  const node: unknown = doc.get('overrides', true);
  return isMap(node) ? node : undefined;
}

/** Same, but creating the key (and the document root) when it is missing. */
function ensureOverridesMap(doc: Document): YAMLMap {
  const existing = getOverridesMap(doc);
  if (existing) return existing;
  const created = new YAMLMap();
  doc.set('overrides', created);
  return created;
}

/** The mapping's keys, in declaration order. */
function overrideKeys(map: YAMLMap): string[] {
  return map.items
    .map((pair) => (isScalar(pair.key) ? String(pair.key.value) : String(pair.key)))
    .filter((key) => key.length > 0);
}

async function readJsonObject(filePath: string): Promise<Record<string, unknown>> {
  const content = await readFile(filePath, 'utf-8');
  const parsed: unknown = JSON.parse(content);
  if (!isRecord(parsed)) {
    throw new Error(`${filePath} must contain a JSON object.`);
  }
  return parsed;
}

async function writeJsonObject(filePath: string, value: Record<string, unknown>): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf-8');
}

function getObject(
  record: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error(`package.json field "${key}" must be an object.`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInternalPackageName(name: string): boolean {
  return name.startsWith(INTERNAL_SCOPE);
}

function toPosixPath(value: string): string {
  return value.split(path.sep).join('/');
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isDirectory();
  } catch {
    return false;
  }
}
