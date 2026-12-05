import { execFile, execFileSync } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const execFileAsync = promisify(execFile);

// The published entry point: `quality:local` builds before it tests.
const SCRIPT_PATH = path.resolve(import.meta.dirname, '../dist/index.js');

/**
 * Initializes a bare-minimum git repository in the given directory.
 * Creates an initial commit so that worktree operations work correctly.
 */
function initGitRepo(dir: string): void {
  const opts = { cwd: dir, encoding: 'utf8' as const };
  execFileSync('git', ['init', '-b', 'main'], opts);
  execFileSync('git', ['config', 'user.email', 'test@test.com'], opts);
  execFileSync('git', ['config', 'user.name', 'Test'], opts);
  // Create initial commit (required for worktree add)
  execFileSync('git', ['commit', '--allow-empty', '-m', 'initial'], opts);
  // The tool fetches origin and cuts new branches from origin/main.
  const originDir = `${dir}-origin.git`;
  execFileSync('git', ['init', '--bare', '-b', 'main', originDir], opts);
  execFileSync('git', ['remote', 'add', 'origin', originDir], opts);
  execFileSync('git', ['push', 'origin', 'main'], opts);
}

/**
 * Runs the create-worktree script against a temporary repo.
 *
 * The script resolves the repo root via `git rev-parse`, so we run it with
 * `cwd` set to the temp repo directory.
 */
function runScript(
  args: string[],
  cwd: string,
  env?: Record<string, string | undefined>,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd,
    env: env ?? { ...process.env },
  });
}

/**
 * Runs the script and expects it to fail. Returns the error output.
 */
async function runScriptExpectFailure(
  args: string[],
  cwd: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    await runScript(args, cwd);
  } catch (error: unknown) {
    return error as { code: number; stdout: string; stderr: string };
  }
  expect.fail('Expected script to exit with non-zero code');
}

