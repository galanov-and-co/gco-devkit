/**
 * Snapshot tests for template rendering.
 *
 * Each test renders a representative .eta template from a component type and
 * asserts:
 * 1. The rendered output contains no unprocessed template tags (<%)
 * 2. Key parameterized values appear in the output
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { DatabaseResource } from '../manifest/read.js';
import { renderTemplate } from './template.js';
import { fixtureContext } from './template-fixture.js';
import type { TemplateContext } from './template.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.resolve(__dirname, '../../templates');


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

  it('renders pnpm-workspace.yaml.eta', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'root/pnpm-workspace.yaml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/pnpm-workspace.yaml.eta');
    expect(output).toContain('catalog:');
    // Every workspace, the e2e suite among them, is listed when it is written.
    expect(output).toContain('packages: []');
  });

  it('renders .npmrc with devkit package registry', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'root/npmrc');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/npmrc');
    expect(output).toContain('@galanov-and-co:registry=https://npm.pkg.github.com');
  });

  it('renders lefthook.yml.eta with component hooks', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'root/lefthook.yml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/lefthook.yml.eta');
    expect(output).toContain('pre-commit');
    expect(output).toContain('commitlint');
  });

  it('renders compose.yaml.eta with website service', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'root/compose.yaml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'root/compose.yaml.eta');
    expect(output).toContain('traefik');
    expect(output).toContain('website');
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

  it('declares release `platforms` only when the project has a Go component', async () => {
    // `gco-release-upload-artifacts.yml` takes `platforms` as an OPTIONAL input with
    // no default, and its Go branch fails when it is empty. The caller's matrix runs
    // over every released path and `with:` cannot vary per path, so the input is
    // declared once for the whole job — but only for a project that actually ships a
    // Go image. Both directions matter and neither is observable elsewhere: emitting
    // it always would make the Node-only caller stop proving the `required: false`
    // contract, and emitting it never would break every Go release at the new guard.
    const tplPath = path.join(TEMPLATES_DIR, '.github/workflows/common/release.yml.eta');
    const PLATFORMS = 'platforms: linux/amd64,linux/arm64';

    const withGo = await renderTemplate(tplPath, {
      ...fixtureContext,
      components: [
        { name: 'api', type: 'worker', path: 'edge/workers/api' },
        { name: 'svc', type: 'go', path: 'server/svc' },
      ],
      databases: [],
    });
    assertNoUnprocessedTags(withGo, '.github/workflows/common/release.yml.eta');
    expect(withGo).toContain(PLATFORMS);

    const nodeOnly = await renderTemplate(tplPath, {
      ...fixtureContext,
      components: [
        { name: 'api', type: 'worker', path: 'edge/workers/api' },
        { name: 'main', type: 'website', path: 'website/main' },
      ],
      databases: [],
    });
    assertNoUnprocessedTags(nodeOnly, '.github/workflows/common/release.yml.eta');
    expect(nodeOnly).not.toContain('platforms:');
  });

  it("gates migrate-d1-staging on the project's REAL d1 and binding-worker paths, not an 'edge/' prefix", async () => {
    // A project is free to keep its edge code anywhere. The gate must name the paths
    // this project actually has — the hardcoded `contains(paths_released, 'edge/')`
    // was the scaffolder's own convention leaking into the emitted repo, and it never
    // fires for a repo that uses a different prefix (gco-iam uses `cloudflare/`).
    const tplPath = path.join(TEMPLATES_DIR, '.github/workflows/common/release.yml.eta');
    const output = await renderTemplate(tplPath, {
      ...fixtureContext,
      components: [
        { name: 'main', type: 'website', path: 'website/main' },
        { name: 'api', type: 'worker', path: 'cloudflare/workers/api', bindings: [{ kind: 'd1', to: 'main' }] },
        { name: 'tenant', type: 'worker', path: 'cloudflare/workers/tenant' },
        { name: 'svc', type: 'go', path: 'server/svc' },
      ],
      databases: [
        { type: 'd1', name: 'main', path: 'cloudflare/d1/main', schemas: ['public'] },
        // A postgres DB never triggers a D1 migration job.
        { type: 'postgres', name: 'core', path: 'server/db/core', schemas: [] },
      ],
    });

    assertNoUnprocessedTags(output, '.github/workflows/common/release.yml.eta');
    expect(output).toContain('migrate-d1-staging');
    expect(output).toContain(
      "contains(fromJSON(needs.release.outputs.paths_released), 'cloudflare/d1/main')",
    );
    expect(output).toContain(
      "contains(fromJSON(needs.release.outputs.paths_released), 'cloudflare/workers/api')",
    );
    // Tombstone: no scaffolder-convention prefix, and no path that is neither a D1 nor a worker binding one.
    expect(output).not.toContain('cloudflare/workers/tenant');
    expect(output).not.toMatch(/paths_released\)?, 'edge\/'/);
    expect(output).not.toContain(
      "contains(fromJSON(needs.release.outputs.paths_released), 'server/db/core')",
    );
    expect(output).not.toContain(
      "contains(fromJSON(needs.release.outputs.paths_released), 'server/svc')",
    );
  });
});

describe('website component templates', () => {
  it('renders package.json.eta with component name and domain', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/website/package.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/website/package.json.eta');
    expect(output).toContain('"@website/api"');
    expect(output).toContain('test.dev');
  });

  // The heading, the page title and the installed app's name: what a visitor reads is the project, not its folder.
  it("names the website after the project, not the component's folder", async () => {
    const website = path.join(TEMPLATES_DIR, 'components/website');
    const read = async (file: string): Promise<unknown> =>
      JSON.parse(await renderTemplate(path.join(website, file), fixtureContext));

    expect(await read('package.json.eta')).toMatchObject({ config: { PROJECT_NAME: 'test-project' } });
    expect(await read('public/site.webmanifest.eta')).toMatchObject({ name: 'test-project', short_name: 'test-project' });
  });

  it('renders @galanov-and-co/i18n as a catalog dependency', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/website/package.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);
    const pkg = JSON.parse(output) as { dependencies?: Record<string, string> };

    expect(pkg.dependencies?.['@galanov-and-co/i18n']).toBe('catalog:');
  });

  it('renders lint-safe locale and SEO imports', async () => {
    const localeRouter = await renderTemplate(
      path.join(TEMPLATES_DIR, 'components/website/src/locale-router.ts'),
      fixtureContext,
    );
    const seoUnit = await renderTemplate(
      path.join(TEMPLATES_DIR, 'components/website/tests/unit/seo.unit.test.ts'),
      fixtureContext,
    );

    expect(localeRouter.indexOf("from '@galanov-and-co/i18n/routing'"))
      .toBeLessThan(localeRouter.indexOf("from './i18n/component-root.ts'"));
    expect(localeRouter.indexOf("from './i18n/component-root.ts'"))
      .toBeLessThan(localeRouter.indexOf("from './i18n/locales.ts'"));
    expect(seoUnit.indexOf("from '../../src/i18n/seo-thresholds.ts'"))
      .toBeLessThan(seoUnit.indexOf("from '../../src/utils/seo'"));
  });

  it('renders psi.config.json.eta with domain + the path its base implies', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/website/psi.config.json.eta');

    // Multi-website: target the per-component path so deploys don't collide.
    const multi = await renderTemplate(tplPath, {
      ...fixtureContext,
      componentName: 'api',
      components: [
        { name: 'api', type: 'website', path: 'website/api' },
        { name: 'admin', type: 'website', path: 'website/admin' },
      ],
    });
    assertNoUnprocessedTags(multi, 'components/website/psi.config.json.eta');
    expect(multi).toContain('test.dev');
    expect(multi).toContain('thresholds');
    expect(multi).toContain('https://test.dev/api/');

    // Sole website: it owns the domain root, so the per-component path would
    // measure a 404. The shared fixture takes this branch (it declares one
    // website), which is why the multi case above builds its own graph.
    const sole = await renderTemplate(tplPath, fixtureContext);
    assertNoUnprocessedTags(sole, 'components/website/psi.config.json.eta');
    expect(sole).toContain('"url": "https://test.dev/en/"');
    expect(sole).not.toContain('https://test.dev/api');
  });

  it('renders Dockerfile.eta with component path (no hardcoded "website/")', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/website/Dockerfile.eta');
    const output = await renderTemplate(tplPath, {
      ...fixtureContext,
      componentName: 'main',
      componentPath: 'website/main',
    });

    assertNoUnprocessedTags(output, 'components/website/Dockerfile.eta');
    expect(output).toContain('WORKDIR /app/website/main');
    // pnpm applies `...` to a directory selector only in braces.
    expect(output.match(/pnpm install --frozen-lockfile .*/g)).toEqual(
      Array(3).fill('pnpm install --frozen-lockfile --filter "{./website/main}..."'),
    );
    expect(output).toContain('COPY website/main/ ./website/main/');
  });

  it('renders astro.config.ts.eta with the base + outDir pair its count implies', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/website/astro.config.ts.eta');

    const multi = await renderTemplate(tplPath, {
      ...fixtureContext,
      componentName: 'main',
      componentPath: 'website/main',
      components: [
        { name: 'main', type: 'website', path: 'website/main' },
        { name: 'admin', type: 'website', path: 'website/admin' },
      ],
    });
    assertNoUnprocessedTags(multi, 'components/website/astro.config.ts.eta');
    expect(multi).toContain("base: '/main'");
    expect(multi).toContain("outDir: 'dist/main/'");

    // The sole-website branch. Both keys, always together — `base` is a
    // serving prefix and `outDir` an output path, and the wrangler `[assets]
    // directory` points at the parent `dist`, so only the pair is coherent.
    const sole = await renderTemplate(tplPath, {
      ...fixtureContext,
      componentName: 'main',
      componentPath: 'website/main',
      components: [{ name: 'main', type: 'website', path: 'website/main' }],
    });
    assertNoUnprocessedTags(sole, 'components/website/astro.config.ts.eta');
    expect(sole).toContain("base: '/',");
    expect(sole).toContain("outDir: 'dist/',");
    expect(sole).not.toContain("base: '/main'");
    expect(sole).not.toContain("outDir: 'dist/main/'");
  });

  /**
   * The wiring, not the resolvers.
   *
   * `src/i18n/document-locale.unit.test.ts` pins `textDirection` and
   * `openGraphLocale` as functions, and pins them well — but nothing held that
   * the layout CALLS them. Reverting `BaseLayout.astro` to
   * `<html lang="en" dir="ltr">` and `locale: 'en_US'` was measured to leave
   * `astro build`, `astro check`, `lint:code`, `seo:check`, `test:unit`,
   * `format:check` and devkit's own `quality:local` all green, with a
   * byte-identical `en` page. Every locale this scaffold ships is `en`-shaped
   * enough that the constants and the derivations agree on the default locale,
   * so no gate that renders one page can tell them apart.
   *
   * The negatives are what carry this: a hardcoded `lang="en"` or `dir="ltr"`
   * reddens here even though it renders identically. Journey 1 states the
   * requirement as "present and DERIVED, not hardcoded", and this is the only
   * instrument that reads the second half.
   */
  it('ships BaseLayout.astro with lang, dir and og:locale derived from the page language', async () => {
    const output = await readFile(
      path.join(TEMPLATES_DIR, 'components/website/src/layouts/BaseLayout.astro'),
      'utf8',
    );

    // The document root reads both values from the page's `locale` prop, never a literal.
    expect(output).toMatch(/<html lang=\{locale\} dir=\{textDirection\(locale\)\}[ >]/);
    expect(output).toMatch(/const \{\s*locale,[^}]*\} = Astro\.props;/);
    expect(output).toContain('locale: openGraphLocale(locale),');

    // The constants this replaced. Each is a revert that renders an identical
    // default-locale page, so each needs its own negative.
    //
    // Anchored to the `<html>` tag, not matched as bare substrings. `lang="en"`
    // as a substring is a false positive waiting for an alternates block: `hreflang="en"`
    // contains it, and the failure message would read as a derivation violation
    // in a diff that added a perfectly correct alternates block. Anchoring is
    // also strictly stronger — it pins the constraint to the document root
    // rather than to two strings that may legitimately appear anywhere else.
    expect(output).not.toMatch(/<html[^>]*\slang="/);
    expect(output).not.toMatch(/<html[^>]*\sdir="/);
    expect(output).not.toContain("locale: 'en_US'");

    // The copy the layout owns resolves through the runtime, and the title goes
    // in as an interpolation argument rather than being concatenated around.
    expect(output).toContain("t('seo.ogImageAlt', { title })");
    expect(output).not.toContain('- Preview Image');

    // The canonical is the page's own URL, re-prefixed with the base, built
    // from the requested path rather than from `Astro.url`.
    expect(output).toContain('Astro.originPathname');
    expect(output).not.toContain('new URL(Astro.url.pathname, Astro.site)');
  });

  it('renders website ci.yml.eta with component name and path', async () => {
    const tplPath = path.join(
      TEMPLATES_DIR,
      '.github/workflows/website/ci.yml.eta',
    );
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, '.github/workflows/website/ci.yml.eta');
    expect(output).toContain('api');
    expect(output).toContain('edge/workers/api');
  });
});

