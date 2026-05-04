#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, copyFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { gte, valid, coerce } from 'semver';

// Use process.cwd() so we operate on the project that invokes this tool,
// not the package installation directory inside node_modules.
const ROOT = process.cwd();
const PKG_PATH = join(ROOT, 'package.json');

const LOCKFILES = [join(ROOT, 'pnpm-lock.yaml'), join(ROOT, 'frontend', 'pnpm-lock.yaml')].filter(
  (f) => existsSync(f),
);

const BACKUP_EXT = '.override-check-backup';

interface RootPackageJson {
  pnpm?: {
    overrides?: Record<string, string>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface OverrideResult {
  name: string;
  specifier: string;
  minVersion: string;
  resolvedVersions: string[];
  belowThreshold: string[];
  stale: boolean;
  notUsed: boolean;
}

function parseMinVersion(specifier: string): string | null {
  const match = /^>=(.+)$/.exec(specifier);
  if (!match) return null;
  const version = valid(match[1]) ?? coerce(match[1])?.version;
  return version ?? null;
}

// Semver-like version pattern anchored after @
const VERSION_RE = /^(\d+\.\d+\.\d+[^'":( ]*)/;

function extractVersionsFromLockfile(content: string, packageName: string): string[] {
  // Scan lockfile lines for entries like:  '  pkg@version':  or  'pkg@version':
  // Uses string matching instead of dynamic RegExp to avoid ReDoS concerns
  const needle = `${packageName}@`;
  const versions = new Set<string>();

  for (const line of content.split('\n')) {
    const trimmed = line.trimStart();
    // Strip optional leading quote (' or ")
    const unquoted =
      trimmed.startsWith("'") || trimmed.startsWith('"') ? trimmed.slice(1) : trimmed;

    if (!unquoted.startsWith(needle)) continue;

    const afterNeedle = unquoted.slice(needle.length);
    const match = VERSION_RE.exec(afterNeedle);
    if (!match) continue;

    const v = valid(match[1]) ?? coerce(match[1])?.version;
    if (v) versions.add(v);
  }

  return [...versions];
}

function backup(): void {
  copyFileSync(PKG_PATH, PKG_PATH + BACKUP_EXT);
  for (const lockfile of LOCKFILES) {
    copyFileSync(lockfile, lockfile + BACKUP_EXT);
  }
}

function restore(): void {
  copyFileSync(PKG_PATH + BACKUP_EXT, PKG_PATH);
  for (const lockfile of LOCKFILES) {
    copyFileSync(lockfile + BACKUP_EXT, lockfile);
  }
}

function cleanup(): void {
  for (const file of [PKG_PATH, ...LOCKFILES]) {
    const backupPath = file + BACKUP_EXT;
    if (existsSync(backupPath)) {
      try {
        unlinkSync(backupPath);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

function analyzeWithoutOverrides(overrides: Record<string, string>): OverrideResult[] {
  // Remove all overrides and re-resolve
  const pkg = JSON.parse(readFileSync(PKG_PATH, 'utf-8')) as RootPackageJson;
  const modifiedPkg = {
    ...pkg,
    pnpm: { ...pkg.pnpm, overrides: {} },
  };
  writeFileSync(PKG_PATH, JSON.stringify(modifiedPkg, null, 2) + '\n');

  try {
    execSync('pnpm install --lockfile-only', {
      cwd: ROOT,
      stdio: 'pipe',
      timeout: 180_000,
    });
  } catch (error) {
    const stderr =
      error instanceof Error && 'stderr' in error ? String(error.stderr) : String(error);
    throw new Error(`Failed to resolve without overrides:\n${stderr}`);
  }

  // Analyze each override — skip non-semver specifiers (e.g. link:, file:, workspace:)
  const results: OverrideResult[] = [];
  for (const [name, specifier] of Object.entries(overrides)) {
    const minVersion = parseMinVersion(specifier);
    if (minVersion === null) continue;
    const allVersions = new Set<string>();

    for (const lockfile of LOCKFILES) {
      const content = readFileSync(lockfile, 'utf-8');
      for (const v of extractVersionsFromLockfile(content, name)) {
        allVersions.add(v);
      }
    }

    const resolvedVersions = [...allVersions].sort();
    const belowThreshold = resolvedVersions.filter((v) => !gte(v, minVersion));
    const notUsed = resolvedVersions.length === 0;
    const stale = !notUsed && belowThreshold.length === 0;

    results.push({
      name,
      specifier,
      minVersion,
      resolvedVersions,
      belowThreshold,
      stale,
      notUsed,
    });
  }

  return results;
}

function printResults(results: OverrideResult[]): void {
  console.log('\nOverride Staleness Check');
  console.log('========================\n');

  for (const r of results) {
    const versions = r.resolvedVersions.join(', ') || 'none';
    if (r.notUsed) {
      console.log(`${r.name} (${r.specifier})`);
      console.log(`  Status: NOT USED — no dependency resolves this package`);
    } else if (r.stale) {
      console.log(`${r.name} (${r.specifier})`);
      console.log(`  Status: STALE — can be removed (resolved: ${versions} without override)`);
    } else {
      console.log(`${r.name} (${r.specifier})`);
      console.log(
        `  Status: NEEDED — ${r.belowThreshold.join(', ')} < ${r.minVersion} (all resolved: ${versions})`,
      );
    }
    console.log();
  }

  const staleCount = results.filter((r) => r.stale || r.notUsed).length;
  const neededCount = results.filter((r) => !r.stale && !r.notUsed).length;
  console.log(`Summary: ${staleCount} stale, ${neededCount} needed`);
}

function applyCleanup(overrides: Record<string, string>, results: OverrideResult[]): void {
  const staleNames = new Set(results.filter((r) => r.stale || r.notUsed).map((r) => r.name));

  const cleanedOverrides: Record<string, string> = {};
  for (const [name, specifier] of Object.entries(overrides)) {
    if (!staleNames.has(name)) {
      cleanedOverrides[name] = specifier;
    }
  }

  const pkg = JSON.parse(readFileSync(PKG_PATH + BACKUP_EXT, 'utf-8')) as RootPackageJson;
  const pnpm = pkg.pnpm ?? {};
  if (Object.keys(cleanedOverrides).length > 0) {
    pnpm.overrides = cleanedOverrides;
  } else {
    delete pnpm.overrides;
  }
  pkg.pnpm = pnpm;
  writeFileSync(PKG_PATH, JSON.stringify(pkg, null, 2) + '\n');

  // Re-resolve with only needed overrides
  try {
    execSync('pnpm install --lockfile-only', {
      cwd: ROOT,
      stdio: 'pipe',
      timeout: 180_000,
    });
  } catch (error) {
    const stderr =
      error instanceof Error && 'stderr' in error ? String(error.stderr) : String(error);
    throw new Error(`Failed to resolve with cleaned overrides:\n${stderr}`);
  }
}

function main(): void {
  const applyMode = process.argv.includes('--apply');

  const pkg = JSON.parse(readFileSync(PKG_PATH, 'utf-8')) as RootPackageJson;
  const overrides: Record<string, string> = pkg.pnpm?.overrides ?? {};

  if (Object.keys(overrides).length === 0) {
    console.log('No overrides found in package.json.');
    process.exit(0);
  }

  console.log(`Found ${Object.keys(overrides).length} override(s) to check.`);

  backup();

  try {
    const results = analyzeWithoutOverrides(overrides);
    printResults(results);

    const staleCount = results.filter((r) => r.stale || r.notUsed).length;

    if (applyMode && staleCount > 0) {
      console.log('\n--apply: Removing stale overrides and re-resolving...\n');
      applyCleanup(overrides, results);

      const removed = results.filter((r) => r.stale || r.notUsed).map((r) => r.name);
      console.log(`Removed overrides: ${removed.join(', ')}`);
      console.log('package.json and lockfiles updated.');

      // Don't restore — leave the cleaned state
      cleanup();
      process.exit(0);
    }

    // Report mode — restore originals
    restore();
    cleanup();
    process.exit(staleCount > 0 ? 1 : 0);
  } catch (error) {
    console.error('Unexpected error:', error);
    restore();
    cleanup();
    process.exit(2);
  }
}

main();
