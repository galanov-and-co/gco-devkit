/**
 * E2E tests for the create-gco-app CLI binary.
 *
 * These tests invoke the real dist/index.js binary via child_process and assert
 * on the resulting file tree and config file contents — mimicking `npx create-gco-app`.
 *
 * Prerequisites: run `pnpm build` before executing these tests.
 */

import { mkdir, rm, readFile, stat, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

const execFileAsync = promisify(execFile);

// ─── Constants ────────────────────────────────────────────────────────────────

const DIST_PATH = path.join(import.meta.dirname, '../dist/index.js');

// ─── Test harness ─────────────────────────────────────────────────────────────

interface CliResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

interface RunCliOptions {
  /** Working directory for the CLI process */
  cwd?: string;
  /** Timeout in milliseconds */
  timeout?: number;
}

/**
 * Run the create-gco-app CLI binary with the given arguments.
 * Returns stdout, stderr, and exit code.
 * Never throws on non-zero exit — callers assert on exitCode.
 */
async function runCLI(args: string[], opts: RunCliOptions = {}): Promise<CliResult> {
  const { cwd = tmpdir(), timeout = 60_000 } = opts;

  return new Promise((resolve) => {
    let resolvedExitCode: number | null = null;

    const child = execFile(
      'node',
      [DIST_PATH, ...args],
      { cwd, timeout },
      (error, stdout, stderr) => {
        // Prefer the exit code captured from 'close', fall back to error.code
        const exitCodeFromError = typeof (error as { code?: unknown })?.code === 'number'
          ? (error as { code: number }).code
          : error != null ? 1 : 0;
        const exitCode = resolvedExitCode ?? exitCodeFromError;
        resolve({ stdout, stderr, exitCode });
      },
    );

    child.on('close', (code) => {
      resolvedExitCode = code ?? 1;
    });
  });
}

// ─── File helpers ─────────────────────────────────────────────────────────────

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function dirExists(dirPath: string): Promise<boolean> {
  try {
    const s = await stat(dirPath);
    return s.isDirectory();
  } catch {
    return false;
  }
}

async function readJson(filePath: string): Promise<unknown> {
  const content = await readFile(filePath, 'utf-8');
  return JSON.parse(content);
}

async function readText(filePath: string): Promise<string> {
  return readFile(filePath, 'utf-8');
}

async function isDirEmpty(dirPath: string): Promise<boolean> {
  try {
    const entries = await readdir(dirPath);
    return entries.length === 0;
  } catch {
    return true;
  }
}

// ─── Git helpers ──────────────────────────────────────────────────────────────

async function initGitRepo(dir: string): Promise<void> {
  await execFileAsync('git', ['init'], { cwd: dir });
  await execFileAsync('git', ['config', 'user.email', 'test@test.com'], { cwd: dir });
  await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: dir });
}

async function commitAll(dir: string, message: string): Promise<void> {
  await execFileAsync('git', ['add', '-A'], { cwd: dir });
  await execFileAsync('git', ['commit', '--no-verify', '-m', message], { cwd: dir });
}

async function listBranches(dir: string): Promise<string[]> {
  const { stdout } = await execFileAsync('git', ['branch', '--list'], { cwd: dir });
  return stdout
    .split('\n')
    .map((line) => line.replace(/^\*?\s+/, '').trim())
    .filter((line) => line.length > 0);
}

// ─── Temp dir management ──────────────────────────────────────────────────────

let tmpDir: string;