describe('mobile component templates', () => {
  it('renders i18n and FormatJS packages as catalog dependencies', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/mobile/package.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);
    const pkg = JSON.parse(output) as { dependencies?: Record<string, string> };

    for (const dependency of [
      '@galanov-and-co/i18n',
      '@formatjs/intl-getcanonicallocales',
      '@formatjs/intl-locale',
      '@formatjs/intl-pluralrules',
      '@formatjs/intl-numberformat',
      '@formatjs/intl-datetimeformat',
      '@formatjs/intl-relativetimeformat',
      '@formatjs/intl-listformat',
    ]) {
      expect(pkg.dependencies?.[dependency]).toBe('catalog:');
    }
  });
});

describe('website component templates', () => {
  // `gco-i18n sync` writes a web component's per-language format-data module (`src/i18n/intl/<tag>.js`) importing
  // these four FormatJS packages; a website that does not declare them builds a module that resolves nothing, and
  // the preflight refuses it.
  it('renders the FormatJS packages the synced format data imports as catalog dependencies', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/website/package.json.eta');
    const pkg = JSON.parse(await renderTemplate(tplPath, fixtureContext)) as { dependencies?: Record<string, string> };

    for (const dependency of [
      '@formatjs/intl-numberformat',
      '@formatjs/intl-datetimeformat',
      '@formatjs/intl-relativetimeformat',
      '@formatjs/intl-listformat',
    ]) {
      expect(pkg.dependencies?.[dependency]).toBe('catalog:');
    }
  });
});

