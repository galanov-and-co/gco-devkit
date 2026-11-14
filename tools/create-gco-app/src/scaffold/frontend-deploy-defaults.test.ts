/**
 * What a scaffolded frontend deploys to, read off a real `createProject` tree.
 *
 * Two defects are pinned here against the RENDERED project, not against template
 * text, because both shipped while a text pin on the template stayed green:
 *
 *  - gco-devkit#568: the production caller's example `release_tag` used the bare
 *    component name, while the release-please component, and so the tag the shared
 *    deploy validates, is `frontend-<name>`. The example is compared with the
 *    component read from the scaffold's own `release-please-config.json`.
 *  - gco-devkit#527: the Worker names came from the frontend's `package.json`
 *    name alone, which never carries the project, so two projects with the default
 *    frontend deployed to the same Workers in one account. Two projects are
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

import { readManifest } from '../../../gco-doctor/src/manifest.js';
import { deployRule } from '../../../gco-doctor/src/rules/deploy.js';
import { createProject } from '../create.js';

const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
let suiteRoot: string;

beforeAll(async () => {
  delete process.env['GCO_WIKI_PATH'];
  suiteRoot = await mkdtemp(path.join(tmpdir(), 'cga-deploy-defaults-'));
});

afterAll(async () => {
  if (SAVED_GCO_WIKI_PATH === undefined) delete process.env['GCO_WIKI_PATH'];
  else process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
  await rm(suiteRoot, { recursive: true, force: true });
});

const TEMPLATES = ['wrangler.static.template.toml', 'wrangler.template.toml'] as const;

async function scaffold(projectName: string, frontends: string[]): Promise<string> {
  const targetDir = path.join(suiteRoot, projectName);
  await createProject({
    projectName,
    org: 'galanov-and-co',
    domain: `${projectName}.dev`,
    targetDir,
    components: { frontend: frontends },
    databases: {},
    install: false,
    git: false,
    seedWiki: false,
  });
  return targetDir;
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

/** Each mode template of one frontend, rendered as the switch would write it. */
async function rendered(projectDir: string, frontend: string): Promise<Rendered> {
  const frontendDir = path.join(projectDir, 'frontend', frontend);
  const pkg = JSON.parse(await readFile(path.join(frontendDir, 'package.json'), 'utf-8')) as {
    name: string;
  };
  const configs = {} as Rendered['configs'];
  for (const template of TEMPLATES) {
    const text = await readFile(
      path.join(frontendDir, 'src', 'config', 'templates', template),
      'utf-8',
    );
    configs[template] = parseToml(
      text
        .replaceAll('{{WORKER_NAME}}', switchWorkerName(pkg.name))
        .replaceAll('{{COMPATIBILITY_DATE}}', '2026-10-04'),
    );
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
    alpha = await rendered(await scaffold('alpha-shop', ['main']), 'main');
    beta = await rendered(await scaffold('beta-shop', ['main']), 'main');
  });

  it('the two projects give the switch the same package name', () => {
    expect(alpha.packageName).toBe('@frontend/main');
    expect(beta.packageName).toBe(alpha.packageName);
  });

  for (const template of TEMPLATES) {
    it(`two projects with the default frontend deploy to distinct Workers (${template})`, () => {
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
    sole = await rendered(await scaffold('solo', ['main']), 'main');
    const multiDir = await scaffold('duo', ['main', 'admin']);
    multi = {
      main: await rendered(multiDir, 'main'),
      admin: await rendered(multiDir, 'admin'),
    };
  });

  for (const template of TEMPLATES) {
    it(`a sole frontend routes the whole host in each environment (${template})`, () => {
      const config = sole.configs[template];
      expect(envOf(config, 'staging')['routes']).toEqual([
        { pattern: 'staging.solo.dev/*', zone_name: 'solo.dev' },
      ]);
      expect(envOf(config, 'production')['routes']).toEqual([
        { pattern: 'solo.dev/*', zone_name: 'solo.dev' },
      ]);
    });

    it(`several frontends each route their own prefix in each environment (${template})`, () => {
      for (const [name, frontend] of Object.entries(multi)) {
        const config = frontend.configs[template];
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
  for (const frontend of ['main', 'nightale']) {
    it(`the example release tag is the release-please component's tag (${frontend})`, async () => {
      const projectDir = await scaffold(`tag-${frontend}`, [frontend]);
      const config = JSON.parse(
        await readFile(path.join(projectDir, '.github', 'release-please-config.json'), 'utf-8'),
      ) as { packages: Record<string, { component: string }> };
      const component = config.packages[`frontend/${frontend}`]?.component;
      expect(component).toBe(`frontend-${frontend}`);

      const caller = parseYaml(
        await readFile(
          path.join(projectDir, '.github', 'workflows', `frontend-${frontend}-deploy-production.yml`),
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
    soloDir = await scaffold('callers-solo', ['main']);
    duoDir = await scaffold('callers-duo', ['main', 'admin']);
  });

  it('production offers `route-change` (off by default) and expects the www redirect', async () => {
    const caller = await workflow(soloDir, 'frontend-main-deploy-production.yml');
    expect(caller.on.workflow_dispatch.inputs['route-change']).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(caller.jobs['deploy']?.with).toMatchObject({
      'route-change': '${{ inputs.route-change }}',
      'expect-www-redirect': true,
    });
  });

  it('the workers deploy offers `route-change` (off by default) and passes it', async () => {
    const workerDir = path.join(suiteRoot, 'callers-worker');
    await createProject({
      projectName: 'callers-worker',
      org: 'galanov-and-co',
      domain: 'callers-worker.dev',
      targetDir: workerDir,
      components: { worker: ['api'] },
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });
    const caller = await workflow(workerDir, 'worker-deploy.yml');
    expect(caller.on.workflow_dispatch.inputs['route-change']).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(caller.jobs['deploy']?.with['route-change']).toBe('${{ inputs.route-change }}');
  });

  it('a sole frontend verifies staging, from its own caller and from the release\'s staging deploy', async () => {
    const staging = await workflow(soloDir, 'frontend-main-deploy-staging.yml');
    expect(staging.jobs['deploy']?.with['verify-url']).toBe('https://staging.callers-solo.dev');
    const release = await workflow(soloDir, 'deploy-staging.yml');
    expect(release.jobs['deploy']?.with['verify-url']).toBe(
      "${{ matrix.path == 'frontend/main' && 'https://staging.callers-solo.dev' || '' }}",
    );
  });

  it('a sole frontend verifies production at PROD_SITE_URL, so passes no verify-url', async () => {
    const production = await workflow(soloDir, 'frontend-main-deploy-production.yml');
    expect(production.jobs['deploy']?.with).not.toHaveProperty('verify-url');
  });

  it('several frontends each verify their own path: none serves the host root', async () => {
    for (const frontend of ['main', 'admin']) {
      const staging = await workflow(duoDir, `frontend-${frontend}-deploy-staging.yml`);
      expect(staging.jobs['deploy']?.with['verify-url']).toBe(
        `https://staging.callers-duo.dev/${frontend}/`,
      );
      const production = await workflow(duoDir, `frontend-${frontend}-deploy-production.yml`);
      expect(production.jobs['deploy']?.with['verify-url']).toBe(
        `https://callers-duo.dev/${frontend}/`,
      );
    }
    const release = await workflow(duoDir, 'deploy-staging.yml');
    expect(release.jobs['deploy']?.with['verify-url']).toBe(
      "${{ matrix.path == 'frontend/main' && 'https://staging.callers-duo.dev/main/' || " +
        "matrix.path == 'frontend/admin' && 'https://staging.callers-duo.dev/admin/' || '' }}",
    );
  });
});

describe('the frontend deploys by script and keeps staging out of the index', () => {
  let frontendDir: string;

  beforeAll(async () => {
    frontendDir = path.join(await scaffold('scripts-solo', ['main']), 'frontend', 'main');
  });

  it('gco-devkit#492 — `deploy:<env>` builds for the environment, then deploys it', async () => {
    const pkg = JSON.parse(await readFile(path.join(frontendDir, 'package.json'), 'utf-8')) as {
      scripts: Record<string, string>;
    };
    for (const env of ['staging', 'production']) {
      // CLOUDFLARE_ENV makes an SSR build write the environment's name and routes into the
      // config it redirects wrangler to, where `--env` is ignored; a static build ignores it.
      expect(pkg.scripts[`deploy:${env}`]).toBe(
        `CLOUDFLARE_ENV=${env} pnpm build:${env} && wrangler deploy --env ${env}`,
      );
      expect(pkg.scripts[`build:${env}`]).toBeDefined();
    }
  });

  it('a sole frontend marks every staging asset noindex in `public/_headers`', async () => {
    expect(await readFile(path.join(frontendDir, 'public', '_headers'), 'utf-8')).toBe(
      'https://staging.scripts-solo.dev/*\n  X-Robots-Tag: noindex\n',
    );
    const config = await readFile(path.join(frontendDir, 'astro.config.ts'), 'utf-8');
    expect(config).not.toContain('stagingNoindexHeaders');
  });

  it('several frontends have no `public/_headers`: each build writes its rule at the assets root', async () => {
    // Under `dist/<name>/` Cloudflare ignores `_headers` and serves it as a public asset.
    const duoDir = await scaffold('scripts-duo', ['main', 'admin']);
    for (const frontend of ['main', 'admin']) {
      const dir = path.join(duoDir, 'frontend', frontend);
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
    const dir = path.join(suiteRoot, projectName);
    await createProject({
      projectName,
      org: 'galanov-and-co',
      domain: `${projectName}.dev`,
      targetDir: dir,
      components: { worker: ['api'] },
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });
    return parseToml(await readFile(path.join(dir, 'edge', 'workers', 'api', 'wrangler.toml'), 'utf-8'));
  }

  it('two projects with the same Worker deploy to distinct, project-qualified Workers', async () => {
    const alpha = workerNames(await workerConfig('alpha-edge'));
    const beta = workerNames(await workerConfig('beta-edge'));
    expect(alpha).toEqual(['alpha-edge-api', 'alpha-edge-api-staging', 'alpha-edge-api-production']);
    expect(alpha.filter((name) => beta.includes(name))).toEqual([]);
  });

  it('refuses a frontend whose production Worker name would pass 63 characters, writing nothing', async () => {
    // `<project>-main-production` is the project plus 16 characters.
    const projectName = 'p'.repeat(48);
    const targetDir = path.join(suiteRoot, 'too-long');
    await expect(
      createProject({
        projectName,
        org: 'galanov-and-co',
        domain: 'too-long.dev',
        targetDir,
        components: { frontend: ['main'] },
        databases: {},
        install: false,
        git: false,
        seedWiki: false,
      }),
    ).rejects.toThrow(
      `frontend/main would deploy as the Cloudflare Worker "${projectName}-main-production", 64 characters; ` +
        'Cloudflare allows 63. Shorten the project or component name by 1.',
    );
    await expect(readFile(path.join(targetDir, 'package.json'), 'utf-8')).rejects.toThrow(/ENOENT/);
  });
});

describe('gco-doctor `deploy` passes what the scaffold renders', () => {
  for (const frontends of [['main'], ['main', 'admin']]) {
    const projectName = `doctor-${frontends.length}`;
    let projectDir: string;

    beforeAll(async () => {
      projectDir = await scaffold(projectName, frontends);
    });

    it(`a fresh scaffold only warns that no mode is chosen (${frontends.join(', ')})`, async () => {
      const results = await deployRule.run(projectDir, await readManifest(projectDir));
      expect(results.map((r) => [r.resource, r.severity, r.message])).toEqual(
        frontends.map((f) => [
          `frontend/${f}`,
          'warn',
          'No wrangler.toml: the frontend has not chosen a mode yet',
        ]),
      );
    });

    for (const template of TEMPLATES) {
      // A sole frontend serves the site root, which the production verify fetches. Several each
      // serve a path prefix, and their production callers pass `verify-url` with it.
      const expected: string[][] = [];
      it(`each frontend's switched config has no error (${frontends.join(', ')}; ${template})`, async () => {
        for (const frontend of frontends) {
          const frontendDir = path.join(projectDir, 'frontend', frontend);
          const pkg = JSON.parse(
            await readFile(path.join(frontendDir, 'package.json'), 'utf-8'),
          ) as { name: string };
          const text = await readFile(
            path.join(frontendDir, 'src', 'config', 'templates', template),
            'utf-8',
          );
          await writeFile(
            path.join(frontendDir, 'wrangler.toml'),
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
