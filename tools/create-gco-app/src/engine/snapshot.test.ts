/**
 * Snapshot tests for template rendering.
 *
 * Each test renders a representative .eta template from a component type and
 * asserts:
 * 1. The rendered output contains no unprocessed template tags (<%)
 * 2. Key parameterized values appear in the output
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { renderTemplate } from './template.js';
import type { TemplateContext } from './template.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.resolve(__dirname, '../../templates');

/**
 * Exported so `src/toolchain-alignment.test.ts`'s render-level guard renders the
 * templates against the SAME context these snapshots use, rather than keeping a
 * second copy that could drift from it.
 *
 * It deliberately omits `dependencies`, so `renderTemplate()` falls back to the
 * real `getDependencySources()` loader — which is exactly the path a scaffold
 * takes, and the only way a missing `it.dependencies.*` field shows up.
 */
export const fixtureContext: TemplateContext = {
  projectName: 'test-project',
  org: 'test-org',
  orgRepo: 'test-org/test-project',
  domain: 'test.dev',
  componentName: 'api',
  componentPath: 'edge/workers/api',
  workflowFileName: 'worker-api-ci.yml',
  components: [
    { name: 'frontend', type: 'frontend', path: 'frontend' },
    { name: 'api', type: 'worker', path: 'edge/workers/api' },
    { name: 'api', type: 'go', path: 'server/api' },
  ],
  databases: [],
  hasComponentType: {
    frontend: true,
    worker: true,
    go: true,
  },
};

function assertNoUnprocessedTags(output: string, templateName: string): void {
  // Check for unprocessed Eta tags (but allow <% in comments or strings)
  const hasEtaOpen = output.includes('<%');
  expect(hasEtaOpen, `Template ${templateName} has unprocessed Eta tags`).toBe(false);
}

