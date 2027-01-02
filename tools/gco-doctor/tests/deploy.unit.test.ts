import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Component, ProjectManifest } from '../src/manifest.js';
import { deployRule } from '../src/rules/deploy.js';
import type { RuleResult } from '../src/types.js';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-deploy-rule-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const WEBSITE: Component = { type: 'website', name: 'web', path: 'website/web' };
const WORKER: Component = { type: 'worker', name: 'api', path: 'edge/workers/api' };

function manifest(...components: Component[]): ProjectManifest {
  return {
    name: 'demo',
    spec: {
      org: 'galanov-and-co',
      domain: 'demo.dev',
      i18n: { defaultLocale: 'en', locales: ['en'] },
      components,
      databases: [],
    },
  };
}

function write(component: Component, file: string, text: string): void {
  const dir = path.join(root, component.path);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
}

function sitePackage(prod = 'https://demo.dev', staging = 'https://staging.demo.dev'): string {
  return JSON.stringify({ name: '@website/web', config: { PROD_SITE_URL: prod, STAGING_SITE_URL: staging } });
}

/** The shape a scaffolded website's mode switch writes, with overridable env bodies. */
function wrangler(options: { top?: string; staging?: string; production?: string } = {}): string {
  return [
    'name = "demo-web"',
    'main = "src/locale-router.ts"',
    'workers_dev = false',
    'preview_urls = false',
    options.top ?? '',
    '',
    '[assets]',
    'directory = "dist"',
    '',
    '[env.staging]',
    'name = "demo-web-staging"',
    options.staging ??
      'workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "staging.demo.dev/*", zone_name = "demo.dev" } ]',
    '',
    '[env.production]',
    'name = "demo-web-production"',
    options.production ??
      'workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "demo.dev/*", zone_name = "demo.dev" } ]',
    '',
  ].join('\n');
}

/** Production routes that serve only the website's path prefix, as several websites sharing a host do. */
const PREFIX_ONLY =
  'workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "demo.dev/web", zone_name = "demo.dev" }, { pattern = "demo.dev/web/*", zone_name = "demo.dev" } ]';

/** A production caller of the shared deploy passing `verifyUrl`; `websitePath` null passes no `website-path`. */
function caller(file: string, verifyUrl: string, websitePath: string | null = WEBSITE.path): void {
  const dir = path.join(root, '.github', 'workflows');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, file),
    [
      'on: workflow_dispatch',
      'jobs:',
      '  deploy:',
      '    uses: galanov-and-co/gco-devkit/.github/workflows/gco-website-deploy-production.yml@v1',
      '    with:',
      ...(websitePath === null ? [] : [`      website-path: ${websitePath}`]),
      `      verify-url: ${JSON.stringify(verifyUrl)}`,
      '    secrets: inherit',
      '',
    ].join('\n'),
  );
}

const run = (...components: Component[]): Promise<RuleResult[]> =>
  deployRule.run(root, manifest(...components));

const errors = (results: RuleResult[]): string[] =>
  results.filter((r) => (r.severity ?? 'error') === 'error').map((r) => r.message);
const warnings = (results: RuleResult[]): string[] =>
  results.filter((r) => r.severity === 'warn').map((r) => r.message);

