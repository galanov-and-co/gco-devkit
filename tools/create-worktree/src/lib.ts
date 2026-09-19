import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------

interface ParsedArgs {
  branch: string;
  idea: boolean;
  push: boolean;
}

function printUsage(): void {
  console.log('Usage: pnpm worktree <branch-name> [--push] [--idea]');
  console.log('');
  console.log('Creates a git worktree for the given branch and copies local .env files.');
  console.log('');
  console.log('Arguments:');
  console.log('  <branch-name>  Branch to check out in the new worktree (created from origin/main if absent)');
  console.log('');
  console.log('Options:');
  console.log('  --push   Publish a newly created branch to origin and set its upstream');
  console.log('  --idea   Open the new worktree in IntelliJ IDEA after creation');
  console.log('  --help   Show this help message');
}

function parseArgs(argv: string[]): ParsedArgs | null {
  let branch: string | undefined;
  let idea = false;
  let push = false;

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else if (arg === '--idea') {
      idea = true;
    } else if (arg === '--push') {
      push = true;
    } else if (arg.startsWith('-')) {
      console.error(`Unknown option: ${arg}`);
      return null;
    } else if (!branch) {
      branch = arg;
    }
  }

  if (!branch) {
    return null;
  }

  return { branch, idea, push };
}

// ---------------------------------------------------------------------------
// Git helpers
// ---------------------------------------------------------------------------

function gitExec(args: string[], cwd?: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function getRepoRoot(cwd: string): string {
  return gitExec(['rev-parse', '--show-toplevel'], cwd);
}

function branchExists(repoRoot: string, branch: string, scope: 'local' | 'remote'): boolean {
  const ref = scope === 'local' ? `refs/heads/${branch}` : `refs/remotes/origin/${branch}`;
  try {
    execFileSync('git', ['show-ref', '--verify', '--quiet', ref], { cwd: repoRoot, stdio: 'ignore' });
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

export function resolveWorktreeDir(repoRoot: string, normalizedBranch: string): string {
  const projectName = path.basename(repoRoot);
  return path.join(path.dirname(repoRoot), `${projectName}-worktree-${normalizedBranch}`);
}

/** push.autoSetupRemote arrived in git 2.37. */
const AUTO_SETUP_REMOTE_MIN: [number, number] = [2, 37];

export function supportsAutoSetupRemote(gitVersionOutput: string): boolean {
  const match = /(\d+)\.(\d+)/.exec(gitVersionOutput);
  if (!match) {
    return false;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const [minMajor, minMinor] = AUTO_SETUP_REMOTE_MIN;
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

export type GitVersionReader = () => string;

/** Returns true when a new branch was created. */
function createWorktree(repoRoot: string, branch: string, worktreeDir: string): boolean {
  const inherit = { cwd: repoRoot, stdio: 'inherit' as const };
  let created = false;

  if (branchExists(repoRoot, branch, 'local')) {
    console.log(`Using existing local branch: ${branch}`);
    execFileSync('git', ['worktree', 'add', worktreeDir, branch], inherit);
  } else if (branchExists(repoRoot, branch, 'remote')) {
    console.log(`Using existing remote branch: origin/${branch}`);
    execFileSync('git', ['worktree', 'add', worktreeDir, branch], inherit);
  } else {
    // From origin/main, never the main checkout's HEAD, and with no upstream:
    // a branch tracking origin/main makes a bare `git push` exit 0 and push nothing.
    console.log(`Creating new branch: ${branch} (from origin/main)`);
    execFileSync(
      'git',
      ['worktree', 'add', '--no-track', '-b', branch, worktreeDir, 'origin/main'],
      inherit,
    );
    created = true;
  }

  console.log(`Worktree created at: ${worktreeDir}`);
  return created;
}

function configurePush(
  worktreeDir: string,
  branch: string,
  push: boolean,
  readGitVersion: GitVersionReader,
): void {
  if (supportsAutoSetupRemote(readGitVersion())) {
    gitExec(['config', '--local', 'push.autoSetupRemote', 'true'], worktreeDir);
  } else if (!push) {
    console.log('This git predates push.autoSetupRemote (2.37). Publish the branch with:');
    console.log(`  git push -u origin ${branch}`);
  }

  if (push) {
    execFileSync('git', ['push', '-u', 'origin', branch], { cwd: worktreeDir, stdio: 'inherit' });
    console.log(`Published: origin/${branch}`);
  }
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
      // A nested checkout (a workspace member) owns its own env files.
      if (existsSync(path.join(fullPath, '.git'))) {
        continue;
      }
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

export interface MainOptions {
  cwd?: string;
  readGitVersion?: GitVersionReader;
}

export function main(argv: string[], options: MainOptions = {}): void {
  const cwd = options.cwd ?? process.cwd();
  const readGitVersion = options.readGitVersion ?? (() => gitExec(['--version']));
  const parsed = parseArgs(argv);

  if (!parsed) {
    console.error('Usage: create-worktree <branch-name> [--push] [--idea]');
    console.error('Creates a git worktree and optionally opens it in IntelliJ IDEA.');
    process.exit(1);
  }

  const { branch, idea, push } = parsed;
  const repoRoot = getRepoRoot(cwd);
  execFileSync('git', ['fetch', 'origin'], { cwd: repoRoot, stdio: 'inherit' });
  const normalizedBranch = normalizeBranch(branch);
  const worktreeDir = resolveWorktreeDir(repoRoot, normalizedBranch);

  if (existsSync(worktreeDir) && statSync(worktreeDir).isDirectory()) {
    console.log(`Worktree directory already exists: ${worktreeDir}`);
  } else {
    if (createWorktree(repoRoot, branch, worktreeDir)) {
      configurePush(worktreeDir, branch, push, readGitVersion);
    } else if (push) {
      console.log('--push ignored: the branch already existed.');
    }
  }

  copyEnvFiles(repoRoot, worktreeDir);

  if (idea) {
    openInIdea(worktreeDir);
  } else {
    console.log(`Worktree path: ${worktreeDir}`);
  }
}
