import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Component, ProjectManifest } from '../src/manifest.js';
import { deployRule } from '../src/rules/deploy.js';
import type { RuleResult } from '../src/types.js';

/**
 * A Worker whose `wrangler.toml` is a template: `deployments` in `.gco.spec.json` names the
 * path pattern its rendered deployments live under, and the deploy rule checks each rendered
 * config there instead of the template's `[env.staging]`/`[env.production]`.
 */

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-deploy-rendered-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const TEMPLATE: Component = {
  type: 'worker',
  name: 'gateway',
  path: 'edge/workers/gateway',
  deployments: 'deploy/*/gateway',
};
const UNMARKED: Component = { type: 'worker', name: 'gateway', path: 'edge/workers/gateway' };

function manifest(...components: Component[]): ProjectManifest {
  return {
    name: 'gco-platform',
    spec: { org: 'galanov-and-co', domain: 'galanov.co', i18n: undefined, components, databases: [] },
  };
}

function write(dir: string, file: string, text: string): void {
  fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, dir, file), text);
}

/** The scaffolded template, as the render reads it: no env table at all. */
const TEMPLATE_TOML = 'name = "gateway"\nmain = "src/index.ts"\ncompatibility_date = "2026-10-01"\n';

/** One env table, as `scripts/render.mjs` writes a deployment. */
function env(code: string, body?: string): string {
  return [
    `[env.${code}]`,
    `name = "gco-gateway-${code}"`,
    body ??
      [
        'workers_dev = false',
        'preview_urls = false',
        `routes = [ { pattern = "galanov.co/_gateway/${code}/health", zone_name = "galanov.co" } ]`,
      ].join('\n'),
    '',
  ].join('\n');
}

function rendered(...tables: string[]): string {
  return ['main = "dist/index.js"', 'no_bundle = true', 'compatibility_date = "2026-10-01"', '', ...tables].join(
    '\n',
  );
}

const run = (...components: Component[]): Promise<RuleResult[]> => deployRule.run(root, manifest(...components));
const errors = (results: RuleResult[]): string[] =>
  results.filter((r) => (r.severity ?? 'error') === 'error').map((r) => `${r.resource}: ${r.message}`);

