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

const fixtureContext: TemplateContext = {
  projectName: 'test-project',
  org: 'test-org',
  orgRepo: 'test-org/test-project',
  domain: 'test.dev',
  componentName: 'api',
  componentPath: 'cloudflare/workers/api',
  components: [
    { name: 'frontend', type: 'frontend', path: 'frontend' },
    { name: 'api', type: 'worker', path: 'cloudflare/workers/api' },
    { name: 'api', type: 'backend', path: 'backend/api' },
    { name: 'main', type: 'd1', path: 'cloudflare/d1/main' },
  ],
  hasComponentType: {
    frontend: true,
    worker: true,
    backend: true,
    d1: true,
    e2e: true,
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

  it('renders .npmrc.eta with org', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'root/.npmrc.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/.npmrc.eta');
    expect(output).toContain('@test-org');
    expect(output).toContain('npm.pkg.github.com');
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
    const tplPath = path.join(TEMPLATES_DIR, 'root/.github/workflows/release.yml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/.github/workflows/release.yml.eta');
    // gco-devkit action refs are always hardcoded (devkit owner, not user org)
    expect(output).toContain('galanov-and-co/gco-devkit');
    expect(output).toContain('Release');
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
    expect(output).toContain('"api"');
    expect(output).toContain('test.dev');
  });

  it('renders psi.config.json.eta with domain', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/frontend/psi.config.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/frontend/psi.config.json.eta');
    expect(output).toContain('test.dev');
    expect(output).toContain('thresholds');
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

  it('renders fe-ci.yml.eta with component name and path', async () => {
    const tplPath = path.join(
      TEMPLATES_DIR,
      'components/frontend/github-workflows/fe-ci.yml.eta',
    );
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/frontend/github-workflows/fe-ci.yml.eta');
    expect(output).toContain('api');
    expect(output).toContain('cloudflare/workers/api');
  });
});

describe('worker component templates', () => {
  it('renders package.json.eta with component name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/package.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/worker/package.json.eta');
    expect(output).toContain('"api"');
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
    expect(output).toContain('cloudflare/workers/api');
    expect(output).toContain('wrangler');
  });

  it('renders src/index.ts.eta with component name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/src/index.ts.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/worker/src/index.ts.eta');
    expect(output).toContain('createApp');
    expect(output).toContain('/edge');
  });

  it('renders workers-ci.yml.eta with component name and path', async () => {
    const tplPath = path.join(
      TEMPLATES_DIR,
      'components/worker/github-workflows/workers-ci.yml.eta',
    );
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/worker/github-workflows/workers-ci.yml.eta');
    expect(output).toContain('api');
    expect(output).toContain('cloudflare/workers/api');
  });
});

describe('backend component templates', () => {
  it('renders go.mod.eta with orgRepo and component path', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/backend/go.mod.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/backend/go.mod.eta');
    expect(output).toContain('test-org/test-project');
    expect(output).toContain('cloudflare/workers/api');
    expect(output).toContain('go 1.26');
  });

  it('renders cmd/main.go.eta with orgRepo and component path', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/backend/cmd/main.go.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/backend/cmd/main.go.eta');
    expect(output).toContain('test-org/test-project');
    expect(output).toContain('cloudflare/workers/api');
    expect(output).toContain('func main()');
  });

  it('renders backend-ci.yml.eta with component name and path', async () => {
    const tplPath = path.join(
      TEMPLATES_DIR,
      'components/backend/github-workflows/backend-ci.yml.eta',
    );
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/backend/github-workflows/backend-ci.yml.eta');
    expect(output).toContain('api');
    expect(output).toContain('cloudflare/workers/api');
  });
});

describe('e2e templates', () => {
  it('renders package.json.eta and is valid JSON', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'e2e/package.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'e2e/package.json.eta');
    expect(() => JSON.parse(output) as unknown).not.toThrow();
  });
});

describe('shared templates', () => {
  it('copies cloudflare-workers/package.json verbatim and is valid JSON', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'shared/cloudflare-workers/package.json');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'shared/cloudflare-workers/package.json');
    expect(() => JSON.parse(output) as unknown).not.toThrow();
  });
});

describe('d1 component templates', () => {
  it('renders package.json.eta with component name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/d1/package.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/d1/package.json.eta');
    expect(output).toContain('"@d1/api"');
    expect(output).toContain('drizzle-kit');
  });

  it('renders wrangler.toml.eta with component name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/d1/wrangler.toml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/d1/wrangler.toml.eta');
    expect(output).toContain('api-db');
    expect(output).toContain('d1_databases');
  });

  it('renders drizzle.config.ts.eta with component name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/d1/drizzle.config.ts.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/d1/drizzle.config.ts.eta');
    expect(output).toContain('api');
    expect(output).toContain('defineConfig');
  });

  it('renders src/schema/index.ts.eta with component name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/d1/src/schema/index.ts.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/d1/src/schema/index.ts.eta');
    expect(output).toContain('api');
    expect(output).toContain('export');
  });
});