describe('root templates', () => {
  it('renders package.json.eta with project name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'root/package.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/package.json.eta');
    expect(output).toContain('"test-project"');
    expect(output).toContain('"name"');
  });

  it('renders pnpm-workspace.yaml.eta with component paths', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'root/pnpm-workspace.yaml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/pnpm-workspace.yaml.eta');
    expect(output).toContain('catalog:');
    expect(output).toContain('e2e');
  });

  it('renders .npmrc with devkit package registry', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'root/.npmrc');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/.npmrc');
    expect(output).toContain('@galanov-and-co:registry=https://npm.pkg.github.com');
  });

  it('renders lefthook.yml.eta with component hooks', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'root/lefthook.yml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/lefthook.yml.eta');
    expect(output).toContain('pre-commit');
    expect(output).toContain('commitlint');
  });

  it('renders compose.yaml.eta with frontend service', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'root/compose.yaml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/compose.yaml.eta');
    expect(output).toContain('traefik');
    expect(output).toContain('frontend');
  });

  it('renders release.yml.eta with devkit action refs', async () => {
    const tplPath = path.join(TEMPLATES_DIR, '.github/workflows/common/release.yml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, '.github/workflows/common/release.yml.eta');
    // gco-devkit action refs are always hardcoded (devkit owner, not user org)
    expect(output).toContain('galanov-and-co/gco-devkit');
    expect(output).toContain('Release');
  });

  it('excludes mobile paths from the release matrices via matrix.exclude, not a job-level if', async () => {
    const tplPath = path.join(TEMPLATES_DIR, '.github/workflows/common/release.yml.eta');
    const withMobile = await renderTemplate(tplPath, {
      ...fixtureContext,
      components: [
        { name: 'api', type: 'worker', path: 'edge/workers/api' },
        { name: 'rider', type: 'mobile', path: 'mobile/rider' },
      ],
      databases: [],
    });

    assertNoUnprocessedTags(withMobile, '.github/workflows/common/release.yml.eta');
    // Tombstone: `matrix` is unavailable in a job-level `if:`, so the old
    // `!startsWith(matrix.path, 'mobile/')` predicate silently never fired. The
    // exclusion now lives in the matrix, where it actually applies.
    expect(withMobile).not.toContain("!startsWith(matrix.path, 'mobile/')");
    expect(withMobile).toContain('exclude:');
    expect(withMobile).toContain('- path: mobile/rider');

    // With NO mobile component, no `exclude:` block is emitted (never an empty one).
    const noMobile = await renderTemplate(tplPath, {
      ...fixtureContext,
      components: [{ name: 'api', type: 'worker', path: 'edge/workers/api' }],
      databases: [],
    });
    expect(noMobile).not.toContain('exclude:');
    expect(noMobile).not.toContain("!startsWith(matrix.path, 'mobile/')");
  });

  it("gates migrate-d1-staging on the project's REAL d1/worker paths, not an 'edge/' prefix", async () => {
    // A project is free to keep its edge code anywhere. The gate must name the paths
    // this project actually has — the hardcoded `contains(paths_released, 'edge/')`
    // was the scaffolder's own convention leaking into the emitted repo, and it never
    // fires for a repo that uses a different prefix (gco-iam uses `cloudflare/`).
    const tplPath = path.join(TEMPLATES_DIR, '.github/workflows/common/release.yml.eta');
    const output = await renderTemplate(tplPath, {
      ...fixtureContext,
      components: [
        { name: 'main', type: 'frontend', path: 'frontend/main' },
        { name: 'api', type: 'worker', path: 'cloudflare/workers/api' },
        { name: 'svc', type: 'go', path: 'server/svc' },
      ],
      databases: [
        { type: 'd1', name: 'main', path: 'cloudflare/d1/main', schemas: [] },
        // A postgres DB never triggers a D1 migration job.
        { type: 'postgres', name: 'core', path: 'server/db/core', schemas: [] },
      ],
    });

    assertNoUnprocessedTags(output, '.github/workflows/common/release.yml.eta');
    expect(output).toContain('migrate-d1-staging');
    expect(output).toContain(
      "contains(needs.release.outputs.paths_released, 'cloudflare/d1/main')",
    );
    expect(output).toContain(
      "contains(needs.release.outputs.paths_released, 'cloudflare/workers/api')",
    );
    // Tombstone: no scaffolder-convention prefix, and no non-d1/non-worker path.
    expect(output).not.toContain("paths_released, 'edge/'");
    expect(output).not.toContain(
      "contains(needs.release.outputs.paths_released, 'server/db/core')",
    );
    expect(output).not.toContain(
      "contains(needs.release.outputs.paths_released, 'server/svc')",
    );
  });

  it('renders release-please-config.json.eta', async () => {
    const tplPath = path.join(
      TEMPLATES_DIR,
      'root/.github/release-please-config.json.eta',
    );
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/.github/release-please-config.json.eta');
    expect(output).toContain('"packages"');
    expect(output).toContain('changelog-sections');
  });
});

describe('frontend component templates', () => {
  it('renders package.json.eta with component name and domain', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/frontend/package.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/frontend/package.json.eta');
    expect(output).toContain('"@frontend/api"');
    expect(output).toContain('test.dev');
  });

  it('renders psi.config.json.eta with domain + per-component path', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/frontend/psi.config.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/frontend/psi.config.json.eta');
    expect(output).toContain('test.dev');
    expect(output).toContain('thresholds');
    // Multi-frontend safety: target the per-component path so deploys don't collide.
    expect(output).toContain('https://test.dev/api');
  });

  it('renders Dockerfile.eta with component path (no hardcoded "frontend/")', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/frontend/Dockerfile.eta');
    const output = await renderTemplate(tplPath, {
      ...fixtureContext,
      componentName: 'main',
      componentPath: 'frontend/main',
    });

    assertNoUnprocessedTags(output, 'components/frontend/Dockerfile.eta');
    expect(output).toContain('WORKDIR /app/frontend/main');
    expect(output).toContain('pnpm install --frozen-lockfile --filter ./frontend/main...');
    expect(output).toContain('COPY frontend/main/ ./frontend/main/');
  });

  it('renders astro.config.ts.eta with per-component base + outDir', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/frontend/astro.config.ts.eta');
    const output = await renderTemplate(tplPath, {
      ...fixtureContext,
      componentName: 'main',
      componentPath: 'frontend/main',
    });

    assertNoUnprocessedTags(output, 'components/frontend/astro.config.ts.eta');
    expect(output).toContain("base: '/main'");
    expect(output).toContain("outDir: 'dist/main/'");
  });

  it('renders BaseLayout.astro.eta with component name', async () => {
    const tplPath = path.join(
      TEMPLATES_DIR,
      'components/frontend/src/layouts/BaseLayout.astro.eta',
    );
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/frontend/src/layouts/BaseLayout.astro.eta');
    expect(output).toContain('api');
    expect(output).toContain('test.dev');
  });

  it('renders frontend ci.yml.eta with component name and path', async () => {
    const tplPath = path.join(
      TEMPLATES_DIR,
      '.github/workflows/frontend/ci.yml.eta',
    );
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, '.github/workflows/frontend/ci.yml.eta');
    expect(output).toContain('api');
    expect(output).toContain('edge/workers/api');
  });
});