describe('deploy rule — a conforming config', () => {
  it('reports nothing for a website and a Worker that route both environments', async () => {
    write(WEBSITE, 'wrangler.toml', wrangler());
    write(WEBSITE, 'package.json', sitePackage());
    write(WORKER, 'wrangler.toml', wrangler({ top: '' }).replace(/demo\.dev\/\*/g, 'demo.dev/api/*'));
    expect(await run(WEBSITE, WORKER)).toEqual([]);
  });

  it('reports nothing for a Worker with no route in either environment: an HTTP worker, and a host', async () => {
    const noRoutes = wrangler({ staging: 'workers_dev = false\npreview_urls = false', production: 'workers_dev = false\npreview_urls = false\nroutes = []' });
    write(WORKER, 'wrangler.toml', noRoutes);
    expect(await run(WORKER)).toEqual([]);

    const HOST: Component = { type: 'worker', name: 'tenant', path: 'edge/workers/tenant' };
    write(HOST, 'wrangler.toml', `${noRoutes}\n[exports.Tenant]\ntype = "durable-object"\nstorage = "sqlite"\n`);
    expect(await run(HOST)).toEqual([]);
  });

  it('still refuses a route-less environment that publishes the Worker on workers.dev', async () => {
    write(WORKER, 'wrangler.toml', wrangler({ staging: 'workers_dev = true\npreview_urls = false' }));
    expect(errors(await run(WORKER))).toEqual(['[env.staging] workers_dev is true']);
  });

  it('accepts several routes, and a wildcard host and path matching the site root', async () => {
    write(
      WEBSITE,
      'wrangler.toml',
      wrangler({
        production:
          'workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "demo.dev/web/*", zone_name = "demo.dev" }, { pattern = "*demo.dev/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(WEBSITE, 'package.json', sitePackage('https://www.demo.dev'));
    expect(await run(WEBSITE)).toEqual([]);
  });

  it('reads an environment `route` table as a one-entry `routes`, as the route guard does', async () => {
    write(
      WEBSITE,
      'wrangler.toml',
      wrangler({
        production:
          'workers_dev = false\npreview_urls = false\nroute = { pattern = "demo.dev/*", zone_name = "demo.dev" }',
      }),
    );
    write(WEBSITE, 'package.json', sitePackage());
    expect(await run(WEBSITE)).toEqual([]);
  });

  it('takes workers_dev and preview_urls from the top level when an environment omits them', async () => {
    write(
      WEBSITE,
      'wrangler.toml',
      wrangler({
        staging: 'routes = [ { pattern = "staging.demo.dev/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(WEBSITE, 'package.json', sitePackage());
    expect(await run(WEBSITE)).toEqual([]);
  });

  it('skips go and mobile components', async () => {
    expect(
      await run(
        { type: 'go', name: 'svc', path: 'services/svc' },
        { type: 'mobile', name: 'app', path: 'mobile/app' },
      ),
    ).toEqual([]);
  });
});

describe('deploy rule — each listed violation is an error', () => {
  it('a top-level `routes` or `route`', async () => {
    write(
      WEBSITE,
      'wrangler.toml',
      wrangler({ top: 'routes = [ { pattern = "demo.dev/*", zone_name = "demo.dev" } ]' }),
    );
    write(WEBSITE, 'package.json', sitePackage());
    const results = await run(WEBSITE);
    expect(errors(results)).toEqual([
      'Top-level `routes` is inherited by every environment, so staging would claim the production hosts',
    ]);
    expect(results[0]?.line).toBe(5);

    write(WEBSITE, 'wrangler.toml', wrangler({ top: 'route = "demo.dev/*"' }));
    expect(errors(await run(WEBSITE))).toEqual([
      'Top-level `route` is inherited by every environment, so staging would claim the production hosts',
    ]);
  });

  it('an environment with no table at all', async () => {
    write(WORKER, 'wrangler.toml', 'name = "api"\nworkers_dev = false\npreview_urls = false\n');
    expect(errors(await run(WORKER))).toEqual(['No [env.staging]', 'No [env.production]']);
  });

  it('a bare-string route, an env `route`, `custom_domain`, `zone_id`, or a missing key', async () => {
    write(
      WEBSITE,
      'wrangler.toml',
      wrangler({
        production: [
          'workers_dev = false',
          'preview_urls = false',
          'route = "demo.dev/b/*"',
          'routes = [ "demo.dev/*", { pattern = "demo.dev", custom_domain = true }, { pattern = "demo.dev/a/*", zone_id = "abc" }, { zone_name = "demo.dev" }, { pattern = "demo.dev/c/*", zone_name = "demo.dev", custom_domain = false } ]',
        ].join('\n'),
      }),
    );
    write(WEBSITE, 'package.json', sitePackage());
    expect(errors(await run(WEBSITE))).toEqual([
      '[env.production] declares both `route` and `routes`',
      '[env.production] route "demo.dev/*" is a bare string',
      '[env.production] route demo.dev is a custom domain',
      '[env.production] route demo.dev has no `zone_name`',
      '[env.production] route demo.dev/a/* uses `zone_id`',
      '[env.production] route demo.dev/a/* has no `zone_name`',
      '[env.production] has a route with no string `pattern`',
      '[env.production] route "demo.dev/b/*" is a bare string',
    ]);
  });

  it('workers_dev or preview_urls not false, in the environment or inherited', async () => {
    write(
      WEBSITE,
      'wrangler.toml',
      wrangler({
        production:
          'workers_dev = true\nroutes = [ { pattern = "demo.dev/*", zone_name = "demo.dev" } ]',
        // Drops the first, top-level, `preview_urls`, so production inherits nothing.
      }).replace(/^preview_urls = false\n/m, ''),
    );
    write(WEBSITE, 'package.json', sitePackage());
    expect(errors(await run(WEBSITE))).toEqual([
      '[env.production] workers_dev is true',
      '[env.production] preview_urls is not set',
    ]);
  });

  it('the PROD_SITE_URL host served by no production route', async () => {
    write(WEBSITE, 'wrangler.toml', wrangler());
    write(WEBSITE, 'package.json', sitePackage('https://www.demo.dev'));
    const results = await run(WEBSITE);
    expect(errors(results)).toEqual([
      'config.PROD_SITE_URL host www.demo.dev is served by no [env.production] route (demo.dev/*)',
    ]);
    expect(results[0]?.line).toBe(16);
  });

  it('a website whose production environment declares no route: PROD_SITE_URL is served by none', async () => {
    write(WEBSITE, 'wrangler.toml', wrangler({ production: 'workers_dev = false\npreview_urls = false' }));
    write(WEBSITE, 'package.json', sitePackage());
    const results = await run(WEBSITE);
    expect(errors(results)).toEqual(['config.PROD_SITE_URL host demo.dev is served by no [env.production] route']);
    expect(results[0]?.line).toBe(16);
  });

  it('a PROD_SITE_URL that is missing, not a URL, or not an origin', async () => {
    write(WEBSITE, 'wrangler.toml', wrangler());
    for (const [config, message] of [
      [{}, 'config.PROD_SITE_URL is not set'],
      [{ PROD_SITE_URL: 'demo.dev' }, 'config.PROD_SITE_URL demo.dev is not a URL'],
      [{ PROD_SITE_URL: 'https://demo.dev/web' }, 'config.PROD_SITE_URL https://demo.dev/web is not an origin'],
    ] as const) {
      write(WEBSITE, 'package.json', JSON.stringify({ name: '@website/web', config }));
      const results = await run(WEBSITE);
      expect(errors(results)).toEqual([message]);
      expect(results[0]?.file).toBe('package.json');
    }
  });

  it('a wrangler.toml that does not parse, and a Worker with none', async () => {
    write(WEBSITE, 'wrangler.toml', 'name = "demo-web\n');
    write(WEBSITE, 'package.json', sitePackage());
    const parsed = errors(await run(WEBSITE));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatch(/^wrangler\.toml does not parse: /);

    expect(errors(await run(WORKER))).toEqual(['No wrangler.toml']);
  });
});

describe('deploy rule — warnings', () => {
  it('the STAGING_SITE_URL host served by no staging route is a warning only', async () => {
    write(
      WEBSITE,
      'wrangler.toml',
      wrangler({
        staging:
          'workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "auth-staging.demo.dev/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(WEBSITE, 'package.json', sitePackage());
    const results = await run(WEBSITE);
    expect(errors(results)).toEqual([]);
    expect(warnings(results)).toEqual([
      'config.STAGING_SITE_URL host staging.demo.dev is served by no [env.staging] route (auth-staging.demo.dev/*)',
    ]);
  });

  it('a production host served only under a path prefix: the verify fetches `/`', async () => {
    write(
      WEBSITE,
      'wrangler.toml',
      wrangler({
        production:
          'workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "demo.dev/web", zone_name = "demo.dev" }, { pattern = "demo.dev/web/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(WEBSITE, 'package.json', sitePackage());
    const results = await run(WEBSITE);
    expect(errors(results)).toEqual([]);
    expect(warnings(results)).toEqual([
      'The production verify fetches https://demo.dev/ (config.PROD_SITE_URL), which no [env.production] route serves (demo.dev/web, demo.dev/web/*)',
    ]);
  });

  it('a production caller verify-url whose path no production route serves', async () => {
    write(WEBSITE, 'wrangler.toml', wrangler({ production: PREFIX_ONLY }));
    write(WEBSITE, 'package.json', sitePackage());
    caller('web-deploy-production.yml', 'https://demo.dev/admin/');
    const results = await run(WEBSITE);
    expect(errors(results)).toEqual([]);
    expect(warnings(results)).toEqual([
      'The production verify fetches https://demo.dev/admin/ (verify-url in .github/workflows/web-deploy-production.yml), which no [env.production] route serves (demo.dev/web, demo.dev/web/*)',
    ]);
  });

  it('a website before its first mode switch, and a JSON config', async () => {
    expect(await run(WEBSITE)).toEqual([
      {
        resource: 'website/web',
        file: 'wrangler.toml',
        message: 'No wrangler.toml or cloudflare.config.ts: the website has not chosen a mode yet',
        action: 'Run `pnpm mode:static` or `pnpm mode:ssr` to write one, then commit everything the switch changed',
        severity: 'warn',
      },
    ]);

    write(WORKER, 'wrangler.jsonc', '{}');
    expect(warnings(await run(WORKER))).toEqual([
      'wrangler.jsonc is not checked; the deploy rule reads wrangler.toml',
    ]);
  });
});

describe('deploy rule — a JSON config beside the wrangler.toml', () => {
  it.each(['wrangler.json', 'wrangler.jsonc'])('%s is an error, since wrangler deploys it instead', async (name) => {
    write(WORKER, 'wrangler.toml', wrangler());
    write(WORKER, name, '{}');
    const results = await run(WORKER);
    expect(errors(results)).toEqual([
      `wrangler deploys ${name}, not the wrangler.toml beside it, and only wrangler.toml is checked`,
    ]);
    expect(results[0]?.file).toBe(name);
  });
});

describe('deploy rule — the production verify URL', () => {
  it("reads the caller's verify-url: a path the production routes serve passes", async () => {
    write(WEBSITE, 'wrangler.toml', wrangler({ production: PREFIX_ONLY }));
    write(WEBSITE, 'package.json', sitePackage());
    caller('web-deploy-production.yml', 'https://demo.dev/web/');
    expect(await run(WEBSITE)).toEqual([]);
    caller('web-deploy-production.yml', 'https://demo.dev/web');
    expect(await run(WEBSITE)).toEqual([]);
  });

  it('reads a caller that passes no website-path as the shared deploy does: `website`', async () => {
    const website: Component = { ...WEBSITE, path: 'website' };
    write(website, 'wrangler.toml', wrangler({ production: PREFIX_ONLY }));
    write(website, 'package.json', sitePackage());
    caller('web.yml', 'https://demo.dev/web/', null);
    expect(await run(website)).toEqual([]);
    // Another website's path is not that default.
    write(WEBSITE, 'wrangler.toml', wrangler({ production: PREFIX_ONLY }));
    write(WEBSITE, 'package.json', sitePackage());
    expect(warnings(await run(WEBSITE))).toHaveLength(1);
  });

  it('ignores a caller for another website, and a verify-url expression it cannot read', async () => {
    write(WEBSITE, 'wrangler.toml', wrangler({ production: PREFIX_ONLY }));
    write(WEBSITE, 'package.json', sitePackage());
    caller('other.yml', 'https://demo.dev/web/', 'website/other');
    caller('web.yml', '${{ inputs.url }}');
    expect(warnings(await run(WEBSITE))).toEqual([
      'The production verify fetches https://demo.dev/ (config.PROD_SITE_URL), which no [env.production] route serves (demo.dev/web, demo.dev/web/*)',
    ]);
  });

  it('a verify-url on an unrouted host, or with a query, is an error', async () => {
    write(WEBSITE, 'wrangler.toml', wrangler());
    write(WEBSITE, 'package.json', sitePackage());
    caller('web.yml', 'https://other.dev/web/');
    expect(errors(await run(WEBSITE))).toEqual([
      'verify-url host other.dev (.github/workflows/web.yml) is served by no [env.production] route (demo.dev/*)',
    ]);
    caller('web.yml', 'https://demo.dev/web/?x=1');
    const results = await run(WEBSITE);
    expect(errors(results)).toEqual(['verify-url https://demo.dev/web/?x=1 is not an origin, or an origin and a path']);
    expect(results[0]?.file).toBe('.github/workflows/web.yml');
  });
});

describe('deploy rule — route forms and published hosts', () => {
  it('an environment declaring both `route` and `routes` is an error, even when both are well formed', async () => {
    write(
      WEBSITE,
      'wrangler.toml',
      wrangler({
        production:
          'workers_dev = false\npreview_urls = false\nroute = { pattern = "demo.dev/*", zone_name = "demo.dev" }\nroutes = [ { pattern = "demo.dev/web/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(WEBSITE, 'package.json', sitePackage());
    expect(errors(await run(WEBSITE))).toEqual(['[env.production] declares both `route` and `routes`']);
  });

  it('an empty or blank `zone_name` counts as missing', async () => {
    for (const zone of ['', '  ']) {
      write(
        WEBSITE,
        'wrangler.toml',
        wrangler({
          production: `workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "demo.dev/*", zone_name = "${zone}" } ]`,
        }),
      );
      write(WEBSITE, 'package.json', sitePackage());
      expect(errors(await run(WEBSITE))).toEqual(['[env.production] route demo.dev/* has no `zone_name`']);
    }
  });

  it('matches hosts case-insensitively and reads a pattern with a scheme', async () => {
    write(
      WEBSITE,
      'wrangler.toml',
      wrangler({
        production:
          'workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "https://DEMO.dev/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(WEBSITE, 'package.json', sitePackage('https://Demo.DEV'));
    expect(await run(WEBSITE)).toEqual([]);
  });

  it('staging workers_dev or preview_urls not false, a quoted string named as written', async () => {
    write(
      WEBSITE,
      'wrangler.toml',
      wrangler({
        staging:
          'workers_dev = "false"\npreview_urls = true\nroutes = [ { pattern = "staging.demo.dev/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(WEBSITE, 'package.json', sitePackage());
    expect(errors(await run(WEBSITE))).toEqual([
      '[env.staging] workers_dev is "false"',
      '[env.staging] preview_urls is true',
    ]);
  });
});

/** An SSR website's `cloudflare.config.ts` in the shape the template writes, with overridable mode bodies. */
function cloudflareConfig(options: { staging?: string; production?: string } = {}): string {
  const staging =
    options.staging ?? "triggers: [triggers.fetch({ pattern: 'staging.demo.dev/*', zone: 'demo.dev' })]";
  const production = options.production ?? "triggers: [triggers.fetch({ pattern: 'demo.dev/*', zone: 'demo.dev' })]";
  return [
    "import { bindings, defineConfig, triggers } from 'cf/config';",
    '',
    'const worker = {',
    "  entrypoint: '@astrojs/cloudflare/entrypoints/server',",
    '  workersDev: false,',
    '  previewUrls: false,',
    '  env: { ASSETS: bindings.assets() },',
    '};',
    '',
    'export default defineConfig(({ mode }) => {',
    '  switch (mode) {',
    "    case 'development':",
    "      return { worker: { ...worker, name: 'demo-web' } };",
    "    case 'staging':",
    `      return { worker: { ...worker, name: 'demo-web-staging', ${staging} } };`,
    "    case 'production':",
    `      return { worker: { ...worker, name: 'demo-web-production', ${production} } };`,
    '    default:',
    "      throw new Error('unknown mode ' + mode);",
    '  }',
    '});',
    '',
  ].join('\n');
}

describe("deploy rule — an SSR website's cloudflare.config.ts", () => {
  it('passes the template shape, resolving each mode', async () => {
    write(WEBSITE, 'package.json', sitePackage());
    write(WEBSITE, 'cloudflare.config.ts', cloudflareConfig());
    expect(await run(WEBSITE)).toEqual([]);
  });

  it("reports a route with no zone, a published host and a site URL no route serves, in the file's words", async () => {
    write(WEBSITE, 'package.json', sitePackage('https://www.demo.dev'));
    write(
      WEBSITE,
      'cloudflare.config.ts',
      cloudflareConfig({ staging: "workersDev: true, triggers: [triggers.fetch({ pattern: 'staging.demo.dev/*' })]" }),
    );
    const results = await run(WEBSITE);
    expect(new Set(results.map((result) => result.file))).toEqual(new Set(['cloudflare.config.ts']));
    expect(errors(results)).toEqual([
      '`staging` route staging.demo.dev/* has no `zone`',
      '`staging` workersDev is true',
      expect.stringContaining('www.demo.dev'),
    ]);
  });

  it('reports a file that does not resolve', async () => {
    write(WEBSITE, 'package.json', sitePackage());
    write(WEBSITE, 'cloudflare.config.ts', "export default { worker: 'none' };\n");
    expect(errors(await run(WEBSITE))).toEqual([
      "cloudflare.config.ts does not resolve: cloudflare.config.ts does not import 'cf/config'",
    ]);
  });
});
