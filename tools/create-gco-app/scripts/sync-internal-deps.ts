#!/usr/bin/env tsx
/**
 * Write each first-party entry of the template catalog as the exact version of its package in this checkout.
 *
 * Renovate moves these pins after each release publishes; this script is the manual path, for a pull request that
 * needs a release in the catalog at once. `--check` only reports the entries that differ from their workspace
 * versions, which is the drift between a publish and the Renovate pull request that follows it. Writing refuses any
 * version the registry does not hold, so a manual sync cannot run ahead of a publish: a scaffold resolves `catalog:`
 * from the registry, never from this checkout.
 */

import { execFile } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');
const WORKSPACE_FILE = path.join(PACKAGE_ROOT, 'dependencies/pnpm/pnpm-workspace.yaml');
const INTERNAL_DIRS = ['packages', 'tools', 'configs'] as const;
const INTERNAL_SCOPE = '@galanov-and-co/';

/** One catalog entry whose value differs from its package's workspace version. */
export interface InternalDepChange {
  name: string;
  from: string;
  to: string;
}

/** Whether the registry holds `name@version`. */
export type PublishedLookup = (name: string, version: string) => Promise<boolean>;

type Run = (file: string, args: string[], options: { cwd: string }) => Promise<{ stdout: string }>;

async function collectInternalVersions(): Promise<Map<string, string>> {
  const versions = new Map<string, string>();
  for (const dir of INTERNAL_DIRS) {
    const dirPath = path.join(REPO_ROOT, dir);
    let entries: string[];
    try {
      entries = await readdir(dirPath);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const pkgPath = path.join(dirPath, entry, 'package.json');
      if (!existsSync(pkgPath)) continue;
      const pkg = JSON.parse(await readFile(pkgPath, 'utf-8')) as { name?: string; version?: string };
      if (typeof pkg.name === 'string' && pkg.name.startsWith(INTERNAL_SCOPE) && typeof pkg.version === 'string') {
        versions.set(pkg.name, pkg.version);
      }
    }
  }
  return versions;
}

/**
 * The catalog text with every first-party entry set to its exact workspace version, and the entries that changed.
 * Packages present in the file but absent from the monorepo are left untouched. Packages present in the monorepo
 * but absent from the file are ignored: not every internal package belongs in scaffolded dependencies.
 */
export function applyUpdates(
  content: string,
  internalVersions: ReadonlyMap<string, string>,
): { result: string; changes: InternalDepChange[] } {
  let result = content;
  const changes: InternalDepChange[] = [];
  const scanRegex = /^([ \t]+)['"]?(@galanov-and-co\/[^'":\s]+)['"]?:\s*(.+)$/gm;
  let match: RegExpExecArray | null;

  while ((match = scanRegex.exec(content)) !== null) {
    const [, , name, currentRaw] = match;
    if (!name || !currentRaw) continue;
    const current = currentRaw.trim();
    const expected = internalVersions.get(name);

    if (expected === undefined || current === expected) continue;

    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lineRegex = new RegExp(`^([ \\t]+(?:'${escapedName}'|"${escapedName}"|${escapedName}):\\s*)(.+)$`, 'm');
    result = result.replace(lineRegex, `$1${expected}`);
    changes.push({ name, from: current, to: expected });
  }

  return { result, changes };
}

/**
 * `npm view <name>@<version> version`, true only when it prints exactly that version. A version the registry lacks
 * prints nothing; a package it lacks fails with `E404`; both are false. Any other failure (network, auth, an
 * unreachable registry) is thrown, so it is not reported as an unpublished release.
 */
export async function npmViewFinds(
  name: string,
  version: string,
  run: Run = promisify(execFile),
): Promise<boolean> {
  try {
    const { stdout } = await run('npm', ['view', `${name}@${version}`, 'version'], { cwd: REPO_ROOT });
    return stdout.trim() === version;
  } catch (error) {
    const { message = '', stderr = '' } = error as { message?: string; stderr?: string };
    if (/\bE404\b/.test(`${message}\n${stderr}`)) return false;
    throw error;
  }
}

/**
 * The versions among `changes` the registry does not hold, as `name@version`. Writing any of them would point the
 * catalog at a release no scaffold can install.
 */
export async function unpublished(changes: readonly InternalDepChange[], lookup: PublishedLookup): Promise<string[]> {
  const missing: string[] = [];
  for (const { name, to } of changes) {
    if (!(await lookup(name, to))) missing.push(`${name}@${to}`);
  }
  return missing;
}

function line(change: InternalDepChange): string {
  return `  ${change.name}: ${change.from} → ${change.to}`;
}

export interface SyncOptions {
  /** Report the drift and write nothing. */
  checkOnly: boolean;
  /** How a write asks the registry for a version; `npm view` unless a test stubs it. */
  lookup?: PublishedLookup;
  /** The catalog file; the template catalog unless a test passes a copy. */
  workspaceFile?: string;
  /** Each first-party package's version; this checkout's unless a test passes its own. */
  versions?: ReadonlyMap<string, string>;
}

/** Runs the script: `--check` reports, otherwise writes. Returns the exit code. */
export async function syncInternalDeps(options: SyncOptions): Promise<number> {
  const { checkOnly, lookup = npmViewFinds, workspaceFile = WORKSPACE_FILE } = options;
  const [internalVersions, content] = await Promise.all([
    options.versions ?? collectInternalVersions(),
    readFile(workspaceFile, 'utf-8'),
  ]);

  const { result, changes } = applyUpdates(content, internalVersions);

  if (changes.length === 0) {
    console.log('Internal deps are in sync.');
    return 0;
  }

  if (checkOnly) {
    console.error('Internal deps are out of sync:');
    for (const change of changes) console.error(line(change));
    console.error('\nRun: pnpm --filter @galanov-and-co/create-gco-app sync:internal-deps');
    return 1;
  }

  const missing = await unpublished(changes, lookup);
  if (missing.length > 0) {
    console.error(
      `Refusing to sync: the registry does not hold ${missing.join(', ')}. ` +
        'Publish the release first; the catalog may only name a version a scaffold can install.',
    );
    return 1;
  }

  await writeFile(workspaceFile, result, 'utf-8');
  console.log(`Synced ${changes.length} internal dep(s):`);
  for (const change of changes) console.log(line(change));
  return 0;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  syncInternalDeps({ checkOnly: process.argv.includes('--check') }).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    },
  );
}
