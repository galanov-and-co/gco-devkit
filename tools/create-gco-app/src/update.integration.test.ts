/**
 * Integration tests for updateScaffold().
 *
 * Each test initializes a git repo in a temp directory, writes a fixture
 * project manifest, then calls updateScaffold() and asserts the expected
 * outcomes.
 */

import { mkdir, rm, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, it, expect, afterEach } from 'vitest';
import { updateScaffold } from './update.js';
import packageJson from '../package.json' with { type: 'json' };

const execFileAsync = promisify(execFile);

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath: string): Promise<unknown> {
  const content = await readFile(filePath, 'utf-8');
  return JSON.parse(content);
}

function makeTempDir(): string {
  return path.join(
    tmpdir(),
    `cga-update-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
}

/**
 * Initialize a git repository with a test user config.
 */
async function initGitRepo(dir: string): Promise<void> {
  await execFileAsync('git', ['init'], { cwd: dir });
  await execFileAsync('git', ['config', 'user.email', 'test@test.com'], { cwd: dir });
  await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: dir });
}

/**
 * Stage and commit all files in the repo.
 */
async function commitAll(dir: string, message: string): Promise<void> {
  await execFileAsync('git', ['add', '-A'], { cwd: dir });
  await execFileAsync('git', ['commit', '-m', message], { cwd: dir });
}

/**
 * Return the current branch name in the repo.
 */
async function currentBranch(dir: string): Promise<string> {
  const { stdout } = await execFileAsync('git', ['branch', '--show-current'], { cwd: dir });
  return stdout.trim();
}

/**
 * Return all branch names in the repo.
 */
async function listBranches(dir: string): Promise<string[]> {
  const { stdout } = await execFileAsync('git', ['branch', '--list'], { cwd: dir });
  return stdout
    .split('\n')
    .map((line) => line.replace(/^\*?\s+/, '').trim())
    .filter((line) => line.length > 0);
}

/** Minimal fixture package.json with an older scaffold version */
function makeFixturePackageJson(scaffoldVersion: string): Record<string, unknown> {
  return {
    name: 'test-project',
    version: '0.0.1',
    private: true,
    'gco-scaffold': {
      version: scaffoldVersion,
      org: 'test-org',
      domain: 'test.example.com',
      components: [
        {
          type: 'frontend',
          name: 'main',
          path: 'frontend/main',
        },
      ],
    },
  };
}

/**
 * Write a fixture project to tmpDir with the given scaffold version.
 * Creates the minimum files needed for the update to run.
 */
async function writeFixtureProject(tmpDir: string, scaffoldVersion: string): Promise<void> {
  await mkdir(tmpDir, { recursive: true });

  // Write root package.json with gco-scaffold manifest
  await writeFile(
    path.join(tmpDir, 'package.json'),
    JSON.stringify(makeFixturePackageJson(scaffoldVersion), null, 2) + '\n',
    'utf-8',
  );

  // Write a minimal frontend component directory (needed for template rendering)
  const frontendDir = path.join(tmpDir, 'frontend', 'main');
  await mkdir(frontendDir, { recursive: true });
  await writeFile(
    path.join(frontendDir, 'package.json'),
    JSON.stringify({ name: 'test-project-main', version: '0.0.1' }, null, 2) + '\n',
    'utf-8',
  );

  // Minimal .github dir
  await mkdir(path.join(tmpDir, '.github', 'workflows'), { recursive: true });
}

// Track temp dirs for cleanup
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

// ─── 1. Update with older version ────────────────────────────────────────────

describe('updateScaffold — update with older version', () => {
  it('creates the gco-update/<version> branch', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, '0.0.0');
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    const result = await updateScaffold({ cwd: tmpDir });

    const branch = await currentBranch(tmpDir);
    expect(branch).toBe(`gco-update/${packageJson.version}`);
    expect(result.branch).toBe(`gco-update/${packageJson.version}`);
  });

  it('updates gco-scaffold.version in package.json to generator version', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, '0.0.0');
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    await updateScaffold({ cwd: tmpDir });

    const pkg = await readJson(path.join(tmpDir, 'package.json')) as Record<string, unknown>;
    const scaffold = pkg['gco-scaffold'] as Record<string, unknown>;
    expect(scaffold['version']).toBe(packageJson.version);
  });

  it('regenerates at least one managed file', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, '0.0.0');
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    const result = await updateScaffold({ cwd: tmpDir });

    expect(result.filesRegenerated.length).toBeGreaterThan(0);
  });

  it('creates a git commit on the new branch', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, '0.0.0');
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    await updateScaffold({ cwd: tmpDir });

    // There should be at least 2 commits (initial + update)
    const { stdout } = await execFileAsync(
      'git',
      ['log', '--oneline'],
      { cwd: tmpDir },
    );
    const commits = stdout.trim().split('\n').filter((l) => l.length > 0);
    expect(commits.length).toBeGreaterThanOrEqual(2);

    // Most recent commit message should reference the update
    expect(commits[0]).toContain(`create-gco-app@${packageJson.version}`);
  });

  it('returns correct previousVersion and generatorVersion', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, '0.0.0');
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    const result = await updateScaffold({ cwd: tmpDir });

    expect(result.previousVersion).toBe('0.0.0');
    expect(result.generatorVersion).toBe(packageJson.version);
  });
});

// ─── 2. No-op when versions match ────────────────────────────────────────────

describe('updateScaffold — no-op when versions match', () => {
  it('returns empty filesRegenerated and empty branch', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    // Use current generator version in fixture
    await writeFixtureProject(tmpDir, packageJson.version);
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    const result = await updateScaffold({ cwd: tmpDir });

    expect(result.filesRegenerated).toHaveLength(0);
    expect(result.branch).toBe('');
  });

  it('does not create a gco-update/ branch', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, packageJson.version);
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    await updateScaffold({ cwd: tmpDir });

    const branches = await listBranches(tmpDir);
    expect(branches.every((b) => !b.startsWith('gco-update/'))).toBe(true);
  });

  it('does not create any additional commits', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, packageJson.version);
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    await updateScaffold({ cwd: tmpDir });

    const { stdout } = await execFileAsync('git', ['log', '--oneline'], { cwd: tmpDir });
    const commits = stdout.trim().split('\n').filter((l) => l.length > 0);
    expect(commits).toHaveLength(1);
  });
});

// ─── 3. Dirty tree abort ──────────────────────────────────────────────────────

describe('updateScaffold — dirty tree abort', () => {
  it('throws "Working tree is dirty" when there are uncommitted changes', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, '0.0.0');
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    // Write an unstaged file to make the tree dirty
    await writeFile(
      path.join(tmpDir, 'dirty-file.txt'),
      'uncommitted change',
      'utf-8',
    );

    await expect(updateScaffold({ cwd: tmpDir })).rejects.toThrow(
      'Working tree is dirty',
    );
  });

  it('does not create a branch when aborting on dirty tree', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, '0.0.0');
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    await writeFile(path.join(tmpDir, 'dirty-file.txt'), 'dirty', 'utf-8');

    try {
      await updateScaffold({ cwd: tmpDir });
    } catch {
      // expected
    }

    const branches = await listBranches(tmpDir);
    expect(branches.every((b) => !b.startsWith('gco-update/'))).toBe(true);
  });
});

// ─── 4. Developer-owned files preserved ──────────────────────────────────────

describe('updateScaffold — developer-owned files preserved', () => {
  it('does not modify developer-owned files during update', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, '0.0.0');
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    // Write a developer-owned file (not in managedFiles spec)
    const devFilePath = path.join(tmpDir, 'frontend', 'main', 'src', 'pages', 'about.astro');
    await mkdir(path.dirname(devFilePath), { recursive: true });
    await writeFile(devFilePath, '---\n// Developer-owned page\n---\n<h1>About</h1>', 'utf-8');

    // Stage and commit the developer file before update
    await execFileAsync('git', ['add', '-A'], { cwd: tmpDir });
    await execFileAsync('git', ['commit', '-m', 'add developer page'], { cwd: tmpDir });

    await updateScaffold({ cwd: tmpDir });

    // File must still exist after update
    expect(await fileExists(devFilePath)).toBe(true);

    // Content must be unchanged
    const content = await readFile(devFilePath, 'utf-8');
    expect(content).toContain('Developer-owned page');
  });

  it('filesRegenerated does not include the developer-owned file', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, '0.0.0');
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    const devFilePath = path.join(tmpDir, 'frontend', 'main', 'src', 'pages', 'about.astro');
    await mkdir(path.dirname(devFilePath), { recursive: true });
    await writeFile(devFilePath, '---\n---\n<h1>About</h1>', 'utf-8');
    await execFileAsync('git', ['add', '-A'], { cwd: tmpDir });
    await execFileAsync('git', ['commit', '-m', 'add developer page'], { cwd: tmpDir });

    const result = await updateScaffold({ cwd: tmpDir });

    // None of the regenerated files should be the developer-owned page
    const regeneratedRelative = result.filesRegenerated.map((f) =>
      f.replace(/\\/g, '/'),
    );
    expect(regeneratedRelative).not.toContain('frontend/main/src/pages/about.astro');
  });
});

// ─── 5. e2e directory regeneration ───────────────────────────────────────────

describe('updateScaffold — e2e managed files', () => {
  it('regenerates e2e files when e2e/ directory exists', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, '0.0.0');

    // Create e2e/ directory with a placeholder file so it exists
    const e2eDir = path.join(tmpDir, 'e2e');
    await mkdir(e2eDir, { recursive: true });
    await writeFile(
      path.join(e2eDir, 'package.json'),
      JSON.stringify({ name: 'e2e', version: '0.0.1' }, null, 2) + '\n',
      'utf-8',
    );

    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    const result = await updateScaffold({ cwd: tmpDir });

    const e2eFiles = result.filesRegenerated.filter((f) =>
      f.replace(/\\/g, '/').startsWith('e2e/'),
    );
    expect(e2eFiles.length).toBeGreaterThan(0);
  });

  it('does not regenerate e2e files when e2e/ directory is absent', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await writeFixtureProject(tmpDir, '0.0.0');
    await initGitRepo(tmpDir);
    await commitAll(tmpDir, 'initial');

    const result = await updateScaffold({ cwd: tmpDir });

    const e2eFiles = result.filesRegenerated.filter((f) =>
      f.replace(/\\/g, '/').startsWith('e2e/'),
    );
    expect(e2eFiles).toHaveLength(0);
  });
});

// ─── 6. Error: no manifest ────────────────────────────────────────────────────

describe('updateScaffold — error handling', () => {
  it('throws when no gco-scaffold manifest is found', async () => {
    const tmpDir = makeTempDir();
    tempDirs.push(tmpDir);

    await mkdir(tmpDir, { recursive: true });
    await writeFile(
      path.join(tmpDir, 'package.json'),
      JSON.stringify({ name: 'no-scaffold' }),
      'utf-8',
    );

    await expect(updateScaffold({ cwd: tmpDir })).rejects.toThrow();
  });
});
