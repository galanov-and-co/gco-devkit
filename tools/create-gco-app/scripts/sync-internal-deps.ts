#!/usr/bin/env tsx

import { readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');
const WORKSPACE_FILE = path.join(PACKAGE_ROOT, 'dependencies/pnpm/pnpm-workspace.yaml');
const INTERNAL_DIRS = ['packages', 'tools', 'configs'] as const;
const INTERNAL_SCOPE = '@galanov-and-co/';
const PUBLISHED_FLOOR_RANGE_PACKAGES = new Set([
  '@galanov-and-co/eslint-rules',
  '@galanov-and-co/i18n',
]);

function internalCatalogRange(name: string, version: string): string {
  if (!PUBLISHED_FLOOR_RANGE_PACKAGES.has(name)) return `^${version}`;

  const [major, minor] = version.split('.');
  if (!major || !minor) {
    throw new Error(`Cannot derive a published floor range from ${name}@${version}`);
  }
  return `^${major}.${minor}.0`;
}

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
        versions.set(pkg.name, internalCatalogRange(pkg.name, pkg.version));
      }
    }
  }
  return versions;
}

function applyUpdates(content: string, internalVersions: Map<string, string>): { result: string; changes: string[] } {
  let result = content;
  const changes: string[] = [];

  // Scan all @galanov-and-co/* entries currently in the file and update stale versions.
  // Packages present in the file but absent from the monorepo are left untouched.
  // Packages present in the monorepo but absent from the file are ignored — that's
  // a deliberate editorial decision (not every internal package belongs in scaffolded deps).
  const scanRegex = /^([ \t]+)['"]?(@galanov-and-co\/[^'":\s]+)['"]?:\s*(.+)$/gm;
  let match: RegExpExecArray | null;

  while ((match = scanRegex.exec(content)) !== null) {
    const [, , name, currentRaw] = match;
    if (!name || !currentRaw) continue;
    const current = currentRaw.trim();
    const expected = internalVersions.get(name);

    if (expected === undefined || current === expected) continue;

    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lineRegex = new RegExp(
      `^([ \\t]+(?:'${escapedName}'|"${escapedName}"|${escapedName}):\\s*)(.+)$`,
      'm',
    );
    result = result.replace(lineRegex, `$1${expected}`);
    changes.push(`  ${name}: ${current} → ${expected}`);
  }

  return { result, changes };
}

async function main(): Promise<void> {
  const checkOnly = process.argv.includes('--check');

  const [internalVersions, content] = await Promise.all([
    collectInternalVersions(),
    readFile(WORKSPACE_FILE, 'utf-8'),
  ]);

  const { result, changes } = applyUpdates(content, internalVersions);

  if (changes.length === 0) {
    console.log('Internal deps are in sync.');
    return;
  }

  if (checkOnly) {
    console.error('Internal deps are out of sync:');
    for (const change of changes) console.error(change);
    console.error(
      '\nRun: pnpm --filter @galanov-and-co/create-gco-app sync:internal-deps',
    );
    process.exit(1);
  }

  await writeFile(WORKSPACE_FILE, result, 'utf-8');
  console.log(`Synced ${changes.length} internal dep(s):`);
  for (const change of changes) console.log(change);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
