/**
 * What a scaffolded website deploys to, read off a real `createProject` tree.
 *
 * Two defects are pinned here against the RENDERED project, not against template
 * text, because both shipped while a text pin on the template stayed green:
 *
 *  - gco-devkit#568: the production caller's example `release_tag` used the bare
 *    component name, while the release-please component, and so the tag the shared
 *    deploy validates, is `website-<name>`. The example is compared with the
 *    component read from the scaffold's own `release-please-config.json`.
 *  - gco-devkit#527: the Worker names came from the website's `package.json`
 *    name alone, which never carries the project, so two projects with the default
 *    website deployed to the same Workers in one account. Two projects are
 *    scaffolded and their names compared.
 *
 * The mode switch substitutes `{{WORKER_NAME}}` with the sanitized `package.json`
 * name. That module imports `execa`, which devkit does not install, so the
 * substitution is done here with the value the switch derives from the name each
 * project carries; the test first asserts that both projects carry the same one, so
 * any difference between them has to come from the template. `run-frontend-mode-switch`
 * runs the real switch.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { standInResolver } from '../../../gco-doctor/src/cloudflare-config.js';
import { readManifest } from '../../../gco-doctor/src/manifest.js';
import { deployRule } from '../../../gco-doctor/src/rules/deploy.js';
import { createProject, type CreateOptions } from '../create.js';
import type { TokenSecretSpec } from '../manifest/token-secret.js';

const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
let suiteRoot: string;

/** The project with the default website that every block reading a sole website shares. */
const SOLE = 'alpha-shop';
/** The project with two websites that every block reading several shares. */
const DUO = 'duo';
/** The project with one Worker that the Worker blocks share. */
const EDGE = 'alpha-edge';

/**
 * The first scaffold in a test file costs about ten warm ones: `gco-i18n sync` runs `kept-date-keys` in a child Node
 * once per process, and the i18n modules are transformed on first use (6.5 s against 0.65 s for the next website
 * scaffold, in vitest on an idle laptop). The 60 s `hookTimeout` is sized for one warm scaffold, and on the
 * 2026-12-09 CI failure this file's first scaffold alone took about 40 s. So it runs here, alone, with four times
 * the default budget, and every later hook writes at most one warm scaffold (gco-devkit#1695).
 */
const FIRST_SCAFFOLD_TIMEOUT_MS = 240_000;

beforeAll(async () => {
  delete process.env['GCO_WIKI_PATH'];
  suiteRoot = await mkdtemp(path.join(tmpdir(), 'cga-deploy-defaults-'));
  await scaffold(SOLE, { website: ['main'] });
}, FIRST_SCAFFOLD_TIMEOUT_MS);

afterAll(async () => {
  if (SAVED_GCO_WIKI_PATH === undefined) delete process.env['GCO_WIKI_PATH'];
  else process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
  await rm(suiteRoot, { recursive: true, force: true });
});

const TEMPLATES = ['wrangler.static.template.toml', 'cloudflare.config.ts'] as const;

/** The file each mode template becomes at the website root. */
const WRITTEN: Record<(typeof TEMPLATES)[number], string> = {
  'wrangler.static.template.toml': 'wrangler.toml',
  'cloudflare.config.ts': 'cloudflare.config.ts',
};

/**
 * `cloudflare.config.ts` as the `wrangler.toml` the assertions below read: the `development` case as the top level,
 * `staging` and `production` as its environments, each resolved by gco-doctor's stand-in for `cf/config`, each
 * `triggers.fetch({ pattern, zone })` as a `{ pattern, zone_name }` route.
 */
async function cloudflareConfigAsWrangler(file: string): Promise<Record<string, unknown>> {
  const table = (worker: Record<string, unknown>): Record<string, unknown> => {
    const triggers = (worker['triggers'] ?? []) as { type: string; pattern: string; zone: string }[];
    return {
      name: worker['name'],
      workers_dev: worker['workersDev'],
      preview_urls: worker['previewUrls'],
      ...(triggers.length === 0
        ? {}
        : {
            routes: triggers
              .filter((trigger) => trigger.type === 'fetch')
              .map((trigger) => ({ pattern: trigger.pattern, zone_name: trigger.zone })),
          }),
    };
  };
  return {
    ...table(await standInResolver(file, 'development')),
    env: {
      staging: table(await standInResolver(file, 'staging')),
      production: table(await standInResolver(file, 'production')),
    },
  };
}