describe('worker component templates', () => {
  it('renders package.json.eta with component name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/package.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/worker/package.json.eta');
    expect(output).toContain('"@worker/api"');
    expect(output).toContain('wrangler');
  });

  it('renders wrangler.toml.eta with component name and domain', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/wrangler.toml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/worker/wrangler.toml.eta');
    expect(output).toContain('name = "api"');
    expect(output).toContain('test.dev');
    expect(output).toContain('api-staging');
  });

  it('renders Dockerfile.eta with component path', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/Dockerfile.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/worker/Dockerfile.eta');
    expect(output).toContain('edge/workers/api');
    expect(output).toContain('wrangler');
  });

  it('renders src/index.ts.eta with component name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/src/index.ts.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/worker/src/index.ts.eta');
    expect(output).toContain('createApp');
    expect(output).toContain("basePath('/edge/api')");
  });

  it('renders worker ci.yml.eta with component name and path', async () => {
    const tplPath = path.join(
      TEMPLATES_DIR,
      '.github/workflows/worker/ci.yml.eta',
    );
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, '.github/workflows/worker/ci.yml.eta');
    expect(output).toContain('api');
    expect(output).toContain('edge/workers/api');
  });
});

describe('go component templates', () => {
  it('renders go.mod.eta with orgRepo and component path', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/go.mod.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/go/go.mod.eta');
    expect(output).toContain('test-org/test-project');
    expect(output).toContain('edge/workers/api');
    expect(output).toContain('go 1.26');
  });

  it('renders cmd/main.go.eta with orgRepo and component path', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/cmd/main.go.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/go/cmd/main.go.eta');
    expect(output).toContain('test-org/test-project');
    expect(output).toContain('edge/workers/api');
    expect(output).toContain('func main()');
  });

  it('renders go ci.yml.eta with component name and path', async () => {
    const tplPath = path.join(
      TEMPLATES_DIR,
      '.github/workflows/go/ci.yml.eta',
    );
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, '.github/workflows/go/ci.yml.eta');
    expect(output).toContain('api');
    expect(output).toContain('edge/workers/api');
  });

  it('renders Dockerfile.eta with component name as binary', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/Dockerfile.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/go/Dockerfile.eta');
    expect(output).toContain('go build -ldflags="-s -w" -o /api ./cmd/...');
    expect(output).toContain('COPY --from=build /api /usr/local/bin/api');
    expect(output).toContain('ENTRYPOINT ["api"]');
  });

  it('renders Makefile.eta with component name as binary + tmp dir', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/Makefile.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/go/Makefile.eta');
    expect(output).toContain('go build -o bin/api ./cmd/...');
    expect(output).toContain('docker build -t api .');
    expect(output).toContain('/tmp/api-gen-check');
  });

  it('renders .golangci.yml.eta with go version', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/.golangci.yml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/go/.golangci.yml.eta');
    expect(output).toMatch(/go: "\d+\.\d+(?:\.\d+)?"/);
  });

  it('renders oapi-codegen.yaml.eta with component name as package', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/oapi-codegen.yaml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/go/oapi-codegen.yaml.eta');
    expect(output).toContain('package: api');
    expect(output).toContain('Run: make openapi-codegen');
  });

  it('renders sqlc.yaml.eta without legacy module references', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/sqlc.yaml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/go/sqlc.yaml.eta');
    expect(output).toContain('sql: []');
    expect(output).not.toContain('modules/users/data/migrations');
  });
});

