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

const FRONTEND: Component = { type: 'frontend', name: 'web', path: 'frontend/web' };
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
  return JSON.stringify({ name: '@frontend/web', config: { PROD_SITE_URL: prod, STAGING_SITE_URL: staging } });
}

/** The shape a scaffolded frontend's mode switch writes, with overridable env bodies. */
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

/** Production routes that serve only the frontend's path prefix, as several frontends sharing a host do. */
const PREFIX_ONLY =
  'workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "demo.dev/web", zone_name = "demo.dev" }, { pattern = "demo.dev/web/*", zone_name = "demo.dev" } ]';

/** A production caller of the shared deploy, as the scaffold writes one, passing `verifyUrl`. */
function caller(file: string, verifyUrl: string, frontendPath = FRONTEND.path): void {
  const dir = path.join(root, '.github', 'workflows');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, file),
    [
      'on: workflow_dispatch',
      'jobs:',
      '  deploy:',
      '    uses: galanov-and-co/gco-devkit/.github/workflows/gco-frontend-deploy-production.yml@v1',
      '    with:',
      `      frontend-path: ${frontendPath}`,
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
  it('reports nothing for a frontend and a Worker that route both environments', async () => {
    write(FRONTEND, 'wrangler.toml', wrangler());
    write(FRONTEND, 'package.json', sitePackage());
    write(WORKER, 'wrangler.toml', wrangler({ top: '' }).replace(/demo\.dev\/\*/g, 'demo.dev/api/*'));
    expect(await run(FRONTEND, WORKER)).toEqual([]);
  });

  it('accepts several routes, and a wildcard host and path matching the site root', async () => {
    write(
      FRONTEND,
      'wrangler.toml',
      wrangler({
        production:
          'workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "demo.dev/web/*", zone_name = "demo.dev" }, { pattern = "*demo.dev/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(FRONTEND, 'package.json', sitePackage('https://www.demo.dev'));
    expect(await run(FRONTEND)).toEqual([]);
  });

  it('reads an environment `route` table as a one-entry `routes`, as the route guard does', async () => {
    write(
      FRONTEND,
      'wrangler.toml',
      wrangler({
        production:
          'workers_dev = false\npreview_urls = false\nroute = { pattern = "demo.dev/*", zone_name = "demo.dev" }',
      }),
    );
    write(FRONTEND, 'package.json', sitePackage());
    expect(await run(FRONTEND)).toEqual([]);
  });

  it('takes workers_dev and preview_urls from the top level when an environment omits them', async () => {
    write(
      FRONTEND,
      'wrangler.toml',
      wrangler({
        staging: 'routes = [ { pattern = "staging.demo.dev/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(FRONTEND, 'package.json', sitePackage());
    expect(await run(FRONTEND)).toEqual([]);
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
      FRONTEND,
      'wrangler.toml',
      wrangler({ top: 'routes = [ { pattern = "demo.dev/*", zone_name = "demo.dev" } ]' }),
    );
    write(FRONTEND, 'package.json', sitePackage());
    const results = await run(FRONTEND);
    expect(errors(results)).toEqual([
      'Top-level `routes` is inherited by every environment, so staging would claim the production hosts',
    ]);
    expect(results[0]?.line).toBe(5);

    write(FRONTEND, 'wrangler.toml', wrangler({ top: 'route = "demo.dev/*"' }));
    expect(errors(await run(FRONTEND))).toEqual([
      'Top-level `route` is inherited by every environment, so staging would claim the production hosts',
    ]);
  });

  it('an environment with no routes, or with no table at all', async () => {
    write(FRONTEND, 'wrangler.toml', wrangler({ staging: 'workers_dev = false\npreview_urls = false' }));
    write(FRONTEND, 'package.json', sitePackage());
    expect(errors(await run(FRONTEND))).toEqual(['[env.staging] declares no routes']);

    write(
      FRONTEND,
      'wrangler.toml',
      wrangler({ staging: 'workers_dev = false\npreview_urls = false\nroutes = []' }),
    );
    expect(errors(await run(FRONTEND))).toEqual(['[env.staging] declares no routes']);

    write(WORKER, 'wrangler.toml', 'name = "api"\nworkers_dev = false\npreview_urls = false\n');
    expect(errors(await run(WORKER))).toEqual(['No [env.staging]', 'No [env.production]']);
  });

  it('a bare-string route, an env `route`, `custom_domain`, `zone_id`, or a missing key', async () => {
    write(
      FRONTEND,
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
    write(FRONTEND, 'package.json', sitePackage());
    expect(errors(await run(FRONTEND))).toEqual([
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
      FRONTEND,
      'wrangler.toml',
      wrangler({
        production:
          'workers_dev = true\nroutes = [ { pattern = "demo.dev/*", zone_name = "demo.dev" } ]',
        // Drops the first, top-level, `preview_urls`, so production inherits nothing.
      }).replace(/^preview_urls = false\n/m, ''),
    );
    write(FRONTEND, 'package.json', sitePackage());
    expect(errors(await run(FRONTEND))).toEqual([
      '[env.production] workers_dev is true',
      '[env.production] preview_urls is not set',
    ]);
  });

  it('the PROD_SITE_URL host served by no production route', async () => {
    write(FRONTEND, 'wrangler.toml', wrangler());
    write(FRONTEND, 'package.json', sitePackage('https://www.demo.dev'));
    const results = await run(FRONTEND);
    expect(errors(results)).toEqual([
      'config.PROD_SITE_URL host www.demo.dev is served by no [env.production] route (demo.dev/*)',
    ]);
    expect(results[0]?.line).toBe(16);
  });

  it('a PROD_SITE_URL that is missing, not a URL, or not an origin', async () => {
    write(FRONTEND, 'wrangler.toml', wrangler());
    for (const [config, message] of [
      [{}, 'config.PROD_SITE_URL is not set'],
      [{ PROD_SITE_URL: 'demo.dev' }, 'config.PROD_SITE_URL demo.dev is not a URL'],
      [{ PROD_SITE_URL: 'https://demo.dev/web' }, 'config.PROD_SITE_URL https://demo.dev/web is not an origin'],
    ] as const) {
      write(FRONTEND, 'package.json', JSON.stringify({ name: '@frontend/web', config }));
      const results = await run(FRONTEND);
      expect(errors(results)).toEqual([message]);
      expect(results[0]?.file).toBe('package.json');
    }
  });

  it('a wrangler.toml that does not parse, and a Worker with none', async () => {
    write(FRONTEND, 'wrangler.toml', 'name = "demo-web\n');
    write(FRONTEND, 'package.json', sitePackage());
    const parsed = errors(await run(FRONTEND));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatch(/^wrangler\.toml does not parse: /);

    expect(errors(await run(WORKER))).toEqual(['No wrangler.toml']);
  });
});

describe('deploy rule — warnings', () => {
  it('the STAGING_SITE_URL host served by no staging route is a warning only', async () => {
    write(
      FRONTEND,
      'wrangler.toml',
      wrangler({
        staging:
          'workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "auth-staging.demo.dev/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(FRONTEND, 'package.json', sitePackage());
    const results = await run(FRONTEND);
    expect(errors(results)).toEqual([]);
    expect(warnings(results)).toEqual([
      'config.STAGING_SITE_URL host staging.demo.dev is served by no [env.staging] route (auth-staging.demo.dev/*)',
    ]);
  });

  it('a production host served only under a path prefix: the verify fetches `/`', async () => {
    write(
      FRONTEND,
      'wrangler.toml',
      wrangler({
        production:
          'workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "demo.dev/web", zone_name = "demo.dev" }, { pattern = "demo.dev/web/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(FRONTEND, 'package.json', sitePackage());
    const results = await run(FRONTEND);
    expect(errors(results)).toEqual([]);
    expect(warnings(results)).toEqual([
      'The production verify fetches https://demo.dev/ (config.PROD_SITE_URL), which no [env.production] route serves (demo.dev/web, demo.dev/web/*)',
    ]);
  });

  it('a production caller verify-url whose path no production route serves', async () => {
    write(FRONTEND, 'wrangler.toml', wrangler({ production: PREFIX_ONLY }));
    write(FRONTEND, 'package.json', sitePackage());
    caller('web-deploy-production.yml', 'https://demo.dev/admin/');
    const results = await run(FRONTEND);
    expect(errors(results)).toEqual([]);
    expect(warnings(results)).toEqual([
      'The production verify fetches https://demo.dev/admin/ (verify-url in .github/workflows/web-deploy-production.yml), which no [env.production] route serves (demo.dev/web, demo.dev/web/*)',
    ]);
  });

  it('a frontend before its first mode switch, and a JSON config', async () => {
    expect(await run(FRONTEND)).toEqual([
      {
        resource: 'frontend/web',
        file: 'wrangler.toml',
        message: 'No wrangler.toml: the frontend has not chosen a mode yet',
        action: 'Run `pnpm mode:static` or `pnpm mode:ssr` to write it, then commit everything the switch changed',
        severity: 'warn',
      },
    ]);

    write(WORKER, 'wrangler.jsonc', '{}');
    expect(warnings(await run(WORKER))).toEqual([
      'wrangler.jsonc is not checked; the deploy rule reads wrangler.toml',
    ]);
  });
});

describe('deploy rule — the production verify URL', () => {
  it("reads the caller's verify-url: a path the production routes serve passes", async () => {
    write(FRONTEND, 'wrangler.toml', wrangler({ production: PREFIX_ONLY }));
    write(FRONTEND, 'package.json', sitePackage());
    caller('web-deploy-production.yml', 'https://demo.dev/web/');
    expect(await run(FRONTEND)).toEqual([]);
    caller('web-deploy-production.yml', 'https://demo.dev/web');
    expect(await run(FRONTEND)).toEqual([]);
  });

  it('ignores a caller for another frontend, and a verify-url expression it cannot read', async () => {
    write(FRONTEND, 'wrangler.toml', wrangler({ production: PREFIX_ONLY }));
    write(FRONTEND, 'package.json', sitePackage());
    caller('other.yml', 'https://demo.dev/web/', 'frontend/other');
    caller('web.yml', '${{ inputs.url }}');
    expect(warnings(await run(FRONTEND))).toEqual([
      'The production verify fetches https://demo.dev/ (config.PROD_SITE_URL), which no [env.production] route serves (demo.dev/web, demo.dev/web/*)',
    ]);
  });

  it('a verify-url on an unrouted host, or with a query, is an error', async () => {
    write(FRONTEND, 'wrangler.toml', wrangler());
    write(FRONTEND, 'package.json', sitePackage());
    caller('web.yml', 'https://other.dev/web/');
    expect(errors(await run(FRONTEND))).toEqual([
      'verify-url host other.dev (.github/workflows/web.yml) is served by no [env.production] route (demo.dev/*)',
    ]);
    caller('web.yml', 'https://demo.dev/web/?x=1');
    const results = await run(FRONTEND);
    expect(errors(results)).toEqual(['verify-url https://demo.dev/web/?x=1 is not an origin, or an origin and a path']);
    expect(results[0]?.file).toBe('.github/workflows/web.yml');
  });
});

describe('deploy rule — route forms and published hosts', () => {
  it('an environment declaring both `route` and `routes` is an error, even when both are well formed', async () => {
    write(
      FRONTEND,
      'wrangler.toml',
      wrangler({
        production:
          'workers_dev = false\npreview_urls = false\nroute = { pattern = "demo.dev/*", zone_name = "demo.dev" }\nroutes = [ { pattern = "demo.dev/web/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(FRONTEND, 'package.json', sitePackage());
    expect(errors(await run(FRONTEND))).toEqual(['[env.production] declares both `route` and `routes`']);
  });

  it('an empty or blank `zone_name` counts as missing', async () => {
    for (const zone of ['', '  ']) {
      write(
        FRONTEND,
        'wrangler.toml',
        wrangler({
          production: `workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "demo.dev/*", zone_name = "${zone}" } ]`,
        }),
      );
      write(FRONTEND, 'package.json', sitePackage());
      expect(errors(await run(FRONTEND))).toEqual(['[env.production] route demo.dev/* has no `zone_name`']);
    }
  });

  it('matches hosts case-insensitively and reads a pattern with a scheme', async () => {
    write(
      FRONTEND,
      'wrangler.toml',
      wrangler({
        production:
          'workers_dev = false\npreview_urls = false\nroutes = [ { pattern = "https://DEMO.dev/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(FRONTEND, 'package.json', sitePackage('https://Demo.DEV'));
    expect(await run(FRONTEND)).toEqual([]);
  });

  it('a production environment with no routes is an error', async () => {
    write(FRONTEND, 'wrangler.toml', wrangler({ production: 'workers_dev = false\npreview_urls = false' }));
    write(FRONTEND, 'package.json', sitePackage());
    expect(errors(await run(FRONTEND))).toEqual(['[env.production] declares no routes']);
  });

  it('staging workers_dev or preview_urls not false, a quoted string named as written', async () => {
    write(
      FRONTEND,
      'wrangler.toml',
      wrangler({
        staging:
          'workers_dev = "false"\npreview_urls = true\nroutes = [ { pattern = "staging.demo.dev/*", zone_name = "demo.dev" } ]',
      }),
    );
    write(FRONTEND, 'package.json', sitePackage());
    expect(errors(await run(FRONTEND))).toEqual([
      '[env.staging] workers_dev is "false"',
      '[env.staging] preview_urls is true',
    ]);
  });
});