describe('create-worktree script', () => {
  let tempDir: string;
  let repoDir: string;
  let savedGitConfig: string | undefined;

  // From git 2.54 a commit, a fetch, or the receive-pack behind a push starts a detached `git maintenance run --auto`
  // whose geometric repack writes packs into `.git/objects` after the command has returned, so `afterEach` deleting
  // the tree races it and fails with ENOTEMPTY. Every git these tests start, the tool's included, reads the config
  // file GIT_CONFIG_GLOBAL names, and that file turns it off, so no git process outlives the test.
  beforeEach(async () => {
    // Create a temp directory that mimics the repo's parent structure:
    //   tempDir/
    //     my-project/       <-- repoDir (git init here)
    //     my-project-worktree-*  <-- worktrees land here
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'worktree-test-'));
    await fs.writeFile(path.join(tempDir, 'gitconfig'), '[maintenance]\n\tauto = false\n');
    savedGitConfig = process.env['GIT_CONFIG_GLOBAL'];
    process.env['GIT_CONFIG_GLOBAL'] = path.join(tempDir, 'gitconfig');
    repoDir = path.join(tempDir, 'my-project');
    await fs.mkdir(repoDir);
    initGitRepo(repoDir);
  });

  afterEach(async () => {
    if (savedGitConfig === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
    else process.env['GIT_CONFIG_GLOBAL'] = savedGitConfig;
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  // -------------------------------------------------------------------------
  // Core worktree creation
  // -------------------------------------------------------------------------

  test('creates a worktree for a new branch', async () => {
    const result = await runScript(['test-branch'], repoDir);
    const combined = result.stdout + result.stderr;

    expect(combined).toContain('Creating new branch: test-branch');
    expect(combined).toContain('Worktree created at:');

    const worktreeDir = path.join(tempDir, 'my-project-worktree-test-branch');
    const exists = await fs.stat(worktreeDir).then(
      (s) => s.isDirectory(),
      () => false,
    );
    expect(exists).toBe(true);
  });

  test('normalizes branch names containing slashes', async () => {
    const result = await runScript(['feat/my-feature'], repoDir);
    const combined = result.stdout + result.stderr;

    expect(combined).toContain('Creating new branch: feat/my-feature');

    // Directory uses normalized name (/ -> -)
    const worktreeDir = path.join(tempDir, 'my-project-worktree-feat-my-feature');
    const exists = await fs.stat(worktreeDir).then(
      (s) => s.isDirectory(),
      () => false,
    );
    expect(exists).toBe(true);
  });

  test('uses existing local branch when available', async () => {
    // Pre-create the branch in the repo
    execFileSync('git', ['branch', 'existing-branch'], {
      cwd: repoDir,
      encoding: 'utf8',
    });

    const result = await runScript(['existing-branch'], repoDir);
    const combined = result.stdout + result.stderr;

    expect(combined).toContain('Using existing local branch: existing-branch');

    const worktreeDir = path.join(tempDir, 'my-project-worktree-existing-branch');
    const exists = await fs.stat(worktreeDir).then(
      (s) => s.isDirectory(),
      () => false,
    );
    expect(exists).toBe(true);
  });

  // -------------------------------------------------------------------------
  // Existing worktree detection
  // -------------------------------------------------------------------------

  test('skips creation when worktree directory already exists', async () => {
    // First run: create the worktree
    await runScript(['test-branch'], repoDir);

    // Second run: should detect existing directory and skip creation
    const result = await runScript(['test-branch'], repoDir);
    const combined = result.stdout + result.stderr;

    expect(combined).toContain('Worktree directory already exists:');
    // Should NOT contain creation messages
    expect(combined).not.toContain('Creating new branch');
    expect(combined).not.toContain('Worktree created at:');
  });

  // -------------------------------------------------------------------------
  // Env file copying
  // -------------------------------------------------------------------------

  test('copies .env files to the worktree', async () => {
    // Create eligible env files in the repo
    await fs.writeFile(path.join(repoDir, '.env'), 'ROOT_VAR=1');
    await fs.writeFile(path.join(repoDir, '.env.local'), 'LOCAL_VAR=2');

    // Create a nested env file (e.g., frontend/.env)
    await fs.mkdir(path.join(repoDir, 'frontend'));
    await fs.writeFile(path.join(repoDir, 'frontend', '.env'), 'FE_VAR=3');

    // Create a .env.staging.local file
    await fs.writeFile(path.join(repoDir, '.env.staging.local'), 'STAGING_VAR=4');

    // Create a Cloudflare Workers .dev.vars file (nested)
    await fs.mkdir(path.join(repoDir, 'cloudflare', 'workers', 'api'), { recursive: true });
    await fs.writeFile(
      path.join(repoDir, 'cloudflare', 'workers', 'api', '.dev.vars'),
      'SECRET_KEY=5',
    );

    // Create an ineligible file that should NOT be copied
    await fs.writeFile(path.join(repoDir, '.env.example'), 'EXAMPLE_ONLY=skip');

    // Add the env files to gitignore so they are not tracked
    await fs.writeFile(
      path.join(repoDir, '.gitignore'),
      '.env\n.env.local\n.env.*.local\n.dev.vars\n',
    );
    execFileSync('git', ['add', '.gitignore'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'add gitignore'], { cwd: repoDir });

    const result = await runScript(['env-branch'], repoDir);
    const combined = result.stdout + result.stderr;

    expect(combined).toContain('Copied: .env');
    expect(combined).toContain('Copied: .env.local');
    expect(combined).toContain('Copied: .env.staging.local');
    expect(combined).toContain('Copied: frontend/.env');
    expect(combined).toContain('Copied: cloudflare/workers/api/.dev.vars');

    // Verify files exist in the worktree
    const worktreeDir = path.join(tempDir, 'my-project-worktree-env-branch');

    const rootEnv = await fs.readFile(path.join(worktreeDir, '.env'), 'utf8');
    expect(rootEnv).toBe('ROOT_VAR=1');

    const localEnv = await fs.readFile(path.join(worktreeDir, '.env.local'), 'utf8');
    expect(localEnv).toBe('LOCAL_VAR=2');

    const stagingEnv = await fs.readFile(path.join(worktreeDir, '.env.staging.local'), 'utf8');
    expect(stagingEnv).toBe('STAGING_VAR=4');

    const frontendEnv = await fs.readFile(path.join(worktreeDir, 'frontend', '.env'), 'utf8');
    expect(frontendEnv).toBe('FE_VAR=3');

    const devVars = await fs.readFile(
      path.join(worktreeDir, 'cloudflare', 'workers', 'api', '.dev.vars'),
      'utf8',
    );
    expect(devVars).toBe('SECRET_KEY=5');

    // .env.example should NOT have been copied
    const exampleExists = await fs.stat(path.join(worktreeDir, '.env.example')).then(
      () => true,
      () => false,
    );
    expect(exampleExists).toBe(false);
  });

  test('reports no env files when none are eligible', async () => {
    // Only create ineligible env files
    await fs.writeFile(path.join(repoDir, '.env.example'), 'EXAMPLE=skip');
    await fs.writeFile(path.join(repoDir, '.env.test'), 'TEST=skip');

    const result = await runScript(['no-env-branch'], repoDir);
    const combined = result.stdout + result.stderr;

    expect(combined).toContain('No .env files found to copy');
  });

  test('copies env files even when worktree already exists', async () => {
    // First run: create worktree (no env files yet)
    await runScript(['env-update-branch'], repoDir);

    // Now add an env file to the repo
    await fs.writeFile(path.join(repoDir, '.env'), 'ADDED_LATER=1');

    // Second run: should skip worktree creation but still copy env files
    const result = await runScript(['env-update-branch'], repoDir);
    const combined = result.stdout + result.stderr;

    expect(combined).toContain('Worktree directory already exists');
    expect(combined).toContain('Copied: .env');

    const worktreeDir = path.join(tempDir, 'my-project-worktree-env-update-branch');
    const envContent = await fs.readFile(path.join(worktreeDir, '.env'), 'utf8');
    expect(envContent).toBe('ADDED_LATER=1');
  });

  // -------------------------------------------------------------------------
  // Error handling
  // -------------------------------------------------------------------------

  test('exits with non-zero code when no branch argument is provided', async () => {
    const error = await runScriptExpectFailure([], repoDir);

    expect(error.code).not.toBe(0);
    const combined = error.stdout + error.stderr;
    expect(combined).toContain('Usage:');
  });

  test('refuses an unknown option instead of taking it as the branch name', async () => {
    const error = await runScriptExpectFailure(['--Push', 'real-branch'], repoDir);

    expect(error.code).not.toBe(0);
    expect(error.stderr).toContain('Unknown option: --Push');
    const entries = await fs.readdir(tempDir);
    expect(entries.filter((entry) => entry.includes('-worktree-'))).toEqual([]);
  });

  test('--help prints usage and exits with code 0', async () => {
    const result = await runScript(['--help'], repoDir);
    const combined = result.stdout + result.stderr;

    expect(combined).toContain('Usage:');
    expect(combined).toContain('--idea');
    // Should not attempt worktree creation
    expect(combined).not.toContain('Creating new branch');
    expect(combined).not.toContain('Worktree created at');
  });

  test('-h prints usage and exits with code 0', async () => {
    const result = await runScript(['-h'], repoDir);
    const combined = result.stdout + result.stderr;

    expect(combined).toContain('Usage:');
  });

  // -------------------------------------------------------------------------
  // --idea flag behavior
  // -------------------------------------------------------------------------

  test('does not invoke IDE when --idea flag is absent', async () => {
    const result = await runScript(['no-idea-branch'], repoDir);
    const combined = result.stdout + result.stderr;

    // Should print the worktree path instead of opening IDE
    expect(combined).toContain('Worktree path:');
    expect(combined).not.toContain('Opening in IntelliJ IDEA');
  });

  test('parses --idea flag alongside branch name', async () => {
    // Create a fake `idea` stub so the test never launches the real IDE.
    // The stub is placed on PATH ahead of everything else.
    const fakeIdeaBin = path.join(tempDir, 'fake-idea-bin');
    await fs.mkdir(fakeIdeaBin);
    const fakeIdeaPath = path.join(fakeIdeaBin, 'idea');
    await fs.writeFile(fakeIdeaPath, '#!/bin/sh\necho "FAKE_IDEA_LAUNCHED"\n');
    await fs.chmod(fakeIdeaPath, fsConstants.S_IRWXU);

    const envWithFakeIdea = {
      ...process.env,
      PATH: `${fakeIdeaBin}${path.delimiter}${process.env['PATH'] ?? ''}`,
    };

    const result = await runScript(['--idea', 'flag-branch'], repoDir, envWithFakeIdea);
    const combined = result.stdout + result.stderr;

    // Worktree should be created before IDE launch is attempted
    expect(combined).toContain('Creating new branch: flag-branch');
    // The IDE launch message proves --idea was parsed and the code path was reached
    expect(combined).toContain('Opening in IntelliJ IDEA');
    // Should NOT contain the fallback path-only message (which is shown when --idea is absent)
    expect(combined).not.toContain('Worktree path:');
  });
});
