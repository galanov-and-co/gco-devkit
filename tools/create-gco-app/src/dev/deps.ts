import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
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
const DEVKIT_SINGLE_PACKAGE_PATHS = ['docs/gco'] as const;
const INTERNAL_SCOPE = '@galanov-and-co/';

export async function findConsumerRoot(startDir: string): Promise<string> {
  let current = path.resolve(startDir);
  let highestPackageRoot: string | undefined;

  while (true) {
    if (await pathExists(path.join(current, SPEC_FILENAME))) {
      return current;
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
    return highestPackageRoot;
  }

  throw new Error('Could not find a consumer package.json from the current directory.');
}

export async function useLocalDeps({
  consumerRoot,
  devkitRoot,
  dryRun = false,
  force = false,
}: UseLocalDepsOptions): Promise<UseLocalDepsResult> {
  const resolvedConsumerRoot = path.resolve(consumerRoot);
  const resolvedDevkitRoot = path.resolve(devkitRoot);
  const packages = await discoverDevkitPackages(resolvedDevkitRoot);
  const packageJsonPath = path.join(resolvedConsumerRoot, 'package.json');
  const packageJson = await readJsonObject(packageJsonPath);
  const overrides = ensureOverrides(packageJson);
  const existingInternal = Object.keys(overrides).filter(isInternalPackageName);

  if (existingInternal.length > 0 && !force) {
    throw new Error(
      [
        'pnpm.overrides already contains @galanov-and-co/* entries:',
        ...existingInternal.map((name) => `- ${name}`),
        'Pass --force to replace them.',
      ].join('\n'),
    );
  }

  for (const name of existingInternal) {
    delete overrides[name];
  }

  for (const pkg of packages) {
    overrides[pkg.name] = `link:${toPosixPath(path.relative(resolvedConsumerRoot, pkg.dir))}`;
  }

  if (!dryRun) {
    await writeJsonObject(packageJsonPath, packageJson);
  }

  return {
    consumerRoot: resolvedConsumerRoot,
    devkitRoot: resolvedDevkitRoot,
    linked: packages,
  };
}

export async function usePublishedDeps({
  consumerRoot,
  dryRun = false,
}: UsePublishedDepsOptions): Promise<UsePublishedDepsResult> {
  const resolvedConsumerRoot = path.resolve(consumerRoot);
  const packageJsonPath = path.join(resolvedConsumerRoot, 'package.json');
  const packageJson = await readJsonObject(packageJsonPath);
  const pnpm = getObject(packageJson, 'pnpm');
  const overrides = pnpm ? getObject(pnpm, 'overrides') : undefined;

  if (!pnpm || !overrides) {
    return { consumerRoot: resolvedConsumerRoot, removed: [] };
  }

  const removed = Object.keys(overrides).filter(isInternalPackageName);
  for (const name of removed) {
    delete overrides[name];
  }

  if (Object.keys(overrides).length === 0) {
    delete pnpm['overrides'];
  }

  if (Object.keys(pnpm).length === 0) {
    delete packageJson['pnpm'];
  }

  if (!dryRun && removed.length > 0) {
    await writeJsonObject(packageJsonPath, packageJson);
  }

  return { consumerRoot: resolvedConsumerRoot, removed };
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

  const packageDirs = [
    ...(await collectPackageDirs(resolvedRoot)),
    ...DEVKIT_SINGLE_PACKAGE_PATHS.map((relPath) => path.join(resolvedRoot, relPath)),
  ];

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
      `Invalid devkit root: found no ${INTERNAL_SCOPE} packages under configs/*, docs/gco, packages/*, or tools/*.`,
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

function ensureOverrides(packageJson: Record<string, unknown>): Record<string, string> {
  let pnpm = getObject(packageJson, 'pnpm');
  if (!pnpm) {
    pnpm = {};
    packageJson['pnpm'] = pnpm;
  }

  let overrides = getObject(pnpm, 'overrides');
  if (!overrides) {
    overrides = {};
    pnpm['overrides'] = overrides;
  }

  return overrides as Record<string, string>;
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