describe('deploy rule — a template Worker with rendered deployments', () => {
  it('passes the template without env tables when every rendered config is well formed', async () => {
    write(TEMPLATE.path, 'wrangler.toml', TEMPLATE_TOML);
    write('deploy/stg/gateway', 'wrangler.toml', rendered(env('stg')));
    write('deploy/prod/gateway', 'wrangler.toml', rendered(env('prod')));
    expect(await run(TEMPLATE)).toEqual([]);
  });

  it('accepts the class names staging and production as the one env table', async () => {
    write(TEMPLATE.path, 'wrangler.toml', TEMPLATE_TOML);
    write('deploy/staging/gateway', 'wrangler.toml', rendered(env('staging')));
    write('deploy/production/gateway', 'wrangler.toml', rendered(env('production')));
    expect(await run(TEMPLATE)).toEqual([]);
  });

  it('fails a rendered deployment with a wrangler.json beside its wrangler.toml', async () => {
    write(TEMPLATE.path, 'wrangler.toml', TEMPLATE_TOML);
    write('deploy/stg/gateway', 'wrangler.toml', rendered(env('stg')));
    write('deploy/stg/gateway', 'wrangler.json', '{}');
    expect(errors(await run(TEMPLATE))).toEqual([
      'deploy/stg/gateway: wrangler deploys wrangler.json, not the wrangler.toml beside it, and only wrangler.toml is checked',
    ]);
  });

  it('fails a rendered config with two env tables, or none', async () => {
    write(TEMPLATE.path, 'wrangler.toml', TEMPLATE_TOML);
    write('deploy/stg/gateway', 'wrangler.toml', rendered(env('stg'), env('prod')));
    write('deploy/prod/gateway', 'wrangler.toml', rendered());
    expect(errors(await run(TEMPLATE))).toEqual([
      'deploy/prod/gateway: Declares no env table; a rendered deployment declares exactly one',
      'deploy/stg/gateway: Declares 2 env tables ([env.stg], [env.prod]); a rendered deployment declares exactly one',
    ]);
  });

  it('fails a template with no rendered deployment at all', async () => {
    write(TEMPLATE.path, 'wrangler.toml', TEMPLATE_TOML);
    const results = await run(TEMPLATE);
    expect(errors(results)).toEqual([
      'edge/workers/gateway: No rendered deployment matches deployments "deploy/*/gateway"',
    ]);
    expect(results[0]?.file).toBe('.gco.spec.json');

    // A matching directory without a config is no deployment either.
    fs.mkdirSync(path.join(root, 'deploy/stg/gateway'), { recursive: true });
    expect(errors(await run(TEMPLATE))).toEqual(['deploy/stg/gateway: No wrangler.toml']);
  });

  it('fails an env table that is no deploy environment, or writes no name', async () => {
    write(TEMPLATE.path, 'wrangler.toml', TEMPLATE_TOML);
    write('deploy/dev/gateway', 'wrangler.toml', rendered(env('dev')));
    write(
      'deploy/stg/gateway',
      'wrangler.toml',
      rendered(env('stg')).replace('name = "gco-gateway-stg"\n', ''),
    );
    expect(errors(await run(TEMPLATE))).toEqual([
      'deploy/dev/gateway: [env.dev] is not a deploy environment (staging, stg, production, prod)',
      'deploy/stg/gateway: [env.stg] writes no `name`',
    ]);
  });

  it('fails a single env entry that is not a table', async () => {
    write(TEMPLATE.path, 'wrangler.toml', TEMPLATE_TOML);
    write('deploy/prod/gateway', 'wrangler.toml', rendered('[env]\nprod = "oops"\n'));
    expect(errors(await run(TEMPLATE))).toEqual(['deploy/prod/gateway: env.prod is not a table']);
  });

  it('follows a symlinked deployment directory, and ignores a link to a file', async () => {
    write(TEMPLATE.path, 'wrangler.toml', TEMPLATE_TOML);
    write('rendered/stg/gateway', 'wrangler.toml', rendered(env('stg')));
    write('rendered/prod/gateway', 'wrangler.toml', rendered(env('prod'), env('stg')));
    fs.mkdirSync(path.join(root, 'deploy'), { recursive: true });
    // A linked environment directory (the `*` segment) and a linked leaf (the literal segment) are both followed.
    fs.symlinkSync(path.join(root, 'rendered/stg'), path.join(root, 'deploy/stg'));
    fs.mkdirSync(path.join(root, 'deploy/prod'));
    fs.symlinkSync(path.join(root, 'rendered/prod/gateway'), path.join(root, 'deploy/prod/gateway'));
    // A link to a file is no deployment directory; a dangling environment link is an empty one.
    fs.symlinkSync(path.join(root, TEMPLATE.path, 'wrangler.toml'), path.join(root, 'deploy/a-file'));
    fs.symlinkSync(path.join(root, 'missing'), path.join(root, 'deploy/dangling'));
    expect(errors(await run(TEMPLATE))).toEqual([
      'deploy/prod/gateway: Declares 2 env tables ([env.prod], [env.stg]); a rendered deployment declares exactly one',
    ]);
  });

  it('a dangling symlink the pattern matches is a deployment with no config', async () => {
    write(TEMPLATE.path, 'wrangler.toml', TEMPLATE_TOML);
    write('deploy/stg/gateway', 'wrangler.toml', rendered(env('stg')));
    fs.mkdirSync(path.join(root, 'deploy/prod'), { recursive: true });
    fs.symlinkSync(path.join(root, 'rendered/gone'), path.join(root, 'deploy/prod/gateway'));
    expect(errors(await run(TEMPLATE))).toEqual(['deploy/prod/gateway: No wrangler.toml']);
  });

  it('applies the deployed-config checks to the one env table: published hosts, routes, top-level routes', async () => {
    write(TEMPLATE.path, 'wrangler.toml', TEMPLATE_TOML);
    write(
      'deploy/stg/gateway',
      'wrangler.toml',
      rendered(env('stg', 'workers_dev = true\npreview_urls = false\nroutes = []')),
    );
    write(
      'deploy/prod/gateway',
      'wrangler.toml',
      'routes = [ { pattern = "galanov.co/*", zone_name = "galanov.co" } ]\n' + rendered(env('prod')),
    );
    expect(errors(await run(TEMPLATE))).toEqual([
      'deploy/prod/gateway: Top-level `routes` is inherited by every environment, so staging would claim the production hosts',
      'deploy/stg/gateway: [env.stg] workers_dev is true',
    ]);
  });

  it('a rendered config that does not parse is an error', async () => {
    write(TEMPLATE.path, 'wrangler.toml', TEMPLATE_TOML);
    write('deploy/stg/gateway', 'wrangler.toml', 'name = "x\n');
    const found = errors(await run(TEMPLATE));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^deploy\/stg\/gateway: wrangler\.toml does not parse: /);
  });

  it('refuses a pattern that is not a relative path inside the project, and the field on a website', async () => {
    write(TEMPLATE.path, 'wrangler.toml', TEMPLATE_TOML);
    for (const deployments of ['/abs/*/gateway', '../x/*', 'deploy/**/gateway', '', 7]) {
      const component = { ...TEMPLATE, deployments } as unknown as Component;
      const results = await run(component);
      expect(errors(results)).toEqual([
        `edge/workers/gateway: deployments ${JSON.stringify(deployments)} is not a relative path pattern`,
      ]);
      expect(results[0]?.file).toBe('.gco.spec.json');
    }

    const website: Component = { type: 'website', name: 'web', path: 'website/web', deployments: 'deploy/*/web' };
    expect(errors(await run(website))).toContain(
      'website/web: `deployments` is declared on a website; only a worker renders its deployments',
    );
  });
});

describe('deploy rule — an unmarked Worker is unchanged', () => {
  it('a Worker without `deployments` and without env tables still fails both', async () => {
    write(UNMARKED.path, 'wrangler.toml', TEMPLATE_TOML);
    // A rendered tree beside it changes nothing: only `deployments` points the rule there.
    write('deploy/stg/gateway', 'wrangler.toml', rendered(env('stg')));
    expect(errors(await run(UNMARKED))).toEqual([
      'edge/workers/gateway: No [env.staging]',
      'edge/workers/gateway: No [env.production]',
    ]);
  });

  it('an unmarked Worker whose tables are named stg and prod still fails: the codes are for rendered configs', async () => {
    write(UNMARKED.path, 'wrangler.toml', rendered(env('stg'), env('prod')));
    expect(errors(await run(UNMARKED))).toEqual([
      'edge/workers/gateway: No [env.staging]',
      'edge/workers/gateway: No [env.production]',
    ]);
  });
});