const scaffolds = new Map<string, { components: string; dir: Promise<string> }>();

/**
 * The directory of `projectName`, scaffolded with `components` on the first call and shared by every later one: the
 * blocks below only read what they share. The gco-doctor block writes into its projects, so no other block reads them.
 */
function scaffold(projectName: string, components: CreateOptions['components']): Promise<string> {
  const key = JSON.stringify(components);
  const known = scaffolds.get(projectName);
  if (known !== undefined) {
    if (known.components !== key) {
      throw new Error(`${projectName} is scaffolded with ${known.components}, not ${key}`);
    }
    return known.dir;
  }
  const targetDir = path.join(suiteRoot, projectName);
  const dir = createProject({
    projectName,
    org: 'galanov-and-co',
    domain: `${projectName}.dev`,
    targetDir,
    components,
    databases: {},
    install: false,
    git: false,
    seedWiki: false,
  }).then(() => targetDir);
  scaffolds.set(projectName, { components: key, dir });
  return dir;
}

/** The value `sanitizeWorkerName` gives a `@scope/name` package name. */
function switchWorkerName(packageName: string): string {
  return packageName
    .replace(/^@[^/]+\//, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

interface Rendered {
  readonly packageName: string;
  readonly configs: Record<(typeof TEMPLATES)[number], Record<string, unknown>>;
}

/** Each mode template of one website, rendered as the switch would write it. */
async function rendered(projectDir: string, website: string): Promise<Rendered> {
  const websiteDir = path.join(projectDir, 'website', website);
  const pkg = JSON.parse(await readFile(path.join(websiteDir, 'package.json'), 'utf-8')) as {
    name: string;
  };
  const configs = {} as Rendered['configs'];
  for (const template of TEMPLATES) {
    const text = await readFile(
      path.join(websiteDir, 'src', 'config', 'templates', template),
      'utf-8',
    );
    const filled = text
      .replaceAll('{{WORKER_NAME}}', switchWorkerName(pkg.name))
      .replaceAll('{{COMPATIBILITY_DATE}}', '2026-10-04');
    if (template === 'cloudflare.config.ts') {
      const file = path.join(await mkdtemp(path.join(suiteRoot, 'cf-config-')), template);
      await writeFile(file, filled);
      configs[template] = await cloudflareConfigAsWrangler(file);
    } else {
      configs[template] = parseToml(filled);
    }
  }
  return { packageName: pkg.name, configs };
}

function envOf(config: Record<string, unknown>, env: string): Record<string, unknown> {
  return ((config['env'] as Record<string, unknown> | undefined)?.[env] ?? {}) as Record<
    string,
    unknown
  >;
}

/** The top-level, staging and production Worker names of one config. */
function workerNames(config: Record<string, unknown>): string[] {
  return [config['name'], envOf(config, 'staging')['name'], envOf(config, 'production')['name']].map(
    String,
  );
}

describe('gco-devkit#527 — Worker names carry the project', () => {
  let alpha: Rendered;
  let beta: Rendered;

  beforeAll(async () => {
    alpha = await rendered(await scaffold(SOLE, { website: ['main'] }), 'main');
    beta = await rendered(await scaffold('beta-shop', { website: ['main'] }), 'main');
  });

  it('the two projects give the switch the same package name', () => {
    expect(alpha.packageName).toBe('@website/main');
    expect(beta.packageName).toBe(alpha.packageName);
  });

  for (const template of TEMPLATES) {
    it(`two projects with the default website deploy to distinct Workers (${template})`, () => {
      const a = workerNames(alpha.configs[template]);
      const b = workerNames(beta.configs[template]);
      expect(a.filter((name) => b.includes(name))).toEqual([]);
    });

    it(`each environment has its own project-qualified name (${template})`, () => {
      expect(workerNames(alpha.configs[template])).toEqual([
        'alpha-shop-main',
        'alpha-shop-main-staging',
        'alpha-shop-main-production',
      ]);
    });
  }
});

describe('routes and published hosts, per environment', () => {
  let sole: Rendered;
  let multi: Record<string, Rendered>;

  beforeAll(async () => {
    sole = await rendered(await scaffold(SOLE, { website: ['main'] }), 'main');
    const multiDir = await scaffold(DUO, { website: ['main', 'admin'] });
    multi = {
      main: await rendered(multiDir, 'main'),
      admin: await rendered(multiDir, 'admin'),
    };
  });

  for (const template of TEMPLATES) {
    it(`a sole website routes the whole host in each environment (${template})`, () => {
      const config = sole.configs[template];
      expect(envOf(config, 'staging')['routes']).toEqual([
        { pattern: 'staging.alpha-shop.dev/*', zone_name: 'alpha-shop.dev' },
      ]);
      expect(envOf(config, 'production')['routes']).toEqual([
        { pattern: 'alpha-shop.dev/*', zone_name: 'alpha-shop.dev' },
      ]);
    });

    it(`several websites each route their own prefix in each environment (${template})`, () => {
      for (const [name, website] of Object.entries(multi)) {
        const config = website.configs[template];
        expect(envOf(config, 'staging')['routes']).toEqual([
          { pattern: `staging.duo.dev/${name}`, zone_name: 'duo.dev' },
          { pattern: `staging.duo.dev/${name}/*`, zone_name: 'duo.dev' },
        ]);
        expect(envOf(config, 'production')['routes']).toEqual([
          { pattern: `duo.dev/${name}`, zone_name: 'duo.dev' },
          { pattern: `duo.dev/${name}/*`, zone_name: 'duo.dev' },
        ]);
      }
    });

    it(`declares no inheritable top-level route (${template})`, () => {
      const config = sole.configs[template];
      expect(config['routes']).toBeUndefined();
      expect(config['route']).toBeUndefined();
    });

    it(`publishes on no workers.dev host or preview URL, at any level (${template})`, () => {
      const config = sole.configs[template];
      for (const level of [config, envOf(config, 'staging'), envOf(config, 'production')]) {
        expect(level['workers_dev']).toBe(false);
        expect(level['preview_urls']).toBe(false);
      }
    });
  }
});

describe('gco-devkit#568 — the production caller offers a tag the deploy accepts', () => {
  for (const website of ['main', 'nightale']) {
    it(`the example release tag is the release-please component's tag (${website})`, async () => {
      const projectDir = await scaffold(website === 'main' ? SOLE : `tag-${website}`, { website: [website] });
      const config = JSON.parse(
        await readFile(path.join(projectDir, '.github', 'release-please-config.json'), 'utf-8'),
      ) as { packages: Record<string, { component: string }> };
      const component = config.packages[`website/${website}`]?.component;
      expect(component).toBe(`website-${website}`);

      const caller = parseYaml(
        await readFile(
          path.join(projectDir, '.github', 'workflows', `website-${website}-deploy-production.yml`),
          'utf-8',
        ),
      ) as {
        on: { workflow_dispatch: { inputs: { release_tag: { description: string } } } };
      };
      const description = caller.on.workflow_dispatch.inputs.release_tag.description;
      const example = /\(e\.g\., ([^)\s]+)\)/.exec(description)?.[1];
      expect(example, `no example tag in: ${description}`).toBeDefined();
      // The shared deploy splits the tag at its LAST `-v` and compares the left side.
      expect(example?.slice(0, example.lastIndexOf('-v'))).toBe(component);
      expect(example).toMatch(/-v\d+\.\d+\.\d+$/);
    });
  }
});

interface Caller {
  on: { workflow_dispatch: { inputs: Record<string, { type?: string; default?: unknown }> } };
  jobs: Record<string, { with: Record<string, unknown> }>;
}

async function workflow(projectDir: string, file: string): Promise<Caller> {
  return parseYaml(
    await readFile(path.join(projectDir, '.github', 'workflows', file), 'utf-8'),
  ) as Caller;
}

describe('the callers pass the deploy inputs', () => {
  let soloDir: string;
  let duoDir: string;

  beforeAll(async () => {
    soloDir = await scaffold(SOLE, { website: ['main'] });
    duoDir = await scaffold(DUO, { website: ['main', 'admin'] });
  });

  it('production offers `route-change` (off by default) and expects the www redirect', async () => {
    const caller = await workflow(soloDir, 'website-main-deploy-production.yml');
    expect(caller.on.workflow_dispatch.inputs['route-change']).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(caller.jobs['deploy']?.with).toMatchObject({
      'route-change': '${{ inputs.route-change }}',
      'expect-www-redirect': true,
    });
  });

  it('the workers deploy offers `route-change` and `class-change` (off by default) and passes them', async () => {
    const workerDir = await scaffold(EDGE, { worker: ['api'] });
    const caller = await workflow(workerDir, 'worker-deploy.yml');
    for (const input of ['route-change', 'class-change']) {
      expect(caller.on.workflow_dispatch.inputs[input]).toMatchObject({
        type: 'boolean',
        default: false,
      });
      expect(caller.jobs['deploy']?.with[input]).toBe(`\${{ inputs.${input} }}`);
    }
  });

  /** A project whose spec names its own Cloudflare token. */
  async function ownTokenProject(projectName: string, cloudflareTokenSecret: TokenSecretSpec): Promise<string> {
    const targetDir = path.join(suiteRoot, projectName);
    await createProject({
      projectName,
      org: 'galanov-and-co',
      domain: 'own-token.dev',
      cloudflareTokenSecret,
      targetDir,
      components: { website: ['main'], worker: ['api'] },
      databases: { d1: ['main'] },
      install: false,
      git: false,
      seedWiki: false,
    });
    return targetDir;
  }

  it("every deploy names the project's own Cloudflare token when the spec does, and none otherwise", async () => {
    const targetDir = await ownTokenProject('own-token', 'CLOUDFLARE__CI__OWN_TOKEN');
    const callers = [
      'website-main-deploy-staging.yml',
      'website-main-deploy-production.yml',
      'worker-deploy.yml',
      'deploy-staging.yml',
    ];
    for (const file of callers) {
      const own = await workflow(targetDir, file);
      expect(own.jobs['deploy']?.with['cloudflare-api-token-secret'], file).toBe('CLOUDFLARE__CI__OWN_TOKEN');
    }
    const shared = await workflow(soloDir, 'website-main-deploy-staging.yml');
    expect(shared.jobs['deploy']?.with).not.toHaveProperty('cloudflare-api-token-secret');
    // The one job of a generated workflow that holds the token itself.
    const release = await readFile(path.join(targetDir, '.github/workflows/release.yml'), 'utf-8');
    expect(release).toContain('cloudflare-api-token: ${{ secrets.CLOUDFLARE__CI__OWN_TOKEN }}');
    expect(release).not.toContain('CLOUDFLARE__CI__WORKERS_RW_TOKEN');
  });

  it("every deploy names its own environment's token when the spec names one for each", async () => {
    const targetDir = await ownTokenProject('two-tokens', { staging: 'OWN_STAGING', production: 'OWN_PRODUCTION' });
    const named = async (file: string) =>
      (await workflow(targetDir, file)).jobs['deploy']?.with['cloudflare-api-token-secret'];
    expect(await named('website-main-deploy-staging.yml')).toBe('OWN_STAGING');
    expect(await named('website-main-deploy-production.yml')).toBe('OWN_PRODUCTION');
    expect(await named('deploy-staging.yml')).toBe('OWN_STAGING');
    // One caller for both: the environment the dispatch picks chooses the name.
    expect(await named('worker-deploy.yml')).toBe(
      "${{ inputs.environment == 'production' && 'OWN_PRODUCTION' || 'OWN_STAGING' }}",
    );
    const release = await readFile(path.join(targetDir, '.github/workflows/release.yml'), 'utf-8');
    expect(release).toContain('cloudflare-api-token: ${{ secrets.OWN_STAGING }}');
    expect(release).not.toContain('OWN_PRODUCTION');
  });

  it('a sole website verifies staging, from its own caller and from the release\'s staging deploy', async () => {
    const staging = await workflow(soloDir, 'website-main-deploy-staging.yml');
    expect(staging.jobs['deploy']?.with['verify-url']).toBe('https://staging.alpha-shop.dev');
    const release = await workflow(soloDir, 'deploy-staging.yml');
    expect(release.jobs['deploy']?.with['verify-url']).toBe(
      "${{ matrix.path == 'website/main' && 'https://staging.alpha-shop.dev' || '' }}",
    );
  });

  it('a sole website verifies production at PROD_SITE_URL, so passes no verify-url', async () => {
    const production = await workflow(soloDir, 'website-main-deploy-production.yml');
    expect(production.jobs['deploy']?.with).not.toHaveProperty('verify-url');
  });

  it('several websites each verify their own path: none serves the host root', async () => {
    for (const website of ['main', 'admin']) {
      const staging = await workflow(duoDir, `website-${website}-deploy-staging.yml`);
      expect(staging.jobs['deploy']?.with['verify-url']).toBe(
        `https://staging.duo.dev/${website}/`,
      );
      const production = await workflow(duoDir, `website-${website}-deploy-production.yml`);
      expect(production.jobs['deploy']?.with['verify-url']).toBe(
        `https://duo.dev/${website}/`,
      );
    }
    const release = await workflow(duoDir, 'deploy-staging.yml');
    expect(release.jobs['deploy']?.with['verify-url']).toBe(
      "${{ matrix.path == 'website/main' && 'https://staging.duo.dev/main/' || " +
        "matrix.path == 'website/admin' && 'https://staging.duo.dev/admin/' || '' }}",
    );
  });
});

describe('the website deploys by script and keeps staging out of the index', () => {
  let websiteDir: string;

  beforeAll(async () => {
    websiteDir = path.join(await scaffold(SOLE, { website: ['main'] }), 'website', 'main');
  });

  it('gco-devkit#492 — `deploy:<env>` builds for the environment, then deploys it', async () => {
    const pkg = JSON.parse(await readFile(path.join(websiteDir, 'package.json'), 'utf-8')) as {
      scripts: Record<string, string>;
    };
    for (const env of ['staging', 'production']) {
      // A fresh scaffold is static: `--env` picks the environment's name and routes from
      // wrangler.toml. SSR mode's scripts deploy the Build Output (`deploy-scripts.ts`).
      expect(pkg.scripts[`deploy:${env}`]).toBe(
        `CLOUDFLARE_ENV=${env} pnpm build:${env} && wrangler deploy --env ${env}`,
      );
      expect(pkg.scripts[`build:${env}`]).toBeDefined();
    }
  });

  it('a sole website marks every staging asset noindex in `public/_headers`', async () => {
    expect(await readFile(path.join(websiteDir, 'public', '_headers'), 'utf-8')).toBe(
      'https://staging.alpha-shop.dev/*\n  X-Robots-Tag: noindex\n',
    );
    const config = await readFile(path.join(websiteDir, 'astro.config.ts'), 'utf-8');
    expect(config).not.toContain('stagingNoindexHeaders');
  });

  it('several websites have no `public/_headers`: each build writes its rule at the assets root', async () => {
    // Under `dist/<name>/` Cloudflare ignores `_headers` and serves it as a public asset.
    const duoDir = await scaffold(DUO, { website: ['main', 'admin'] });
    for (const website of ['main', 'admin']) {
      const dir = path.join(duoDir, 'website', website);
      await expect(readFile(path.join(dir, 'public', '_headers'), 'utf-8')).rejects.toThrow(
        /ENOENT/,
      );
      const config = await readFile(path.join(dir, 'astro.config.ts'), 'utf-8');
      expect(config).toContain(
        "import { stagingNoindexHeaders } from './src/config/staging-headers.ts';",
      );
      expect(config).toContain('stagingNoindexHeaders(pkg.config.STAGING_SITE_URL),');
      await expect(
        readFile(path.join(dir, 'src', 'config', 'staging-headers.ts'), 'utf-8'),
      ).resolves.toContain('export function stagingNoindexHeaders');
    }
  });
});

describe('m3 — Worker names carry the project and fit Cloudflare', () => {
  async function workerConfig(projectName: string): Promise<Record<string, unknown>> {
    const dir = await scaffold(projectName, { worker: ['api'] });
    return parseToml(await readFile(path.join(dir, 'edge', 'workers', 'api', 'wrangler.toml'), 'utf-8'));
  }

  it('two projects with the same Worker deploy to distinct, project-qualified Workers', async () => {
    const alpha = workerNames(await workerConfig(EDGE));
    const beta = workerNames(await workerConfig('beta-edge'));
    expect(alpha).toEqual(['alpha-edge-api', 'alpha-edge-api-staging', 'alpha-edge-api-production']);
    expect(alpha.filter((name) => beta.includes(name))).toEqual([]);
  });

  it('refuses a website whose production Worker name would pass 63 characters, writing nothing', async () => {
    // `<project>-main-production` is the project plus 16 characters.
    const projectName = 'p'.repeat(48);
    const targetDir = path.join(suiteRoot, 'too-long');
    await expect(
      createProject({
        projectName,
        org: 'galanov-and-co',
        domain: 'too-long.dev',
        targetDir,
        components: { website: ['main'] },
        databases: {},
        install: false,
        git: false,
        seedWiki: false,
      }),
    ).rejects.toThrow(
      `website/main would deploy as the Cloudflare Worker "${projectName}-main-production", 64 characters; ` +
        'Cloudflare allows 63. Shorten the project or component name by 1.',
    );
    await expect(readFile(path.join(targetDir, 'package.json'), 'utf-8')).rejects.toThrow(/ENOENT/);
  });
});

describe('gco-doctor `deploy` passes what the scaffold renders', () => {
  for (const websites of [['main'], ['main', 'admin']]) {
    const projectName = `doctor-${websites.length}`;
    let projectDir: string;

    beforeAll(async () => {
      projectDir = await scaffold(projectName, { website: websites });
    });

    it(`a fresh scaffold only warns that no mode is chosen (${websites.join(', ')})`, async () => {
      const results = await deployRule.run(projectDir, await readManifest(projectDir));
      expect(results.map((r) => [r.resource, r.severity, r.message])).toEqual(
        websites.map((f) => [
          `website/${f}`,
          'warn',
          'No wrangler.toml or cloudflare.config.ts: the website has not chosen a mode yet',
        ]),
      );
    });

    for (const template of TEMPLATES) {
      // A sole website serves the site root, which the production verify fetches. Several each
      // serve a path prefix, and their production callers pass `verify-url` with it.
      const expected: string[][] = [];
      it(`each website's switched config has no error (${websites.join(', ')}; ${template})`, async () => {
        for (const website of websites) {
          const websiteDir = path.join(projectDir, 'website', website);
          const pkg = JSON.parse(
            await readFile(path.join(websiteDir, 'package.json'), 'utf-8'),
          ) as { name: string };
          const text = await readFile(
            path.join(websiteDir, 'src', 'config', 'templates', template),
            'utf-8',
          );
          for (const other of Object.values(WRITTEN)) {
            await rm(path.join(websiteDir, other), { force: true });
          }
          await writeFile(
            path.join(websiteDir, WRITTEN[template]),
            text
              .replaceAll('{{WORKER_NAME}}', switchWorkerName(pkg.name))
              .replaceAll('{{COMPATIBILITY_DATE}}', '2026-10-04'),
          );
        }
        const results = await deployRule.run(projectDir, await readManifest(projectDir));
        expect(results.map((r) => [r.resource, r.severity, r.message])).toEqual(expected);
      });
    }
  }
});
