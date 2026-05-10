import { mkdir, rm, writeFile, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  checkConfigPlaceholders,
  checkAssets,
  checkSeoReadiness,
  checkProject,
  formatResults,
  PLACEHOLDER_ASSET_HASHES,
} from './check.js';
import type { ProjectManifest } from './manifest/read.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.resolve(__dirname, '../templates');
const FRONTEND_PUBLIC = path.join(TEMPLATES_DIR, 'components/frontend/public');

let tmpDir: string;

beforeEach(async () => {
  tmpDir = path.join(tmpdir(), `check-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

// ─── Category 1: Config placeholder checks ────────────────────────────────────

describe('checkConfigPlaceholders — worker/d1', () => {
  it('reports placeholder database IDs in wrangler.toml', async () => {
    const workerDir = path.join(tmpDir, 'cloudflare/workers/api');
    await mkdir(workerDir, { recursive: true });
    await writeFile(
      path.join(workerDir, 'wrangler.toml'),
      '[d1_databases]\nbinding = "DB"\ndatabase_id = "placeholder-replace-with-actual-id"\n',
      'utf-8',
    );

    const results = await checkConfigPlaceholders(workerDir, 'worker', 'cloudflare/workers/api');
    expect(results).toHaveLength(1);
    expect(results[0]!.message).toBe('D1 database ID is a placeholder');
    expect(results[0]!.line).toBe(3);
  });

  it('reports multiple placeholder IDs', async () => {
    const d1Dir = path.join(tmpDir, 'cloudflare/d1/main');
    await mkdir(d1Dir, { recursive: true });
    await writeFile(
      path.join(d1Dir, 'wrangler.toml'),
      'database_id = "placeholder-replace-with-staging-id"\ndatabase_id = "placeholder-replace-with-production-id"\n',
      'utf-8',
    );

    const results = await checkConfigPlaceholders(d1Dir, 'd1', 'cloudflare/d1/main');
    expect(results).toHaveLength(2);
  });

  it('passes when database IDs are set', async () => {
    const workerDir = path.join(tmpDir, 'cloudflare/workers/api');
    await mkdir(workerDir, { recursive: true });
    await writeFile(
      path.join(workerDir, 'wrangler.toml'),
      'database_id = "abc123-real-id"\n',
      'utf-8',
    );

    const results = await checkConfigPlaceholders(workerDir, 'worker', 'cloudflare/workers/api');
    expect(results).toHaveLength(0);
  });

  it('returns empty results when wrangler.toml is missing', async () => {
    const workerDir = path.join(tmpDir, 'cloudflare/workers/api');
    await mkdir(workerDir, { recursive: true });

    const results = await checkConfigPlaceholders(workerDir, 'worker', 'cloudflare/workers/api');
    expect(results).toHaveLength(0);
  });

  it('reports empty .env values for frontend components', async () => {
    const frontendDir = path.join(tmpDir, 'frontend/main');
    await mkdir(frontendDir, { recursive: true });
    await writeFile(
      path.join(frontendDir, '.env'),
      'LHCI_GITHUB_APP_TOKEN=\nGOOGLE_PSI_API_KEY=mykey\n',
      'utf-8',
    );

    const results = await checkConfigPlaceholders(frontendDir, 'frontend', 'frontend/main');
    expect(results).toHaveLength(1);
    expect(results[0]!.message).toContain('LHCI_GITHUB_APP_TOKEN');
  });
});

// ─── Category 2: Asset/branding checks ───────────────────────────────────────

describe('checkAssets', () => {
  it('reports all assets as placeholder when using template defaults', async () => {
    const frontendDir = path.join(tmpDir, 'frontend/main');
    const publicDir = path.join(frontendDir, 'public');
    await mkdir(publicDir, { recursive: true });

    // Copy all placeholder assets from templates
    for (const filename of Object.keys(PLACEHOLDER_ASSET_HASHES)) {
      await copyFile(path.join(FRONTEND_PUBLIC, filename), path.join(publicDir, filename));
    }

    const results = await checkAssets(frontendDir, 'frontend/main');
    expect(results.length).toBe(Object.keys(PLACEHOLDER_ASSET_HASHES).length);
    for (const result of results) {
      expect(result.message).toContain('template placeholder');
    }
  });

  it('does not flag an asset that has been replaced', async () => {
    const frontendDir = path.join(tmpDir, 'frontend/main');
    const publicDir = path.join(frontendDir, 'public');
    await mkdir(publicDir, { recursive: true });

    // Copy all placeholders except logo.svg which we replace
    for (const filename of Object.keys(PLACEHOLDER_ASSET_HASHES)) {
      if (filename === 'logo.svg') {
        await writeFile(path.join(publicDir, 'logo.svg'), '<svg>custom logo</svg>', 'utf-8');
      } else {
        await copyFile(path.join(FRONTEND_PUBLIC, filename), path.join(publicDir, filename));
      }
    }

    const results = await checkAssets(frontendDir, 'frontend/main');
    const logoIssues = results.filter((r) => r.file === 'public/logo.svg');
    expect(logoIssues).toHaveLength(0);
  });

  it('reports missing asset files', async () => {
    const frontendDir = path.join(tmpDir, 'frontend/main');
    await mkdir(path.join(frontendDir, 'public'), { recursive: true });

    const results = await checkAssets(frontendDir, 'frontend/main');
    expect(results.length).toBe(Object.keys(PLACEHOLDER_ASSET_HASHES).length);
    for (const result of results) {
      expect(result.message).toBe('Asset file is missing');
    }
  });
});

// ─── Category 3: SEO readiness ────────────────────────────────────────────────

describe('checkSeoReadiness', () => {
  it('reports placeholder site description in astro files', async () => {
    const frontendDir = path.join(tmpDir, 'frontend/main');
    const layoutsDir = path.join(frontendDir, 'src/layouts');
    await mkdir(layoutsDir, { recursive: true });
    await writeFile(
      path.join(layoutsDir, 'BaseLayout.astro'),
      "const description = '__PLACEHOLDER_SITE_DESCRIPTION__';\n",
      'utf-8',
    );

    const results = await checkSeoReadiness(frontendDir, 'frontend/main');
    expect(results.some((r) => r.message === 'Meta description is placeholder')).toBe(true);
  });

  it('reports placeholder theme color in webmanifest', async () => {
    const frontendDir = path.join(tmpDir, 'frontend/main');
    const publicDir = path.join(frontendDir, 'public');
    await mkdir(publicDir, { recursive: true });
    await writeFile(
      path.join(publicDir, 'site.webmanifest'),
      '{"theme_color": "__PLACEHOLDER_THEME_COLOR__"}\n',
      'utf-8',
    );

    const results = await checkSeoReadiness(frontendDir, 'frontend/main');
    expect(results.some((r) => r.message === 'Theme color is placeholder')).toBe(true);
  });

  it('passes when placeholders have been replaced', async () => {
    const frontendDir = path.join(tmpDir, 'frontend/main');
    const publicDir = path.join(frontendDir, 'public');
    const layoutsDir = path.join(frontendDir, 'src/layouts');
    await mkdir(publicDir, { recursive: true });
    await mkdir(layoutsDir, { recursive: true });
    await writeFile(
      path.join(layoutsDir, 'BaseLayout.astro'),
      "const description = 'My real site description';\n",
      'utf-8',
    );
    await writeFile(
      path.join(publicDir, 'site.webmanifest'),
      '{"theme_color": "#4f46e5"}\n',
      'utf-8',
    );

    const results = await checkSeoReadiness(frontendDir, 'frontend/main');
    expect(results).toHaveLength(0);
  });
});

// ─── checkProject orchestration ───────────────────────────────────────────────

describe('checkProject', () => {
  it('runs checks for all components in the manifest', async () => {
    // Set up a minimal project with a worker component
    const workerDir = path.join(tmpDir, 'cloudflare/workers/api');
    await mkdir(workerDir, { recursive: true });
    await writeFile(
      path.join(workerDir, 'wrangler.toml'),
      'database_id = "placeholder-replace-with-actual-id"\n',
      'utf-8',
    );

    const manifest: ProjectManifest = {
      name: 'test-project',
      spec: {
        org: 'test-org',
        domain: 'test.dev',
        components: [
          { name: 'api', type: 'worker', path: 'cloudflare/workers/api' },
        ],
      },
    };

    const results = await checkProject(tmpDir, manifest);
    const workerResults = results.get('cloudflare/workers/api');
    expect(workerResults).toBeDefined();
    expect(workerResults!.length).toBeGreaterThan(0);
  });
});

// ─── formatResults ────────────────────────────────────────────────────────────

describe('formatResults', () => {
  it('outputs "All checks passed" when there are no issues', () => {
    const results = new Map([
      ['cloudflare/workers/api', []],
    ]);
    const { output, hasIssues } = formatResults('my-project', results);
    expect(hasIssues).toBe(false);
    expect(output).toContain('✓ All checks passed');
    expect(output).toContain('All checks passed');
  });

  it('outputs issue details with location and action', () => {
    const results = new Map([
      ['cloudflare/workers/api', [
        {
          component: 'cloudflare/workers/api',
          file: 'wrangler.toml',
          line: 3,
          message: 'D1 database ID is a placeholder',
          action: 'Create the D1 database',
        },
      ]],
    ]);
    const { output, hasIssues } = formatResults('my-project', results);
    expect(hasIssues).toBe(true);
    expect(output).toContain('✗ wrangler.toml:3 — D1 database ID is a placeholder');
    expect(output).toContain('→ Create the D1 database');
    expect(output).toContain('Summary: 1 issue in 1 component');
  });

  it('counts issues across multiple components', () => {
    const results = new Map([
      ['cloudflare/workers/api', [
        { component: 'api', file: 'wrangler.toml', line: 1, message: 'issue 1', action: 'fix 1' },
        { component: 'api', file: 'wrangler.toml', line: 2, message: 'issue 2', action: 'fix 2' },
      ]],
      ['frontend/main', [
        { component: 'frontend/main', file: 'public/logo.svg', message: 'issue 3', action: 'fix 3' },
      ]],
    ]);
    const { output, hasIssues } = formatResults('my-project', results);
    expect(hasIssues).toBe(true);
    expect(output).toContain('Summary: 3 issues in 2 components');
  });
});

// ─── Hash drift test ──────────────────────────────────────────────────────────

describe('PLACEHOLDER_ASSET_HASHES', () => {
  it('matches the actual template placeholder asset files', async () => {
    for (const [filename, expectedHash] of Object.entries(PLACEHOLDER_ASSET_HASHES)) {
      const templatePath = path.join(FRONTEND_PUBLIC, filename);
      const data = await readFile(templatePath);
      const actualHash = createHash('sha256').update(data).digest('hex');

      expect(actualHash, `Hash mismatch for ${filename} — update PLACEHOLDER_ASSET_HASHES in src/check.ts`).toBe(expectedHash);
    }
  });
});
