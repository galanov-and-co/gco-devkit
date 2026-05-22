#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------

interface ParsedArgs {
  branch: string;
  idea: boolean;
}

function printUsage(): void {
  console.log('Usage: pnpm worktree <branch-name> [--idea]');
  console.log('');
  console.log('Creates a git worktree for the given branch and copies local .env files.');
  console.log('');
  console.log('Arguments:');
  console.log('  <branch-name>  Branch to check out in the new worktree (created if absent)');
  console.log('');
  console.log('Options:');
  console.log('  --idea   Open the new worktree in IntelliJ IDEA after creation');
  console.log('  --help   Show this help message');
}

function parseArgs(argv: string[]): ParsedArgs | null {
  let branch: string | undefined;
  let idea = false;

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else if (arg === '--idea') {
      idea = true;
    } else if (!branch) {
      branch = arg;
    }
  }

  if (!branch) {
    return null;
  }

  return { branch, idea };
}

// ---------------------------------------------------------------------------
// Git helpers
// ---------------------------------------------------------------------------

function gitExec(args: string[], cwd?: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function getRepoRoot(): string {
  return gitExec(['rev-parse', '--show-toplevel']);
}

function branchExists(branch: string, scope: 'local' | 'remote'): boolean {
  const ref = scope === 'local' ? `refs/heads/${branch}` : `refs/remotes/origin/${branch}`;
  try {
    execFileSync('git', ['show-ref', '--verify', '--quiet', ref], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Worktree creation
// ---------------------------------------------------------------------------

function normalizeBranch(branch: string): string {
  return branch.replace(/\//g, '-');
}

function resolveWorktreeDir(repoRoot: string, normalizedBranch: string): string {
  const projectName = path.basename(repoRoot);
  return path.join(path.dirname(repoRoot), `${projectName}-worktree-${normalizedBranch}`);
}

function createWorktree(branch: string, worktreeDir: string): void {
  if (branchExists(branch, 'local')) {
    console.log(`Using existing local branch: ${branch}`);
    execFileSync('git', ['worktree', 'add', worktreeDir, branch], { stdio: 'inherit' });
  } else if (branchExists(branch, 'remote')) {
    console.log(`Using existing remote branch: origin/${branch}`);
    execFileSync('git', ['worktree', 'add', worktreeDir, branch], { stdio: 'inherit' });
  } else {
    console.log(`Creating new branch: ${branch}`);
    execFileSync('git', ['worktree', 'add', '-b', branch, worktreeDir], { stdio: 'inherit' });
  }

  console.log(`Worktree created at: ${worktreeDir}`);
}

// ---------------------------------------------------------------------------
// Env file discovery and copying
// ---------------------------------------------------------------------------

/**
 * Discovers `.env` files eligible for copying to a new worktree.
 *
 * Matches files named exactly `.env`, `.env.local`, or `.env.*.local`
 * at any depth within the repo. Excludes tracked templates such as
 * `.env.example` and `.env.*.example`.
 *
 * Returns paths relative to `repoRoot`.
 */
function discoverEnvFiles(repoRoot: string): string[] {
  const results: string[] = [];
  walkForEnvFiles(repoRoot, repoRoot, results);
  return results;
}

const WALK_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  '.wrangler',
  '.astro',
  'build',
  '.turbo',
]);

function walkForEnvFiles(dir: string, repoRoot: string, results: string[]): void {
  const entries = readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    if (WALK_SKIP_DIRS.has(entry.name)) {
      continue;
    }

    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      walkForEnvFiles(fullPath, repoRoot, results);
    } else if (isEligibleEnvFile(entry.name)) {
      results.push(path.relative(repoRoot, fullPath));
    }
  }
}

/**
 * Returns true for filenames matching the eligible local-secret patterns:
 * - `.env` (exact)
 * - `.env.local` (exact)
 * - `.env.*.local` (e.g., `.env.staging.local`)
 * - `.dev.vars` (Cloudflare Workers local secrets)
 */
function isEligibleEnvFile(filename: string): boolean {
  if (filename === '.env' || filename === '.env.local' || filename === '.dev.vars') {
    return true;
  }
  // .env.*.local — at least one character between the dots
  return /^\.env\..+\.local$/.test(filename);
}

function copyEnvFiles(repoRoot: string, worktreeDir: string): void {
  const envFiles = discoverEnvFiles(repoRoot);

  if (envFiles.length === 0) {
    console.log('No .env files found to copy.');
    return;
  }

  for (const relativePath of envFiles) {
    const source = path.join(repoRoot, relativePath);
    const destination = path.join(worktreeDir, relativePath);
    const destinationDir = path.dirname(destination);

    mkdirSync(destinationDir, { recursive: true });
    const overwritten = existsSync(destination);
    copyFileSync(source, destination);
    console.log(`Copied: ${relativePath}${overwritten ? ' (overwritten)' : ''}`);
  }
}

// ---------------------------------------------------------------------------
// IDE launch
// ---------------------------------------------------------------------------

function openInIdea(worktreeDir: string): void {
  console.log('Opening in IntelliJ IDEA...');
  execFileSync('idea', [worktreeDir], { stdio: 'inherit' });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(): void {
  const parsed = parseArgs(process.argv.slice(2));

  if (!parsed) {
    console.error('Usage: create-worktree <branch-name> [--idea]');
    console.error('Creates a git worktree and optionally opens it in IntelliJ IDEA.');
    process.exit(1);
  }

  const { branch, idea } = parsed;
  const repoRoot = getRepoRoot();
  const normalizedBranch = normalizeBranch(branch);
  const worktreeDir = resolveWorktreeDir(repoRoot, normalizedBranch);

  if (existsSync(worktreeDir) && statSync(worktreeDir).isDirectory()) {
    console.log(`Worktree directory already exists: ${worktreeDir}`);
  } else {
    createWorktree(branch, worktreeDir);
  }

  copyEnvFiles(repoRoot, worktreeDir);

  if (idea) {
    openInIdea(worktreeDir);
  } else {
    console.log(`Worktree path: ${worktreeDir}`);
  }
}

try {
  main();
} catch (error: unknown) {
  console.error(`Failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
