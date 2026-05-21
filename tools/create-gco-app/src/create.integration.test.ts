/**
 * Integration tests for createProject().
 *
 * Each test calls createProject() with install: false and git: false, then
 * asserts the expected project structure and config file contents.
 */

import { mkdir, rm, readFile, stat, lstat, readlink } from 'node:fs/promises';
import { parse as parseYaml } from 'yaml';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, afterEach } from 'vitest';
import { createProject } from './create.js';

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

function makeTargetDir(): string {
  return path.join(
    tmpdir(),
    `cga-create-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
}

// Track all temp dirs created so afterEach can clean them up even if assigned mid-test
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

// ─── 1. Full create test (all component types) ───────────────────────────────

describe('createProject — full create (all component types)', () => {
  it('creates the target directory, package.json, and .gco.spec.json', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { frontend: ['main'], worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    expect(await dirExists(targetDir)).toBe(true);

    const pkg = await readJson(path.join(targetDir, 'package.json')) as Record<string, unknown>;
    expect(pkg['name']).toBe('my-product');
    expect(pkg['version']).toBe('0.0.1');
    expect(pkg['private']).toBe(true);
    expect(pkg['gco-scaffold']).toBeUndefined();

    const spec = await readJson(path.join(targetDir, '.gco.spec.json')) as Record<string, unknown>;
    expect(spec['org']).toBe('test-org');
    expect(spec['domain']).toBe('my-product.dev');
    expect(Array.isArray(spec['components'])).toBe(true);
  });

  it('creates root config files', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { frontend: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    const rootFiles = [
      '.npmrc',
      '.gitignore',
      'commitlint.config.js',
      'lefthook.yml',
      'pnpm-workspace.yaml',
      'compose.yaml',
      'renovate.json',
      'AGENTS.md',
      'CLAUDE.md',
    ];

    for (const f of rootFiles) {
      expect(await fileExists(path.join(targetDir, f)), `missing: ${f}`).toBe(true);
    }

    const renovateConfig = await readJson(path.join(targetDir, 'renovate.json')) as Record<string, unknown>;
    expect(renovateConfig['extends']).toEqual([
      'local>galanov-and-co/gco-devkit//configs/renovate/default',
    ]);
  });

  it('creates CLAUDE.md as a symlink to AGENTS.md and omits GEMINI.md', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const claudePath = path.join(targetDir, 'CLAUDE.md');
    const claudeStats = await lstat(claudePath);

    expect(claudeStats.isSymbolicLink()).toBe(true);
    expect(await readlink(claudePath)).toBe('AGENTS.md');
    expect(await fileExists(path.join(targetDir, 'GEMINI.md'))).toBe(false);
  });

  it('creates .github/workflows/ with root workflow files', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const workflowsDir = path.join(targetDir, '.github', 'workflows');
    expect(await dirExists(workflowsDir)).toBe(true);

    // check-overrides.yml is a non-parameterized workflow that must exist
    expect(
      await fileExists(path.join(workflowsDir, 'check-overrides.yml')),
    ).toBe(true);
    expect(
      await fileExists(path.join(workflowsDir, 'renovate.yml')),
    ).toBe(true);

    const renovateWorkflow = await readText(path.join(workflowsDir, 'renovate.yml'));
    expect(renovateWorkflow).toContain('RENOVATE_REPOSITORIES');
    expect(renovateWorkflow).toContain('${{ github.repository }}');
    expect(renovateWorkflow).toContain("if: github.event_name == 'workflow_dispatch'");
    expect(renovateWorkflow).toContain('RENOVATE_FORCE={"schedule": null}');
    expect(renovateWorkflow).toContain('RENOVATE_REPORT_TYPE: logging');
  });

  it('creates type-qualified component workflow files', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: {
        frontend: ['main'],
        worker: ['api'],
        go: ['svc'],
      },
      databases: {},
      install: false,
      git: false,
    });

    const workflowsDir = path.join(targetDir, '.github', 'workflows');
    const expected = [
      'frontend-main-ci.yml',
      'frontend-main-deploy-staging.yml',
      'frontend-main-deploy-production.yml',
      'frontend-main-generate-vrt-baselines.yml',
      'frontend-main-psi.yml',
      'worker-api-ci.yml',
      'worker-deploy.yml',
      'go-svc-ci.yml',
      'go-deploy.yml',
      'openapi-ci.yml',
      'e2e-ci.yml',
    ];

    for (const fileName of expected) {
      expect(
        await fileExists(path.join(workflowsDir, fileName)),
        `missing: ${fileName}`,
      ).toBe(true);
    }
  });

  it('always creates the e2e/ directory at the project root', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    expect(await dirExists(path.join(targetDir, 'e2e'))).toBe(true);
    expect(
      await fileExists(path.join(targetDir, 'e2e', 'package.json')),
    ).toBe(true);
    expect(
      await fileExists(path.join(targetDir, 'e2e', 'playwright.config.ts')),
    ).toBe(true);
    expect(
      await fileExists(path.join(targetDir, 'e2e', 'smoke.e2e.test.ts')),
    ).toBe(true);
  });

  it('creates frontend/main/ directory', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { frontend: ['main'], worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    expect(await dirExists(path.join(targetDir, 'frontend', 'main'))).toBe(true);
    expect(
      await fileExists(path.join(targetDir, 'frontend', 'main', 'package.json')),
    ).toBe(true);
  });

  it('creates edge/workers/api/ directory', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { frontend: ['main'], worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    expect(
      await dirExists(path.join(targetDir, 'edge', 'workers', 'api')),
    ).toBe(true);
    expect(
      await fileExists(
        path.join(targetDir, 'edge', 'workers', 'api', 'package.json'),
      ),
    ).toBe(true);
  });

  it('creates server/svc/ directory', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { frontend: ['main'], worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    expect(await dirExists(path.join(targetDir, 'server', 'svc'))).toBe(true);
    expect(
      await fileExists(path.join(targetDir, 'server', 'svc', 'Dockerfile')),
    ).toBe(true);
  });

  it('creates edge/d1/db/ directory', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { frontend: ['main'], worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    expect(
      await dirExists(path.join(targetDir, 'edge', 'd1', 'db')),
    ).toBe(true);
  });

  it('pnpm-workspace.yaml contains all component paths', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { frontend: ['main'], worker: ['api'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'pnpm-workspace.yaml'));
    expect(content).toContain('frontend/main');
    expect(content).toContain('edge/workers/api');
    expect(content).toContain('edge/d1/db');
    expect(content).toContain('e2e');
    expect(content).not.toContain('server/');
  });

  it('.npmrc contains the devkit package registry line', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, '.npmrc'));
    expect(content).toContain('@galanov-and-co:registry=https://npm.pkg.github.com');
  });

  it('release-please-config.json has correct structure', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { frontend: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    const config = await readJson(
      path.join(targetDir, '.github', 'release-please-config.json'),
    ) as Record<string, unknown>;

    // After addComponent(), frontend/main should be in packages
    const packages = config['packages'] as Record<string, unknown>;
    expect(packages['frontend/main']).toBeDefined();
    expect(config['tag-separator']).toBe('-');
    expect(config['include-component-in-tag']).toBe(true);
  });

  it('release-please-manifest.json contains component version', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { frontend: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    // The updater writes to .release-please-manifest.json (dot-prefixed)
    const manifestPath = path.join(targetDir, '.release-please-manifest.json');
    expect(await fileExists(manifestPath)).toBe(true);

    const manifest = await readJson(manifestPath) as Record<string, unknown>;
    expect(manifest['frontend/main']).toBe('0.0.0');
  });
});

// ─── 2. Frontend-only create ──────────────────────────────────────────────────

describe('createProject — frontend-only', () => {
  it('creates frontend directory but no edge/ or server/ directory', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'frontend-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { frontend: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    expect(await dirExists(path.join(targetDir, 'frontend', 'main'))).toBe(true);
    expect(await dirExists(path.join(targetDir, 'edge'))).toBe(false);
    expect(await dirExists(path.join(targetDir, 'server'))).toBe(false);
  });

  it('does not create go-deploy.yml workflow', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'frontend-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { frontend: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    expect(
      await fileExists(
        path.join(targetDir, '.github', 'workflows', 'go-deploy.yml'),
      ),
    ).toBe(false);
  });

  it('does not create worker-deploy.yml workflow for frontend-only', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'frontend-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { frontend: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    expect(
      await fileExists(
        path.join(targetDir, '.github', 'workflows', 'worker-deploy.yml'),
      ),
    ).toBe(false);
  });

  it('always creates e2e-ci.yml workflow', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'frontend-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { frontend: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    expect(
      await fileExists(
        path.join(targetDir, '.github', 'workflows', 'e2e-ci.yml'),
      ),
    ).toBe(true);
  });
});

// ─── 3. Initial pnpm-workspace.yaml content ──────────────────────────────────

describe('createProject — initial pnpm-workspace.yaml', () => {
  it('exists and is valid YAML when no components are requested', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'ws-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const workspacePath = path.join(targetDir, 'pnpm-workspace.yaml');
    expect(await fileExists(workspacePath)).toBe(true);

    const content = await readText(workspacePath);
    // Must parse as valid YAML without throwing
    const parsed = parseYaml(content) as Record<string, unknown>;
    expect(parsed).toBeTruthy();
  });

  it('only contains root-owned e2e when no components are requested', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'ws-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'pnpm-workspace.yaml'));
    expect(content).not.toContain('frontend/*');
    expect(content).not.toContain('edge/workers/*');
    expect(content).not.toContain('edge/d1/*');
    expect(content).not.toContain('server/*');
    expect(content).not.toContain('packages/*');
    expect(content).not.toContain('utils');
    expect(content).toContain('e2e');
  });
});

// ─── 5. Duplicate component prevention ───────────────────────────────────────

describe('createProject — duplicate component prevention', () => {
  it('throws when two frontend entries have the same name', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await expect(
      createProject({
        projectName: 'dupe-test',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { frontend: ['main', 'main'] },
        databases: {},
        install: false,
        git: false,
      }),
    ).rejects.toThrow(/Duplicate component name/);
  });

  it('throws when two worker entries have the same name', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await expect(
      createProject({
        projectName: 'dupe-test',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { worker: ['api', 'api'] },
        databases: {},
        install: false,
        git: false,
      }),
    ).rejects.toThrow(/Duplicate component name/);
  });

  it('allows same name across different types', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'cross-type-test',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { frontend: ['main'], worker: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    const workflowsDir = path.join(targetDir, '.github', 'workflows');
    expect(await fileExists(path.join(workflowsDir, 'frontend-main-ci.yml'))).toBe(true);
    expect(await fileExists(path.join(workflowsDir, 'worker-main-ci.yml'))).toBe(true);
  });
});

// ─── 6. Single compose.yaml ───────────────────────────────────────────────────

describe('createProject — single compose.yaml', () => {
  it('root-only: compose.yaml has traefik, no include: key', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'root-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'compose.yaml'));
    const parsed = parseYaml(content) as Record<string, unknown>;
    expect(parsed['include']).toBeUndefined();
    const services = parsed['services'] as Record<string, unknown>;
    expect(services['traefik']).toBeDefined();
  });

  it('never creates compose.server.yaml or compose.edge.yaml', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'full-stack',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { frontend: ['main'], worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    expect(await fileExists(path.join(targetDir, 'compose.server.yaml'))).toBe(false);
    expect(await fileExists(path.join(targetDir, 'compose.edge.yaml'))).toBe(false);
  });

  it('Go component: postgres and Go service appear in compose.yaml', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'go-proj',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { go: ['svc'] },
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'compose.yaml'));
    const parsed = parseYaml(content) as Record<string, unknown>;
    const services = parsed['services'] as Record<string, unknown>;
    expect(services['postgres']).toBeDefined();
    expect(services['svc']).toBeDefined();
    expect(parsed['include']).toBeUndefined();
  });

  it('worker + D1: both services appear in compose.yaml with depends_on', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'edge-proj',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { worker: ['api'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'compose.yaml'));
    const parsed = parseYaml(content) as Record<string, unknown>;
    const services = parsed['services'] as Record<string, unknown>;
    expect(services['api']).toBeDefined();
    expect(services['d1-migrate-db']).toBeDefined();
    expect(services['migrate-ready']).toBeDefined();
    const workerService = services['api'] as Record<string, unknown>;
    const dependsOn = workerService['depends_on'] as Record<string, unknown>;
    expect(dependsOn['migrate-ready']).toBeDefined();
    const migrateReadyDependsOn = (services['migrate-ready'] as Record<string, unknown>)['depends_on'] as Record<string, unknown>;
    expect(migrateReadyDependsOn['d1-migrate-db']).toBeDefined();
    expect(parsed['include']).toBeUndefined();
  });

  it('full create: all services in compose.yaml, no include:', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'full-stack',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { frontend: ['main'], worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'compose.yaml'));
    const parsed = parseYaml(content) as Record<string, unknown>;
    const services = parsed['services'] as Record<string, unknown>;
    expect(services['traefik']).toBeDefined();
    expect(services['main']).toBeDefined();
    expect(services['api']).toBeDefined();
    expect(services['svc']).toBeDefined();
    expect(services['postgres']).toBeDefined();
    expect(services['d1-migrate-db']).toBeDefined();
    expect(parsed['include']).toBeUndefined();
  });

  it('volumes declared in compose.yaml when workers and D1 exist', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'vol-test',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'compose.yaml'));
    const parsed = parseYaml(content) as Record<string, unknown>;
    const volumes = parsed['volumes'] as Record<string, unknown>;
    expect(volumes['wrangler-state']).toBeDefined();
    expect(volumes['pgdata-dev']).toBeDefined();
  });
});

// ─── 7. Pre-flight checks ─────────────────────────────────────────────────────

describe('createProject — pre-flight checks', () => {
  it('throws when targetDir exists and is non-empty', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await mkdir(targetDir, { recursive: true });
    // Write a file to make the directory non-empty
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(targetDir, 'existing-file.txt'), 'hello', 'utf-8');

    await expect(
      createProject({
        projectName: 'clash',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: {},
        databases: {},
        install: false,
        git: false,
      }),
    ).rejects.toThrow(/not empty/);
  });

  it('succeeds when targetDir exists but is empty', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await mkdir(targetDir, { recursive: true });

    await expect(
      createProject({
        projectName: 'empty-dir',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: {},
        databases: {},
        install: false,
        git: false,
      }),
    ).resolves.not.toThrow();
  });

  it('creates targetDir when it does not exist', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'new-dir',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    expect(await dirExists(targetDir)).toBe(true);
  });
});

// ─── 8. Project-wide lefthook hooks ──────────────────────────────────────────

interface LefthookCommand {
  root?: string;
  glob?: string;
  run?: string;
  stage_fixed?: boolean;
}

interface LefthookSection {
  parallel?: boolean;
  commands: Record<string, LefthookCommand>;
}

interface LefthookDoc {
  'pre-commit': LefthookSection;
  'pre-push': LefthookSection;
}

describe('createProject — project-wide lefthook hooks', () => {
  it('frontend + worker: openapi-codegen-check appears exactly once; main-performance-budgets present', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'fs-test',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { frontend: ['main'], worker: ['api'] },
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'lefthook.yml'));
    const parsed = parseYaml(content) as LefthookDoc;

    // Exactly one openapi-codegen-check under pre-commit.commands
    const openapiOccurrences = content.match(/openapi-codegen-check:/g) ?? [];
    expect(openapiOccurrences).toHaveLength(1);
    expect(parsed['pre-commit'].commands['openapi-codegen-check']).toEqual({
      glob: 'packages/openapi/{config,server,edge,common}.yaml',
      run: 'pnpm openapi:codegen:check',
    });

    // Exactly one main-performance-budgets under pre-push.commands
    const perfOccurrences = content.match(/main-performance-budgets:/g) ?? [];
    expect(perfOccurrences).toHaveLength(1);
    expect(parsed['pre-push'].commands['main-performance-budgets']).toEqual({
      root: 'frontend/main',
      glob: 'frontend/main/src/*',
      run: 'pnpm run build && pnpm performance:build:budgets',
    });

    // gco-doctor still present
    expect(parsed['pre-push'].commands['gco-doctor']).toBeDefined();
  });

  it('frontend-only: no openapi-codegen-check, but performance-budgets present', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'fe-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { frontend: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    const parsed = parseYaml(
      await readText(path.join(targetDir, 'lefthook.yml')),
    ) as LefthookDoc;

    expect(parsed['pre-commit'].commands['openapi-codegen-check']).toBeUndefined();
    expect(parsed['pre-push'].commands['main-performance-budgets']).toBeDefined();
  });

  it('go-only: openapi-codegen-check present, no performance-budgets', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'go-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { go: ['payments'] },
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'lefthook.yml'));
    const parsed = parseYaml(content) as LefthookDoc;

    expect(parsed['pre-commit'].commands['openapi-codegen-check']).toBeDefined();
    expect(content).not.toMatch(/-performance-budgets:/);
  });

  it('two workers: openapi-codegen-check appears exactly once (dedup on second add)', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'two-workers',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { worker: ['api', 'notifications'] },
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'lefthook.yml'));
    const occurrences = content.match(/openapi-codegen-check:/g) ?? [];
    expect(occurrences).toHaveLength(1);
  });

  it('root-only (no components): no openapi-codegen-check and no performance-budgets', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'root-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'lefthook.yml'));
    expect(content).not.toContain('openapi-codegen-check');
    expect(content).not.toMatch(/-performance-budgets:/);
    // gco-doctor present from template
    expect(content).toContain('gco-doctor');
  });
});