function makeTmpDir(): string {
  return path.join(
    tmpdir(),
    `cga-e2e-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
}

beforeEach(async () => {
  tmpDir = makeTmpDir();
  await mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

// ─── 6.2 create smoke test (all component types) ─────────────────────────────

describe('6.2 create — all component types smoke test', () => {
  it('creates the full project file tree with all components', async () => {
    const result = await runCLI(
      [
        'create', 'my-test',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--frontend', 'main',
        '--worker', 'api',
        '--backend', 'svc',
        '--d1', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );

    expect(result.exitCode, `stderr: ${result.stderr}`).toBe(0);

    const projectDir = path.join(tmpDir, 'my-test');

    // Root project files
    expect(await fileExists(path.join(projectDir, 'package.json')), 'package.json').toBe(true);
    expect(await fileExists(path.join(projectDir, '.npmrc')), '.npmrc').toBe(true);
    expect(await fileExists(path.join(projectDir, 'pnpm-workspace.yaml')), 'pnpm-workspace.yaml').toBe(true);
    expect(await fileExists(path.join(projectDir, '.github', 'workflows', 'release.yml')), 'release.yml').toBe(true);

    // Component directories
    expect(await fileExists(path.join(projectDir, 'frontend', 'main', 'package.json')), 'frontend/main/package.json').toBe(true);
    expect(await fileExists(path.join(projectDir, 'cloudflare', 'workers', 'api', 'package.json')), 'cloudflare/workers/api/package.json').toBe(true);
    expect(await fileExists(path.join(projectDir, 'backend', 'svc', 'go.mod')), 'backend/svc/go.mod').toBe(true);
    expect(await fileExists(path.join(projectDir, 'cloudflare', 'd1', 'main', 'package.json')), 'cloudflare/d1/main/package.json').toBe(true);
    expect(await fileExists(path.join(projectDir, 'e2e', 'package.json')), 'e2e/package.json').toBe(true);

    // package.json has gco-scaffold field
    const pkg = await readJson(path.join(projectDir, 'package.json')) as Record<string, unknown>;
    expect(pkg['gco-scaffold']).toBeDefined();
    const scaffold = pkg['gco-scaffold'] as Record<string, unknown>;
    expect(scaffold['org']).toBe('test-org');
    expect(scaffold['domain']).toBe('test.dev');
  });
});

// ─── 6.3 create minimal (frontend only) ──────────────────────────────────────

describe('6.3 create — frontend-only minimal project', () => {
  it('creates frontend and e2e, omits backend and cloudflare', async () => {
    const result = await runCLI(
      [
        'create', 'my-frontend',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--frontend', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );

    expect(result.exitCode, `stderr: ${result.stderr}`).toBe(0);

    const projectDir = path.join(tmpDir, 'my-frontend');

    // Present
    expect(await dirExists(path.join(projectDir, 'frontend', 'main')), 'frontend/main').toBe(true);
    expect(await dirExists(path.join(projectDir, 'e2e')), 'e2e').toBe(true);

    // Absent
    expect(await dirExists(path.join(projectDir, 'backend')), 'backend should not exist').toBe(false);
    expect(await dirExists(path.join(projectDir, 'cloudflare')), 'cloudflare should not exist').toBe(false);
    expect(await fileExists(path.join(projectDir, 'compose.server.yaml')), 'compose.server.yaml should not exist').toBe(false);
    expect(await fileExists(path.join(projectDir, '.github', 'workflows', 'go-deploy.yml')), 'go-deploy.yml should not exist').toBe(false);
  });

  it('does not create compose.cloudflare.yaml for frontend-only', async () => {
    const { exitCode, stderr } = await runCLI(
      [
        'create', 'fe-only',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--frontend', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );
    expect(exitCode, `stderr: ${stderr}`).toBe(0);

    const projectDir = path.join(tmpDir, 'fe-only');
    expect(await fileExists(path.join(projectDir, 'compose.cloudflare.yaml'))).toBe(false);
  });
});

// ─── 6.4 create install test ──────────────────────────────────────────────────
// Requires CI environment with NODE_AUTH_TOKEN set for @galanov-and-co/* packages.

const isCI = Boolean(process.env['CI']);

describe('6.4 create — pnpm install succeeds', () => {
  const testFn = isCI ? it : it.skip;

  testFn('runs pnpm install and produces node_modules/', async () => {
    // Frontend-only for speed — avoids Go dependency resolution
    const result = await runCLI(
      [
        'create', 'install-test',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--frontend', 'main',
        '--no-git',
      ],
      { cwd: tmpDir, timeout: 180_000 },
    );

    expect(result.exitCode, `stderr: ${result.stderr}\nstdout: ${result.stdout}`).toBe(0);

    const projectDir = path.join(tmpDir, 'install-test');
    expect(await dirExists(path.join(projectDir, 'node_modules')), 'node_modules should exist').toBe(true);
    expect(await isDirEmpty(path.join(projectDir, 'node_modules'))).toBe(false);
  }, 180_000);
});

// ─── 6.5 create typecheck test ────────────────────────────────────────────────
// Requires CI environment with NODE_AUTH_TOKEN set for @galanov-and-co/* packages.

describe('6.5 create — pnpm typecheck passes in generated project', () => {
  const testFn = isCI ? it : it.skip;

  testFn('tsc --noEmit passes across all workspaces', async () => {
    // Create and install first
    const createResult = await runCLI(
      [
        'create', 'typecheck-test',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--frontend', 'main',
        '--no-git',
      ],
      { cwd: tmpDir, timeout: 180_000 },
    );

    expect(createResult.exitCode, `create failed: ${createResult.stderr}`).toBe(0);

    const projectDir = path.join(tmpDir, 'typecheck-test');

    // Run tsc across all workspaces
    const tscResult = await new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
      execFile(
        'pnpm',
        ['-r', 'exec', 'tsc', '--noEmit'],
        { cwd: projectDir, timeout: 180_000 },
        (error, stdout, stderr) => {
          const exitCode = error
            ? ((error as NodeJS.ErrnoException & { code?: number }).code ?? 1)
            : 0;
          resolve({ exitCode, stdout, stderr });
        },
      );
    });

    expect(tscResult.exitCode, `tsc failed:\nstdout: ${tscResult.stdout}\nstderr: ${tscResult.stderr}`).toBe(0);
  }, 300_000);
});

// ─── 6.6 add test ─────────────────────────────────────────────────────────────

describe('6.6 add — worker to existing project', () => {
  it('adds worker component and updates config files', async () => {
    // Step 1: create minimal project
    const createResult = await runCLI(
      [
        'create', 'my-project',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--frontend', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );
    expect(createResult.exitCode, `create failed: ${createResult.stderr}`).toBe(0);

    const projectDir = path.join(tmpDir, 'my-project');

    // Step 2: add worker
    const addResult = await runCLI(
      ['add', 'worker', 'notifications'],
      { cwd: projectDir },
    );

    expect(addResult.exitCode, `add failed: ${addResult.stderr}`).toBe(0);

    // Assertions
    expect(await dirExists(path.join(projectDir, 'cloudflare', 'workers', 'notifications')), 'worker dir').toBe(true);

    const wsContent = await readText(path.join(projectDir, 'pnpm-workspace.yaml'));
    expect(wsContent).toContain('cloudflare/workers/*');

    expect(await fileExists(path.join(projectDir, 'compose.cloudflare.yaml')), 'compose.cloudflare.yaml').toBe(true);
    expect(await fileExists(path.join(projectDir, '.github', 'workflows', 'workers-ci.yml')), 'workers-ci.yml').toBe(true);

    // release-please-config.json contains the worker component path
    expect(await fileExists(path.join(projectDir, '.github', 'release-please-config.json')), 'release-please-config.json').toBe(true);
    const releasePleaseConfig = await readJson(path.join(projectDir, '.github', 'release-please-config.json')) as Record<string, unknown>;
    const packages = releasePleaseConfig['packages'] as Record<string, unknown>;
    expect(packages['cloudflare/workers/notifications'], 'notifications worker in release-please-config').toBeDefined();

    // Renovate root config exists; component additions do not need path-specific dependency config.
    expect(await fileExists(path.join(projectDir, 'renovate.json')), 'renovate.json').toBe(true);
    expect(await fileExists(path.join(projectDir, '.github', 'dependabot.yml')), 'dependabot.yml').toBe(false);

    // lefthook.yml exists and contains worker hooks
    expect(await fileExists(path.join(projectDir, 'lefthook.yml')), 'lefthook.yml').toBe(true);
    const lefthookContent = await readText(path.join(projectDir, 'lefthook.yml'));
    expect(lefthookContent).toContain('notifications-format');
  });
});

// ─── 6.7 add duplicate test ───────────────────────────────────────────────────

describe('6.7 add — duplicate component fails', () => {
  it('exits with non-zero code when adding same worker twice', async () => {
    // Create project
    await runCLI(
      [
        'create', 'dup-project',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--frontend', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );

    const projectDir = path.join(tmpDir, 'dup-project');

    // First add succeeds
    const firstAdd = await runCLI(['add', 'worker', 'api'], { cwd: projectDir });
    expect(firstAdd.exitCode, `first add failed: ${firstAdd.stderr}`).toBe(0);

    // Second add of same component fails
    const secondAdd = await runCLI(['add', 'worker', 'api'], { cwd: projectDir });
    expect(secondAdd.exitCode).not.toBe(0);
    expect(secondAdd.stderr.toLowerCase()).toMatch(/already exists/i);
  });
});

// ─── 6.8 add multi-component test ────────────────────────────────────────────

describe('6.8 add — multiple components accumulate in config', () => {
  it('adds frontend admin + backend payments, both appear in workspace and manifest', async () => {
    // Create minimal project
    await runCLI(
      [
        'create', 'multi-project',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--frontend', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );

    const projectDir = path.join(tmpDir, 'multi-project');

    // Add frontend admin
    const addFe = await runCLI(['add', 'frontend', 'admin'], { cwd: projectDir });
    expect(addFe.exitCode, `add frontend admin failed: ${addFe.stderr}`).toBe(0);

    // Add backend payments
    const addBe = await runCLI(['add', 'backend', 'payments'], { cwd: projectDir });
    expect(addBe.exitCode, `add backend payments failed: ${addBe.stderr}`).toBe(0);

    // Both component directories exist
    expect(await dirExists(path.join(projectDir, 'frontend', 'admin')), 'frontend/admin').toBe(true);
    expect(await dirExists(path.join(projectDir, 'backend', 'payments')), 'backend/payments').toBe(true);

    // pnpm-workspace.yaml contains frontend glob (already had it from initial project)
    const wsContent = await readText(path.join(projectDir, 'pnpm-workspace.yaml'));
    expect(wsContent).toContain('frontend/*');

    // Manifest has all three frontend components + backend
    const pkg = await readJson(path.join(projectDir, 'package.json')) as Record<string, unknown>;
    const scaffold = pkg['gco-scaffold'] as Record<string, unknown>;
    const components = scaffold['components'] as { type: string; name: string }[];

    const frontendNames = components.filter((c) => c.type === 'frontend').map((c) => c.name);
    const backendNames = components.filter((c) => c.type === 'backend').map((c) => c.name);
    expect(frontendNames).toContain('main');
    expect(frontendNames).toContain('admin');
    expect(backendNames).toContain('payments');
  });
});

// ─── 6.9 update test ──────────────────────────────────────────────────────────

describe('6.9 update — regenerates managed files on version bump', () => {
  it('creates gco-update/<version> branch and updates manifest version', async () => {
    // Step 1: create project
    await runCLI(
      [
        'create', 'update-project',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--frontend', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );

    const projectDir = path.join(tmpDir, 'update-project');

    // Step 2: patch gco-scaffold.version to 0.0.0
    const pkgPath = path.join(projectDir, 'package.json');
    const pkg = await readJson(pkgPath) as Record<string, unknown>;
    const scaffold = pkg['gco-scaffold'] as Record<string, unknown>;
    scaffold['version'] = '0.0.0';
    await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');

    // Step 3: initialize git and commit
    await initGitRepo(projectDir);
    await commitAll(projectDir, 'initial');

    // Step 3b: write a developer-owned file outside the managed-files spec
    const customHandlerPath = path.join(projectDir, 'frontend', 'main', 'src', 'custom-handler.ts');
    const customHandlerContent = '// developer-owned custom handler\nexport function customHandler() {}\n';
    await writeFile(customHandlerPath, customHandlerContent, 'utf-8');
    await commitAll(projectDir, 'add custom handler');

    // Step 4: run update
    const updateResult = await runCLI(['update'], { cwd: projectDir });

    expect(updateResult.exitCode, `update failed:\nstdout: ${updateResult.stdout}\nstderr: ${updateResult.stderr}`).toBe(0);

    // Step 5: assert new branch exists
    const branches = await listBranches(projectDir);
    const updateBranch = branches.find((b) => b.startsWith('gco-update/'));
    expect(updateBranch, `expected gco-update/* branch, got: ${branches.join(', ')}`).toBeDefined();

    // Step 6: assert manifest version was updated
    const updatedPkg = await readJson(pkgPath) as Record<string, unknown>;
    const updatedScaffold = updatedPkg['gco-scaffold'] as Record<string, unknown>;
    expect(updatedScaffold['version']).not.toBe('0.0.0');

    // Step 7: assert developer file was preserved and not overwritten
    expect(await fileExists(customHandlerPath), 'developer-owned custom-handler.ts should survive update').toBe(true);
    const preservedContent = await readText(customHandlerPath);
    expect(preservedContent, 'custom-handler.ts content should be unchanged').toBe(customHandlerContent);

    // Step 8: assert developer file is NOT in the regenerated files list
    expect(updateResult.stdout).not.toContain('custom-handler.ts');
  }, 60_000);
});

// ─── 6.10 update no-op test ──────────────────────────────────────────────────

describe('6.10 update — no-op when version matches', () => {
  it('prints "Already at version" and creates no branch', async () => {
    // Create project (version will match current generator version)
    await runCLI(
      [
        'create', 'noop-project',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--frontend', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );

    const projectDir = path.join(tmpDir, 'noop-project');

    // Initialize git and commit (version already matches)
    await initGitRepo(projectDir);
    await commitAll(projectDir, 'initial');

    const branchesBefore = await listBranches(projectDir);

    const updateResult = await runCLI(['update'], { cwd: projectDir });

    // Should exit 0
    expect(updateResult.exitCode, `stderr: ${updateResult.stderr}`).toBe(0);

    // No new branch created
    const branchesAfter = await listBranches(projectDir);
    expect(branchesAfter.filter((b) => b.startsWith('gco-update/'))).toHaveLength(0);
    expect(branchesAfter.length).toBe(branchesBefore.length);

    // Should mention "Already at version"
    expect(updateResult.stdout).toMatch(/already at version/i);
  }, 60_000);
});

// ─── 6.11 update dirty-tree test ─────────────────────────────────────────────

describe('6.11 update — aborts on dirty working tree', () => {
  it('exits with non-zero and mentions dirty/working tree', async () => {
    // Create project with downgraded version so update would run
    await runCLI(
      [
        'create', 'dirty-project',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--frontend', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );

    const projectDir = path.join(tmpDir, 'dirty-project');

    // Patch version to 0.0.0 so update wants to run
    const pkgPath = path.join(projectDir, 'package.json');
    const pkg = await readJson(pkgPath) as Record<string, unknown>;
    const scaffold = pkg['gco-scaffold'] as Record<string, unknown>;
    scaffold['version'] = '0.0.0';
    await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');

    // Initialize git and commit
    await initGitRepo(projectDir);
    await commitAll(projectDir, 'initial');

    // Write uncommitted file to make tree dirty
    await writeFile(
      path.join(projectDir, 'dirty-file.txt'),
      'uncommitted change',
      'utf-8',
    );

    // Run update
    const updateResult = await runCLI(['update'], { cwd: projectDir });

    expect(updateResult.exitCode).not.toBe(0);
    expect(updateResult.stderr).toMatch(/dirty|working tree/i);
  }, 60_000);
});

// ─── 6.12 config validity test ────────────────────────────────────────────────

describe('6.12 config validity — all generated YAML/JSON files parse cleanly', () => {
  it('all config files in a full project are syntactically valid', async () => {
    const result = await runCLI(
      [
        'create', 'config-validity',
        '--org', 'test-org',
        '--domain', 'test.dev',
        '--frontend', 'main',
        '--worker', 'api',
        '--backend', 'svc',
        '--d1', 'main',
        '--no-install', '--no-git',
      ],
      { cwd: tmpDir },
    );

    expect(result.exitCode, `create failed: ${result.stderr}`).toBe(0);

    const projectDir = path.join(tmpDir, 'config-validity');

    // YAML files — must parse without throwing
    const yamlFiles = [
      'pnpm-workspace.yaml',
      'compose.yaml',
      'compose.server.yaml',
      'compose.cloudflare.yaml',
      'lefthook.yml',
      '.github/workflows/renovate.yml',
      // Root workflow files
      '.github/workflows/release.yml',
      '.github/workflows/go-deploy.yml',
      '.github/workflows/workers-deploy.yml',
      // Component workflow files (all component types present in 6.12)
      '.github/workflows/workers-ci.yml',
      '.github/workflows/backend-ci.yml',
      '.github/workflows/fe-ci.yml',
    ];

    for (const yamlFile of yamlFiles) {
      const filePath = path.join(projectDir, yamlFile);
      const content = await readText(filePath);
      let parsed: unknown;
      expect(() => {
        parsed = parseYaml(content);
      }, `${yamlFile} is not valid YAML`).not.toThrow();
      expect(parsed, `${yamlFile} parsed to null/undefined`).not.toBeNull();
    }

    // JSON files — must parse without throwing
    const jsonFiles = [
      'package.json',
      'renovate.json',
      '.github/release-please-config.json',
      '.release-please-manifest.json',
    ];

    for (const jsonFile of jsonFiles) {
      const filePath = path.join(projectDir, jsonFile);
      const content = await readText(filePath);
      let parsed: unknown;
      expect(() => {
        parsed = JSON.parse(content);
      }, `${jsonFile} is not valid JSON`).not.toThrow();
      expect(parsed, `${jsonFile} parsed to null/undefined`).not.toBeNull();
    }
  });
});