describe('e2e templates', () => {
  it('renders package.json.eta and is valid JSON', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'root/e2e/package.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/e2e/package.json.eta');
    expect(() => JSON.parse(output) as unknown).not.toThrow();
  });
});


const dbFixtureContext: TemplateContext = {
  ...fixtureContext,
  dbName: 'main',
  dbPath: 'edge/d1/main',
  schemaName: 'public',
};

const postgresFixtureContext: TemplateContext = {
  ...fixtureContext,
  dbName: 'core',
  dbPath: 'server/postgres/core',
  schemaName: 'public',
};

describe('d1 database templates', () => {
  it('renders databases/d1/package.json.eta with db name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'databases/d1/package.json.eta');
    const output = await renderTemplate(tplPath, dbFixtureContext);

    assertNoUnprocessedTags(output, 'databases/d1/package.json.eta');
    expect(output).toContain('"@d1/main"');
    expect(output).toContain('drizzle-kit');
    expect(output).toContain('d1-migrate');
    expect(output).toContain('drizzle-orm');
  });

  it('renders databases/d1/wrangler.toml.eta with db name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'databases/d1/wrangler.toml.eta');
    const output = await renderTemplate(tplPath, dbFixtureContext);

    assertNoUnprocessedTags(output, 'databases/d1/wrangler.toml.eta');
    expect(output).toContain('main-db');
    expect(output).toContain('d1_databases');
    expect(output).toContain('DB_PUBLIC');
  });

  it('renders databases/d1/Dockerfile.eta with db path', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'databases/d1/Dockerfile.eta');
    const output = await renderTemplate(tplPath, dbFixtureContext);

    assertNoUnprocessedTags(output, 'databases/d1/Dockerfile.eta');
    expect(output).toContain('edge/d1/main');
  });

  it('renders databases/d1-schema/schema.ts.eta', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'databases/d1-schema/schema.ts.eta');
    const output = await renderTemplate(tplPath, dbFixtureContext);

    assertNoUnprocessedTags(output, 'databases/d1-schema/schema.ts.eta');
    expect(output).toContain('drizzle-orm');
  });

  it('renders databases/d1-schema/drizzle.config.ts.eta', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'databases/d1-schema/drizzle.config.ts.eta');
    const output = await renderTemplate(tplPath, dbFixtureContext);

    assertNoUnprocessedTags(output, 'databases/d1-schema/drizzle.config.ts.eta');
    expect(output).toContain('defineConfig');
    expect(output).toContain('timestamp');
  });
});

describe('postgres database templates', () => {
  it('renders databases/postgres/package.json.eta with db name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'databases/postgres/package.json.eta');
    const output = await renderTemplate(tplPath, postgresFixtureContext);

    assertNoUnprocessedTags(output, 'databases/postgres/package.json.eta');
    expect(output).toContain('"@postgres/core"');
    expect(output).toContain('db:migrate:local');
    expect(output).toContain('postgres-migrate');
  });

  it('renders databases/postgres/Dockerfile.eta with db name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'databases/postgres/Dockerfile.eta');
    const output = await renderTemplate(tplPath, postgresFixtureContext);

    assertNoUnprocessedTags(output, 'databases/postgres/Dockerfile.eta');
    expect(output).toContain('goose');
    expect(output).toContain('pnpm');
  });

  it('renders databases/postgres-schema/schema.sql.eta', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'databases/postgres-schema/schema.sql.eta');
    const output = await renderTemplate(tplPath, postgresFixtureContext);

    assertNoUnprocessedTags(output, 'databases/postgres-schema/schema.sql.eta');
    expect(output).toContain('public');
  });
});
