/**
 * Integration tests for addComponent().
 *
 * Each test sets up a minimal fixture project in a temp directory, calls
 * addComponent() directly, and asserts the expected files and config changes.
 */
import { mkdir, rm, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { addComponent } from './add.js';

/** Minimal fixture package.json (project name + npm metadata only) */
const FIXTURE_PACKAGE_JSON = {
  name: 'test-project',
  version: '0.0.1',
};

/** Minimal fixture .gco.spec.json */
const FIXTURE_SPEC = {
  org: 'test-org',
  domain: 'test.example.com',
  components: [],
};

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

async function readText(filePath: string): Promise<string> {
  return readFile(filePath, 'utf-8');
}

let tmpDir: string;

beforeEach(async () => {
  tmpDir = path.join(tmpdir(), `create-gco-app-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(tmpDir, { recursive: true });

  // Write minimal fixture package.json + spec
  await writeFile(
    path.join(tmpDir, 'package.json'),
    JSON.stringify(FIXTURE_PACKAGE_JSON, null, 2),
    'utf-8',
  );
  await writeFile(
    path.join(tmpDir, '.gco.spec.json'),
    JSON.stringify(FIXTURE_SPEC, null, 2),
    'utf-8',
  );
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

// ──────────────────────────────────────────────────────────────
// 1. add frontend main
// ──────────────────────────────────────────────────────────────

describe('add frontend main', () => {
  it('creates frontend/main/ directory with template files', async () => {
    const result = await addComponent('frontend', 'main', { projectRoot: tmpDir });

    expect(result.component).toEqual({
      type: 'frontend',
      name: 'main',
      path: 'frontend/main',
    });

    // Component directory must exist
    const componentDir = path.join(tmpDir, 'frontend', 'main');
    expect(await fileExists(componentDir)).toBe(true);

    // package.json should exist (rendered from package.json.eta)
    expect(await fileExists(path.join(componentDir, 'package.json'))).toBe(true);
    expect(await fileExists(path.join(componentDir, 'Dockerfile'))).toBe(true);
  });

  it('updates pnpm-workspace.yaml with the frontend component path', async () => {
    await addComponent('frontend', 'main', { projectRoot: tmpDir });

    const wsPath = path.join(tmpDir, 'pnpm-workspace.yaml');
    expect(await fileExists(wsPath)).toBe(true);

    const content = await readText(wsPath);
    expect(content).toContain('frontend/main');
    expect(content).not.toContain('frontend/*');
  });

  it('updates compose.yaml with frontend service', async () => {
    await addComponent('frontend', 'main', { projectRoot: tmpDir });

    const composePath = path.join(tmpDir, 'compose.yaml');
    expect(await fileExists(composePath)).toBe(true);

    const content = await readText(composePath);
    expect(content).toContain('main');
    expect(content).toContain('frontend/main/Dockerfile');
  });

  it('writes CI workflow files', async () => {
    const result = await addComponent('frontend', 'main', { projectRoot: tmpDir });

    expect(result.workflowFiles.length).toBeGreaterThan(0);
    expect(result.workflowFiles).toContain(
      path.join('.github', 'workflows', 'frontend-main-ci.yml'),
    );

    for (const wf of result.workflowFiles) {
      expect(await fileExists(path.join(tmpDir, wf))).toBe(true);
    }
  });

  it('updates release-please-config.json', async () => {
    await addComponent('frontend', 'main', { projectRoot: tmpDir });

    const configPath = path.join(tmpDir, '.github', 'release-please-config.json');
    expect(await fileExists(configPath)).toBe(true);

    const config = await readJson(configPath) as Record<string, unknown>;
    const packages = config['packages'] as Record<string, unknown>;
    expect(packages['frontend/main']).toBeDefined();
    expect((packages['frontend/main'] as Record<string, string>)['release-type']).toBe('node');
  });

  it('updates .release-please-manifest.json', async () => {
    await addComponent('frontend', 'main', { projectRoot: tmpDir });

    const manifestPath = path.join(tmpDir, '.release-please-manifest.json');
    expect(await fileExists(manifestPath)).toBe(true);

    const manifest = await readJson(manifestPath) as Record<string, string>;
    expect(manifest['frontend/main']).toBe('0.0.0');
  });

  it('updates lefthook.yml with frontend hooks', async () => {
    await addComponent('frontend', 'main', { projectRoot: tmpDir });

    const lefthookPath = path.join(tmpDir, 'lefthook.yml');
    expect(await fileExists(lefthookPath)).toBe(true);

    const content = await readText(lefthookPath);
    expect(content).toContain('main-format');
    expect(content).toContain('main-lint-code');
    expect(content).toContain('main-lint-css');
    expect(content).toContain('main-test-unit');
    expect(content).toContain('main-lint-tsc');
    expect(content).toContain('main-lint-astro');
  });

  it('appends component to components list in .gco.spec.json', async () => {
    await addComponent('frontend', 'main', { projectRoot: tmpDir });

    const spec = await readJson(path.join(tmpDir, '.gco.spec.json')) as Record<string, unknown>;
    const components = spec['components'] as { type: string; name: string; path: string }[];

    expect(components).toHaveLength(1);
    expect(components[0]).toEqual({ type: 'frontend', name: 'main', path: 'frontend/main' });

    // package.json should not gain a gco-scaffold field
    const pkg = await readJson(path.join(tmpDir, 'package.json')) as Record<string, unknown>;
    expect(pkg['gco-scaffold']).toBeUndefined();
  });
});

// ──────────────────────────────────────────────────────────────
// 2. add worker notifications
// ──────────────────────────────────────────────────────────────

describe('add worker notifications', () => {
  it('creates edge/workers/notifications/ directory', async () => {
    const result = await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    expect(result.component).toEqual({
      type: 'worker',
      name: 'notifications',
      path: 'edge/workers/notifications',
    });

    const componentDir = path.join(tmpDir, 'edge', 'workers', 'notifications');
    expect(await fileExists(componentDir)).toBe(true);
    expect(await fileExists(path.join(componentDir, 'package.json'))).toBe(true);
  });

  it('updates pnpm-workspace.yaml with the worker component path', async () => {
    await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    const content = await readText(path.join(tmpDir, 'pnpm-workspace.yaml'));
    expect(content).toContain('edge/workers/notifications');
    expect(content).not.toContain('edge/workers/*');
  });

  it('updates compose.edge.yaml with worker service', async () => {
    await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    const composePath = path.join(tmpDir, 'compose.edge.yaml');
    expect(await fileExists(composePath)).toBe(true);

    const content = await readText(composePath);
    expect(content).toContain('notifications');
    expect(content).toContain('edge/workers/notifications');
  });

  it('updates lefthook.yml with worker hooks', async () => {
    await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    const content = await readText(path.join(tmpDir, 'lefthook.yml'));
    expect(content).toContain('notifications-format');
    expect(content).toContain('notifications-lint-code');
    expect(content).toContain('notifications-test-unit');
    expect(content).toContain('notifications-lint-tsc');
  });

  it('updates release-please with node type', async () => {
    await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    const config = await readJson(
      path.join(tmpDir, '.github', 'release-please-config.json'),
    ) as Record<string, unknown>;
    const packages = config['packages'] as Record<string, unknown>;

    expect(packages['edge/workers/notifications']).toBeDefined();
    expect(
      (packages['edge/workers/notifications'] as Record<string, string>)['release-type'],
    ).toBe('node');
  });

  it('adds CI workflow for worker', async () => {
    const result = await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    expect(result.workflowFiles.length).toBeGreaterThan(0);
    expect(result.workflowFiles).toContain(
      path.join('.github', 'workflows', 'worker-notifications-ci.yml'),
    );
    expect(result.workflowFiles).toContain(
      path.join('.github', 'workflows', 'worker-deploy.yml'),
    );

    for (const wf of result.workflowFiles) {
      expect(await fileExists(path.join(tmpDir, wf))).toBe(true);
    }
  });

  it('appends worker component to manifest', async () => {
    await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    const spec = await readJson(path.join(tmpDir, '.gco.spec.json')) as Record<string, unknown>;
    const components = spec['components'] as Record<string, string>[];

    expect(components).toHaveLength(1);
    expect(components[0]).toEqual({
      type: 'worker',
      name: 'notifications',
      path: 'edge/workers/notifications',
    });
  });
});

// ──────────────────────────────────────────────────────────────
// 3. add go payments
// ──────────────────────────────────────────────────────────────

describe('add go payments', () => {
  it('creates server/payments/ directory', async () => {
    const result = await addComponent('go', 'payments', { projectRoot: tmpDir });

    expect(result.component).toEqual({
      type: 'go',
      name: 'payments',
      path: 'server/payments',
    });

    const componentDir = path.join(tmpDir, 'server', 'payments');
    expect(await fileExists(componentDir)).toBe(true);
    expect(await fileExists(path.join(componentDir, 'Dockerfile'))).toBe(true);
    expect(await fileExists(path.join(componentDir, 'Makefile'))).toBe(true);
  });

  it('does NOT add a pnpm-workspace entry (backend is Go)', async () => {
    await addComponent('go', 'payments', { projectRoot: tmpDir });

    const wsPath = path.join(tmpDir, 'pnpm-workspace.yaml');

    if (await fileExists(wsPath)) {
      const content = await readText(wsPath);
      expect(content).not.toContain('backend');
    }
    // else: workspace file not created at all — also fine
  });

  it('updates compose.server.yaml with backend service + postgres', async () => {
    await addComponent('go', 'payments', { projectRoot: tmpDir });

    const composePath = path.join(tmpDir, 'compose.server.yaml');
    expect(await fileExists(composePath)).toBe(true);

    const content = await readText(composePath);
    expect(content).toContain('payments');
    expect(content).toContain('postgres');
  });

  it('updates release-please with go type', async () => {
    await addComponent('go', 'payments', { projectRoot: tmpDir });

    const config = await readJson(
      path.join(tmpDir, '.github', 'release-please-config.json'),
    ) as Record<string, unknown>;
    const packages = config['packages'] as Record<string, unknown>;

    expect(packages['server/payments']).toBeDefined();
    expect(
      (packages['server/payments'] as Record<string, string>)['release-type'],
    ).toBe('go');
  });

  it('does NOT add lefthook hooks for backend', async () => {
    await addComponent('go', 'payments', { projectRoot: tmpDir });

    const lefthookPath = path.join(tmpDir, 'lefthook.yml');

    if (await fileExists(lefthookPath)) {
      const content = await readText(lefthookPath);
      expect(content).not.toContain('payments-format');
    }
  });

  it('adds CI workflow for backend', async () => {
    const result = await addComponent('go', 'payments', { projectRoot: tmpDir });

    expect(result.workflowFiles.length).toBeGreaterThan(0);
    expect(result.workflowFiles).toContain(
      path.join('.github', 'workflows', 'go-payments-ci.yml'),
    );
    expect(result.workflowFiles).toContain(
      path.join('.github', 'workflows', 'go-deploy.yml'),
    );

    for (const wf of result.workflowFiles) {
      expect(await fileExists(path.join(tmpDir, wf))).toBe(true);
    }
  });
});

// ──────────────────────────────────────────────────────────────
// 4. add d1 analytics
// ──────────────────────────────────────────────────────────────

describe('add d1 analytics', () => {
  it('creates edge/d1/analytics/ directory', async () => {
    const result = await addComponent('d1', 'analytics', { projectRoot: tmpDir });

    expect(result.component).toEqual({
      type: 'd1',
      name: 'analytics',
      path: 'edge/d1/analytics',
    });

    const componentDir = path.join(tmpDir, 'edge', 'd1', 'analytics');
    expect(await fileExists(componentDir)).toBe(true);
    expect(await fileExists(path.join(componentDir, 'package.json'))).toBe(true);
  });

  it('updates pnpm-workspace.yaml with the D1 component path', async () => {
    await addComponent('d1', 'analytics', { projectRoot: tmpDir });

    const content = await readText(path.join(tmpDir, 'pnpm-workspace.yaml'));
    expect(content).toContain('edge/d1/analytics');
    expect(content).not.toContain('edge/d1/*');
  });

  it('scaffolds Dockerfile into d1 component directory', async () => {
    await addComponent('d1', 'analytics', { projectRoot: tmpDir });

    const componentDir = path.join(tmpDir, 'edge', 'd1', 'analytics');
    expect(await fileExists(path.join(componentDir, 'Dockerfile'))).toBe(true);
  });

  it('updates compose.edge.yaml with d1-migrate service', async () => {
    await addComponent('d1', 'analytics', { projectRoot: tmpDir });

    const composePath = path.join(tmpDir, 'compose.edge.yaml');
    expect(await fileExists(composePath)).toBe(true);

    const content = await readText(composePath);
    expect(content).toContain('d1-migrate-analytics');
    expect(content).toContain('edge/d1/analytics/Dockerfile');
  });

  it('does NOT add release-please entry for d1', async () => {
    await addComponent('d1', 'analytics', { projectRoot: tmpDir });

    const configPath = path.join(tmpDir, '.github', 'release-please-config.json');

    if (await fileExists(configPath)) {
      const config = await readJson(configPath) as Record<string, unknown>;
      const packages = config['packages'] as Record<string, unknown>;
      expect(packages['edge/d1/analytics']).toBeUndefined();
    }
  });

  it('does NOT add lefthook hooks for d1', async () => {
    await addComponent('d1', 'analytics', { projectRoot: tmpDir });

    const lefthookPath = path.join(tmpDir, 'lefthook.yml');

    if (await fileExists(lefthookPath)) {
      const content = await readText(lefthookPath);
      expect(content).not.toContain('analytics-format');
    }
  });

  it('appends d1 component to manifest', async () => {
    await addComponent('d1', 'analytics', { projectRoot: tmpDir });

    const spec = await readJson(path.join(tmpDir, '.gco.spec.json')) as Record<string, unknown>;
    const components = spec['components'] as Record<string, string>[];

    expect(components).toHaveLength(1);
    expect(components[0]).toEqual({
      type: 'd1',
      name: 'analytics',
      path: 'edge/d1/analytics',
    });
  });
});

// ──────────────────────────────────────────────────────────────
// 5. Duplicate detection
// ──────────────────────────────────────────────────────────────

describe('duplicate detection', () => {
  it('throws when adding the same type+name twice', async () => {
    await addComponent('frontend', 'main', { projectRoot: tmpDir });

    await expect(
      addComponent('frontend', 'main', { projectRoot: tmpDir }),
    ).rejects.toThrow(/already exists/);
  });

  it('allows two workers with different names', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    const result = await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    expect(result.component.name).toBe('notifications');

    const spec = await readJson(path.join(tmpDir, '.gco.spec.json')) as Record<string, unknown>;
    const components = spec['components'] as Record<string, string>[];
    expect(components).toHaveLength(2);
  });

  it('allows same name for different types', async () => {
    await addComponent('frontend', 'api', { projectRoot: tmpDir });
    const result = await addComponent('worker', 'api', { projectRoot: tmpDir });

    expect(result.component.type).toBe('worker');
  });
});

// ──────────────────────────────────────────────────────────────
// 6. Error handling
// ──────────────────────────────────────────────────────────────

describe('error handling', () => {
  it('throws when no .gco.spec.json is found', async () => {
    // Create a temp dir with package.json but no spec
    const emptyDir = path.join(tmpdir(), `empty-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    await mkdir(emptyDir, { recursive: true });
    await writeFile(
      path.join(emptyDir, 'package.json'),
      JSON.stringify({ name: 'no-spec' }),
      'utf-8',
    );

    try {
      await expect(
        addComponent('frontend', 'main', { projectRoot: emptyDir }),
      ).rejects.toThrow();
    } finally {
      await rm(emptyDir, { recursive: true, force: true });
    }
  });
});
