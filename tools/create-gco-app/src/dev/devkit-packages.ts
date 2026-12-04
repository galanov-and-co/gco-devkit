/**
 * The devkit packages a checkout links into a scaffold: every `@galanov-and-co/*` package under `configs/`,
 * `packages/` and `tools/`. `useLocalDeps` (`deps.ts`) links this set, and devkit CI's acceptance planner reads it to
 * tell a first-party catalog pin the harness links from any other key (`acceptance/selection.ts`).
 *
 * A leaf module: Node built-ins only, no relative import, so the planner imports it under plain `node` through Node's
 * type stripping, with nothing installed.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export interface DevkitPackage {
  name: string;
  dir: string;
}

const DEVKIT_PACKAGE_ROOTS = ['configs', 'packages', 'tools'] as const;
export const INTERNAL_SCOPE = '@galanov-and-co/';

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

export function isInternalPackageName(name: string): boolean {
  return name.startsWith(INTERNAL_SCOPE);
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isDirectory();
  } catch {
    return false;
  }
}

export async function readJsonObject(filePath: string): Promise<Record<string, unknown>> {
  const content = await readFile(filePath, 'utf-8');
  const parsed: unknown = JSON.parse(content);
  if (!isRecord(parsed)) {
    throw new Error(`${filePath} must contain a JSON object.`);
  }
  return parsed;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