describe('worker component templates', () => {
  it('renders package.json.eta with component name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/base/package.json.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/worker/base/package.json.eta');
    expect(output).toContain('"@worker/api"');
    expect(output).toContain('wrangler');
  });

  // `@galanov-and-co/i18n/workers` imports these four FormatJS classes (its format data); they are the
  // package's optional peers, so a worker that does not declare them fails to bundle ("Could not resolve").
  it('renders the FormatJS classes the i18n workers entry imports as catalog dependencies', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/base/package.json.eta');
    const pkg = JSON.parse(await renderTemplate(tplPath, { ...fixtureContext, i18n: true })) as {
      dependencies?: Record<string, string>;
    };

    for (const dependency of [
      '@formatjs/intl-numberformat',
      '@formatjs/intl-datetimeformat',
      '@formatjs/intl-relativetimeformat',
      '@formatjs/intl-listformat',
    ]) {
      expect(pkg.dependencies?.[dependency]).toBe('catalog:');
    }
  });

  // A worker without the i18n part carries none of the six i18n packages and no `i18n:*` script.
  it('renders a package.json without the i18n packages or scripts for a worker without the i18n part', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/base/package.json.eta');
    const pkg = JSON.parse(await renderTemplate(tplPath, { ...fixtureContext, i18n: false })) as {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];

    expect(names.filter((name) => name.startsWith('@formatjs/') || name.startsWith('@galanov-and-co/i18n'))).toEqual([]);
    expect(Object.keys(pkg.scripts ?? {}).filter((name) => name.startsWith('i18n:'))).toEqual([]);
  });

  it('renders wrangler.toml.eta with component name and domain', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/base/wrangler.toml.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/worker/base/wrangler.toml.eta');
    expect(output).toContain('name = "test-project-api"');
    expect(output).toContain('test.dev');
    expect(output).toContain('name = "test-project-api-staging"');
    expect(output).toContain('name = "test-project-api-production"');
  });

  it('renders Dockerfile.eta with component path', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/base/Dockerfile.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/worker/base/Dockerfile.eta');
    expect(output).toContain('edge/workers/api');
    expect(output).toContain('wrangler');
  });

  // pnpm applies `...` to a directory selector only in braces. Braced, the install follows the worker's workspace
  // dependencies, its bound `@d1/<db>` among them, so the schema source's `drizzle-orm` is installed with the D1 package.
  it("renders a worker Dockerfile whose install follows the worker's workspace dependencies through a braced selector", async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/base/Dockerfile.eta');
    const install = (output: string): string[] => output.split('\n').filter((line) => line.includes('pnpm install --frozen-lockfile'));
    const d1: DatabaseResource = { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['public'] };
    const postgres: DatabaseResource = { type: 'postgres', name: 'core', path: 'server/postgres/core', schemas: ['core'] };

    for (const databases of [[postgres, d1], [], [postgres]] satisfies DatabaseResource[][]) {
      expect(install(await renderTemplate(tplPath, { ...fixtureContext, databases })), JSON.stringify(databases)).toEqual([
        '    pnpm install --frozen-lockfile --filter "{./edge/workers/api}..."',
      ]);
    }
  });

  it('renders src/index.ts.eta with component name', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/worker/http/src/index.ts.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/worker/http/src/index.ts.eta');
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
    expect(output).toContain('go 1.27');
  });

  it('renders cmd/main.go.eta with orgRepo and component path', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/cmd/main.go.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/go/cmd/main.go.eta');
    expect(output).toContain('test-org/test-project');
    expect(output).toContain('edge/workers/api');
    expect(output).toContain('func main()');
  });

  it('serves the first Go component at /server and a later one under /server/<name>', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/cmd/main.go.eta');
    const components: TemplateContext['components'] = [
      { name: 'web', type: 'go', path: 'server/web' },
      { name: 'billing', type: 'go', path: 'server/billing' },
    ];
    const first = await renderTemplate(tplPath, { ...fixtureContext, componentName: 'web', components });
    const later = await renderTemplate(tplPath, { ...fixtureContext, componentName: 'billing', components });

    expect(first).toContain('const apiPrefix = "/server"\n');
    expect(later).toContain('const apiPrefix = "/server/billing"\n');
    expect(first).not.toContain('"/api');
  });

  it('pkg/testutil/db.go waits with the Postgres module strategy, not the bare port', async () => {
    const output = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/pkg/testutil/db.go.eta'), fixtureContext);

    expect(output).toContain('postgres.BasicWaitStrategies(),');
    expect(output).not.toContain('wait.ForListeningPort');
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

  it('runs go ci.yml.eta on a change to each bound Postgres package, which testutil and sqlc read', async () => {
    const tplPath = path.join(TEMPLATES_DIR, '.github/workflows/go/ci.yml.eta');
    const unbound = await renderTemplate(tplPath, fixtureContext);
    expect(unbound).not.toContain('server/postgres');

    const output = await renderTemplate(tplPath, {
      ...fixtureContext,
      componentDatabases: [
        { type: 'postgres', name: 'main', path: 'server/postgres/main', schemas: ['main'] },
        { type: 'postgres', name: 'audit', path: 'server/postgres/audit', schemas: ['audit'] },
      ],
    });
    assertNoUnprocessedTags(output, '.github/workflows/go/ci.yml.eta');
    const { on } = parseYaml(output) as { on: { pull_request: { paths: string[] } } };
    expect(on.pull_request.paths).toEqual([
      'edge/workers/api/**',
      'server/postgres/main/**',
      'server/postgres/audit/**',
      'packages/openapi/**',
      '.github/workflows/worker-api-ci.yml',
    ]);
  });

  it('renders Dockerfile.eta with component name as binary', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/Dockerfile.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/go/Dockerfile.eta');
    expect(output).toContain('go build -ldflags="-s -w" -o /api ./cmd/...');
    expect(output).toContain('COPY --from=build /api /usr/local/bin/api');
    expect(output).toContain('ENTRYPOINT ["api"]');
  });

  it("pins the Go build image to go.mod's go version, so a cached older image cannot serve the build", async () => {
    const output = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/Dockerfile.eta'), fixtureContext);
    const goMod = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/go.mod.eta'), fixtureContext);
    const goVersion = /^go (\S+)$/m.exec(goMod)?.[1];

    expect(goVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(output).toContain(`FROM --platform=$BUILDPLATFORM golang:${goVersion}-alpine AS base\n`);
  });

  it('renders a Dockerfile whose every ENTRYPOINT is exec form and which puts healthcheck on the PATH', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/Dockerfile.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    // Exec form is a JSON array: the binary is PID 1 and receives SIGTERM.
    const entrypoints = output.split('\n').filter((line) => line.startsWith('ENTRYPOINT'));
    expect(entrypoints).toEqual(['ENTRYPOINT ["api"]']);
    for (const line of entrypoints) {
      expect(JSON.parse(line.slice('ENTRYPOINT'.length).trim())).toEqual(['api']);
    }

    // The hub's stack file runs `healthcheck` in every service's
    // container, the production image and the dev one alike.
    const stages = output.split(/^FROM /m).slice(1);
    const stage = (name: string): string => stages.find((s) => s.split('\n')[0]!.endsWith(` AS ${name}`)) ?? '';
    const copyHealthcheck = 'COPY --chmod=0755 healthcheck /usr/local/bin/healthcheck';
    expect(stage('production')).toContain(copyHealthcheck);
    expect(stage('base')).toContain(copyHealthcheck);
  });

  it('ships a healthcheck script that asks the process its health on 8080', async () => {
    const script = await readFile(path.join(TEMPLATES_DIR, 'components/go/healthcheck'), 'utf-8');

    expect(script.startsWith('#!/bin/sh\n')).toBe(true);
    expect(script).toContain('exec wget -q -O /dev/null -T 2 http://127.0.0.1:8080/health');
  });

  it.each([
    ['with Postgres bound', [{ type: 'postgres' as const, name: 'main', path: 'server/postgres/main', schemas: ['public'] }]],
    ['stateless', []],
  ])('renders a config that refuses the retired DB_*_URL names (%s)', async (_label, componentDatabases) => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/pkg/config/config.go.eta');
    const output = await renderTemplate(tplPath, { ...fixtureContext, componentDatabases });

    assertNoUnprocessedTags(output, 'components/go/pkg/config/config.go.eta');
    expect(output).toContain('var retiredNames = []string{"DB_PRIMARY_URL", "DB_REPLICA_URL"}');
    expect(output).toContain('" is no longer read;');
    // Neither name is read from the environment.
    expect(output).not.toMatch(/env:"DB_(PRIMARY|REPLICA)_URL"/);
    if (componentDatabases.length > 0) {
      expect(output).toContain('PrimaryDBURL = "PRIMARY_DB_URL"');
      expect(output).toContain('reader.Read(PrimaryDBURL)');
    } else {
      expect(output).not.toContain('PrimaryDBURL');
    }
  });

  it('renders a Makefile whose sqlc-check refuses writes and DDL in read_replica.sql', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/Makefile.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    expect(output).toMatch(/^quality: .*\bsqlc-check\b/m);
    expect(output).toContain('SQLC_REPLICA_REFUSED := INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE');
    expect(output).toContain('modules/*/data/queries/read_replica.sql');
  });

  it('renders Makefile.eta with component name as binary + tmp dir', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'components/go/Makefile.eta');
    const output = await renderTemplate(tplPath, fixtureContext);

    assertNoUnprocessedTags(output, 'components/go/Makefile.eta');
    expect(output).toContain('go build -o bin/api ./cmd/...');
    expect(output).toContain('docker build -t api .');
    // openapi-codegen-check's snapshot: a fresh mktemp directory under $TMPDIR, named for the component.
    expect(output).toContain('mktemp -d "$${TMPDIR:-/tmp}/api-gen-check.XXXXXX"');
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
    // Two blocks per module: one package per database handle.
    expect(output).toContain('#         out: modules/<schema>/data/internal/primary');
    expect(output).toContain('#         out: modules/<schema>/data/internal/readreplica');
    expect(output).toContain('#     queries: modules/<schema>/data/queries/read_replica.sql');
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
  schemaName: 'core',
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

  // The schema is exported from its source: no build step, no dist/, and `lint:tsc` type-checks it.
  it('renders a D1 package.json that exports each schema from source and declares lint:tsc, reached by lint:all and quality:local, not build', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'databases/d1/package.json.eta');
    const pkg = JSON.parse(await renderTemplate(tplPath, dbFixtureContext)) as {
      exports?: unknown;
      scripts?: Record<string, string>;
      files?: unknown;
    };

    expect(pkg.exports).toEqual({ './schema/*': './*/schema.ts' });
    expect(pkg.scripts?.['lint:tsc']).toBe('tsc --noEmit -p .');
    // The root's `lint:all` and `quality:local` each run the same script in every package: so both reach the schema.
    expect(pkg.scripts?.['lint:all']).toBe('pnpm lint:tsc');
    expect(pkg.scripts?.['quality:local']).toBe('pnpm lint:all');
    expect(Object.keys(pkg.scripts ?? {}).filter((name) => ['build', 'prebuild', 'prepare'].includes(name))).toEqual([]);
    expect(pkg.files).toBeUndefined();
  });

  it('renders a D1 tsconfig.json that emits nothing and holds no output settings', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'databases/d1/tsconfig.json.eta');
    const output = await renderTemplate(tplPath, dbFixtureContext);
    const tsconfig = JSON.parse(output) as { compilerOptions?: Record<string, unknown>; include?: string[]; exclude?: string[] };

    assertNoUnprocessedTags(output, 'databases/d1/tsconfig.json.eta');
    expect(tsconfig.compilerOptions).toEqual({ noEmit: true });
    expect(tsconfig.include).toEqual(['**/schema.ts']);
    expect(tsconfig.exclude).toEqual(['node_modules']);
  });

  // At the largest `maxTier` the folder holds about 30 MB, and TypeScript's project service turns itself off for a
  // project listing over 20 MB of JavaScript: ESLint then loses the types of every file but the one it lints.
  it("leaves the locale data `sync` writes out of the website's TypeScript project", async () => {
    const tsconfig = JSON.parse(await readFile(path.join(TEMPLATES_DIR, 'components/website/tsconfig.json'), 'utf8')) as {
      exclude?: string[];
    };
    expect(tsconfig.exclude).toContain('src/i18n/intl');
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
    const pkg = JSON.parse(output) as { name: string; scripts: Record<string, string> };
    expect(pkg.name).toBe('@postgres/core');
    // The deployer runs the migration image; no script reaches a remote database.
    expect(pkg.scripts).toEqual({
      'db:migrate:local': 'postgres-migrate local',
      'db:status': 'postgres-migrate status',
      'db:new': 'postgres-migrate new',
      'db:generate': 'postgres-migrate generate',
      'db:check': 'postgres-migrate generate --check',
      'quality:local': 'postgres-migrate generate --check',
    });
  });

  it('renders databases/postgres/Dockerfile.eta as the migration image', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'databases/postgres/Dockerfile.eta');
    const output = await renderTemplate(tplPath, postgresFixtureContext);

    assertNoUnprocessedTags(output, 'databases/postgres/Dockerfile.eta');
    // The builder stage builds the Go migration program the installed postgres-migrate publishes as `go/`, after the
    // install that brings it, so the image runs the release the lockfile pins (toolchain-alignment.test.ts sweeps
    // every template for a goose version).
    const install = output.indexOf('pnpm install --frozen-lockfile --filter "@postgres/core"');
    const source = output.indexOf('RUN src=server/postgres/core/node_modules/@galanov-and-co/postgres-migrate/go;');
    const goMod = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/go.mod.eta'), fixtureContext);
    const goVersion = /^go (\S+)$/m.exec(goMod)?.[1];
    expect(goVersion).toMatch(/^\d+\.\d+\.\d+$/);
    const builder = output.indexOf(
      `FROM --platform=$BUILDPLATFORM golang:${goVersion}-alpine AS migrate-builder\n`,
    );
    const build = output.indexOf(
      'COPY --from=base /migrate-src/ ./\n' +
        'RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /migrate .\n',
    );
    const final = output.indexOf('FROM alpine:3.25\n');
    const binary = output.indexOf('COPY --from=migrate-builder /migrate /usr/local/bin/migrate\n');
    const order = [install, source, builder, build, final, binary];
    expect(order.every((i) => i > -1), JSON.stringify(order)).toBe(true);
    expect(order.every((i, n) => n === 0 || order[n - 1]! < i), JSON.stringify(order)).toBe(true);
    expect(output.match(/^FROM /gm)).toHaveLength(3);
    // A package whose installed postgres-migrate publishes no go/ fails the build, naming the path.
    expect(output).toContain(
      'echo "migration image: $src holds no Go migration program: this image builds the one the installed ' +
        '@galanov-and-co/postgres-migrate publishes there; update @galanov-and-co/postgres-migrate to a release that ' +
        'publishes it" >&2;',
    );
    // The final stage holds the binary and the schema directories alone, run as a non-root user.
    const tail = output.slice(final);
    expect(tail).toContain('USER app\n');
    expect(tail).not.toContain('node_modules');
    expect(tail).not.toContain('pnpm');
    expect(tail).toContain('WORKDIR /app/server/postgres/core\nCOPY --from=base /schemas/ ./\n');
    expect(output).toContain('if [ -f "$dir/schema.sql" ] && [ -d "$dir/migrations" ]; then cp -R "$dir" "/schemas/$(basename "$dir")"; fi;');
    // The entrypoint is the last instruction, so no later CMD or ENTRYPOINT replaces it.
    expect(output.trimEnd().endsWith('ENTRYPOINT ["migrate", "up"]')).toBe(true);
    expect(output).not.toMatch(/^CMD /m);
    // No instruction builds or names goose itself: the program's go.mod does.
    expect(output).not.toMatch(/^(?!#).*goose/m);
    // A project with a Postgres database alone has no packages/ to copy.
    expect(output).not.toMatch(/^COPY packages\//m);
  });

  it('renders databases/postgres-schema/schema.sql.eta as generate writes an empty schema', async () => {
    const tplPath = path.join(TEMPLATES_DIR, 'databases/postgres-schema/schema.sql.eta');
    const output = await renderTemplate(tplPath, postgresFixtureContext);

    assertNoUnprocessedTags(output, 'databases/postgres-schema/schema.sql.eta');
    expect(output.startsWith('-- Generated by postgres-migrate generate from core/migrations/. Do not edit:\n')).toBe(
      true,
    );
    expect(output).toContain('\nCREATE SCHEMA core;\n');
    // The platform creates the schema; the template no longer tells anyone to.
    expect(output).not.toContain('IF NOT EXISTS');
  });
});

describe('go templates read the bound Postgres database package', () => {
  const goContext: TemplateContext = { ...fixtureContext, componentName: 'api', componentPath: 'server/api' };
  const bound: TemplateContext = {
    ...goContext,
    componentDatabases: [{ type: 'postgres', name: 'main', path: 'server/postgres/main', schemas: ['main'] }],
  };

  it('Makefile: the migrate targets create each schema, then run goose with the table inside it', async () => {
    const output = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/Makefile.eta'), bound);

    assertNoUnprocessedTags(output, 'components/go/Makefile.eta');
    expect(output).toContain('DB_DIR := ../../server/postgres/main\n');
    const schemasLine = output.split('\n').find((l) => l.startsWith('SCHEMAS := '));
    expect(schemasLine).toBe(
      'SCHEMAS := $(sort $(foreach d,$(patsubst %/migrations,%,$(wildcard $(DB_DIR)/*/migrations)),$(if $(wildcard $(d)/schema.sql),$(notdir $(d)))))',
    );
    const up = output.slice(output.indexOf('migrate-up:'), output.indexOf('migrate-down:'));
    const create = up.indexOf('CREATE SCHEMA IF NOT EXISTS $$schema');
    const goose = up.indexOf('$(GOOSE) -dir $(DB_DIR)/$$schema/migrations -table $$schema.goose_version');
    expect(create, 'migrate-up creates the schema').toBeGreaterThan(-1);
    expect(goose, 'migrate-up runs goose after creating the schema').toBeGreaterThan(create);
    // The CLI pin is the installed postgres-migrate's, read at make time (dev-db-url.integration.test.ts runs it).
    expect(output).toContain(
      'GOOSE_VERSION_FILE := $(DB_DIR)/node_modules/@galanov-and-co/postgres-migrate/goose-version\n' +
        'GOOSE_VERSION := $(shell cat $(GOOSE_VERSION_FILE) 2>/dev/null)\n' +
        'GOOSE ?= go run github.com/pressly/goose/v3/cmd/goose@$(GOOSE_VERSION)\n',
    );
    for (const target of ['migrate-up', 'migrate-down', 'migrate-status']) {
      expect(output, `${target} needs the pin`).toMatch(new RegExp(`^${target}: migrate-db-url-set migrate-goose-version ##`, 'm'));
    }
    // Every goose call goes through the pin; migrate-new writes its file itself (go-migrate-new.integration.test.ts).
    expect(output.match(/^\t+goose /gm), 'no target runs an unpinned goose from PATH').toBeNull();
    expect(output).not.toContain(' create $(SCHEMA)');
    expect(output).not.toContain('data/migrations');
  });

  it('Makefile: an unbound service has no database package to migrate', async () => {
    const output = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/Makefile.eta'), goContext);

    assertNoUnprocessedTags(output, 'components/go/Makefile.eta');
    expect(output).not.toContain('DB_DIR');
    expect(output).toContain('No Postgres database is bound to api');
  });

  it('pkg/testutil/db.go: migrates the database package, creating each schema first', async () => {
    const output = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/pkg/testutil/db.go.eta'), bound);

    assertNoUnprocessedTags(output, 'components/go/pkg/testutil/db.go.eta');
    expect(output).toContain('const databasePackage = "../../server/postgres/main"');
    const create = output.indexOf('"CREATE SCHEMA IF NOT EXISTS "+pgx.Identifier{schema}.Sanitize()');
    expect(create).toBeGreaterThan(-1);
    expect(output.indexOf('runSchemaMigrations(t, db, schema, migrationsDir)')).toBeGreaterThan(create);
    expect(output).toContain('goose.SetTableName(fmt.Sprintf("%s.goose_version", schema))');
    expect(output).not.toContain('"modules"');
  });

  it('Makefile: SCHEMAS is every directory holding both schema.sql and migrations/, as postgres-migrate reads it', async () => {
    const output = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/Makefile.eta'), bound);
    const schemasLine = output.split('\n').find((l) => l.startsWith('SCHEMAS := '))!;
    const root = mkdtempSync(path.join(tmpdir(), 'gco-makefile-schemas-'));
    try {
      for (const [dir, files] of Object.entries({
        main: ['schema.sql', 'migrations/'],
        billing: ['schema.sql', 'migrations/'],
        drafts: ['migrations/'],
        notes: ['schema.sql'],
      })) {
        for (const f of files) {
          const p = path.join(root, dir, f);
          if (f.endsWith('/')) mkdirSync(p, { recursive: true });
          else {
            mkdirSync(path.dirname(p), { recursive: true });
            writeFileSync(p, '');
          }
        }
      }
      const makefile = `DB_DIR := ${root}\n${schemasLine}\nprint:\n\t@echo $(SCHEMAS)\n`;
      const r = spawnSync('make', ['-s', '-f', '-', 'print'], { input: makefile, encoding: 'utf-8' });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout.trim()).toBe('billing main');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('pkg/testutil/db.go: a schema directory holds schema.sql and migrations/', async () => {
    const output = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/pkg/testutil/db.go.eta'), bound);

    expect(output).toContain('os.Stat(filepath.Join(dbDir, entry.Name(), "schema.sql"))');
  });

  it('pkg/testutil/db.go: an unbound service migrates nothing', async () => {
    const output = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/pkg/testutil/db.go.eta'), goContext);

    assertNoUnprocessedTags(output, 'components/go/pkg/testutil/db.go.eta');
    expect(output).toContain('const databasePackage = ""');
  });

  it('sqlc.yaml: the example reads the schema.sql of the bound database package', async () => {
    const output = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/sqlc.yaml.eta'), bound);

    assertNoUnprocessedTags(output, 'components/go/sqlc.yaml.eta');
    expect(output).toContain('#     schema: ../../server/postgres/main/main/schema.sql');
    expect(output).toContain('#   - name: main_primary\n');
    expect(output).toContain('#     queries: modules/main/data/queries/read_replica.sql\n');
    expect(output).not.toContain('core');
  });

  it('sqlc.yaml: an unbound service names the schema as a placeholder', async () => {
    const output = await renderTemplate(path.join(TEMPLATES_DIR, 'components/go/sqlc.yaml.eta'), goContext);

    expect(output).toContain('#     schema: ../../server/postgres/<db>/<schema>/schema.sql');
  });
});
