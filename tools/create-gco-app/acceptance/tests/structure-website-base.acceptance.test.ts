/**
 * structure — the Astro `base` follows how many websites share the project's
 * domain, and every path-bearing config follows the base.
 *
 * The rule: the SOLE website on the project's domain owns its root
 * (`base: '/'`, `outDir: 'dist/'`); with two or more there, each owns a path
 * prefix (`base: '/<name>'`, `outDir: 'dist/<name>/'`) and `/` is owned by
 * nobody. A website whose manifest entry records a `domain` of its own is alone
 * on that host and owns its root whatever the project's domain holds — the
 * `ROOT_HOSTS` and `ROOT_ALONE` scenarios sweep that case on both entry points,
 * with two websites on the project's domain and with one alone there. An HTTP
 * Worker is routed on every host a website serves on, so a website on a host of
 * its own calls it on its own origin; every scenario's Workers are checked.
 *
 * Three things make this worth a scenario-wide sweep at the structure tier:
 *
 *  1. **`base` and `outDir` are one decision, not two.** Astro's `base` is a
 *     SERVING prefix and `outDir` an OUTPUT path; the static wrangler template
 *     points `[assets] directory` at the PARENT `dist`, and in SSR mode the
 *     adapter's Build Output names the assets. Only the pairing keeps the URL
 *     a page is generated for and the file that answers it in agreement — a
 *     conditional `base: '/'` with `outDir: 'dist/<name>/'` builds clean and
 *     404s every page on a Workers Static Assets deploy. So every assertion
 *     here reads BOTH keys and compares them as one object. A test asserting
 *     either key alone passes on exactly the broken combination.
 *
 *  2. **Neither shared build/run scaffold exercises the sole-website branch.**
 *     `global-setup.ts` builds `root-only` (no website) and `full-multi-stack`
 *     (two websites), so every build/run website check runs against the MULTI
 *     branch. The structure tier is the only one that sees `website-only` at all.
 *
 *  3. **Both entry points, because they render at different graph sizes.**
 *     `addComponent` renders a component against the graph as it stood when it
 *     was added, and `createProject` scaffolds THROUGH `addComponent` — so the
 *     first website of a two-website project is always rendered as the sole
 *     one, on both paths, and is re-rendered by `rebaseSiblingWebsites` when
 *     the second arrives. A create-only sweep would still catch it, but the
 *     `add` path is where it is easiest to regress, so both are swept.
 *
 * Render-only (no install). The per-template derivation — WHICH files are
 * base-dependent — is pinned by `src/scaffold/website-base.test.ts`; this file
 * is the breadth sweep over real scaffolds.
 */

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaAdd,
  generateViaCreate,
  SCENARIOS,
  type GeneratedScaffold,
  type Scenario,
} from '../harness/index.js';

/**
 * Two websites share the project's domain, and two have a host of their own: a subdomain of the project's domain
 * (routed through the project's zone) and an apex of another zone. Local to this sweep, which is where the variation
 * lives: no other tier reads a website's host.
 */
const ROOT_HOSTS: Scenario = {
  slug: 'website-root-hosts',
  description: 'Two websites on the project domain, one on a subdomain of it and one on a domain of its own',
  components: [
    { type: 'website', name: 'main' },
    { type: 'website', name: 'account', domain: 'account.acceptance.local' },
    { type: 'website', name: 'admin' },
    { type: 'website', name: 'docs', domain: 'docs.example.org' },
  ],
  databases: [],
  isMultiInstance: true,
};

/**
 * One website alone on the project's domain beside two on hosts of their own, and an HTTP Worker they call: the
 * shape where the only website on the project's domain keeps its root although the project has several websites.
 */
const ROOT_ALONE: Scenario = {
  slug: 'website-root-alone',
  description: 'One website on the project domain, one on a subdomain of it, one on a domain of its own, and a worker',
  components: [
    { type: 'website', name: 'www' },
    { type: 'website', name: 'signin', domain: 'account.acceptance.local' },
    { type: 'website', name: 'console', domain: 'console.example.org' },
    { type: 'worker', name: 'api', area: 'user' },
  ],
  databases: [],
  isMultiInstance: true,
};

/** The scenarios this sweep renders: the shared matrix and the two with websites on hosts of their own. */
const SWEPT: readonly Scenario[] = [...SCENARIOS, ROOT_HOSTS, ROOT_ALONE];

/** The two keys that must move together, as read back off disk. */
interface BasePair {
  base: string;
  outDir: string;
}

interface ScenarioWebsite {
  name: string;
  dir: string;
  /** The website's own host, when it has one. */
  domain: string | undefined;
  /** Whether it owns the root of its host: a host of its own, or alone on the project's domain. */
  atRoot: boolean;
}

function websitesOf(scenario: Scenario): ScenarioWebsite[] {
  const websites = scenario.components.filter((c) => c.type === 'website');
  const sharing = websites.filter((c) => c.domain === undefined).length;
  return websites.map((c) => ({
    name: c.name,
    dir: path.join('website', c.name),
    domain: c.domain,
    atRoot: c.domain !== undefined || sharing === 1,
  }));
}

/**
 * The pair a website must carry, given whether it owns the root of its host.
 * One function, used by every assertion, so the two branches cannot drift.
 */
function expectedPair(website: ScenarioWebsite): BasePair {
  return website.atRoot
    ? { base: '/', outDir: 'dist/' }
    : { base: `/${website.name}`, outDir: `dist/${website.name}/` };
}

/** The serving path the pair implies, always with a trailing slash. */
function servingPath(pair: BasePair): string {
  return pair.base === '/' ? '/' : `${pair.base}/`;
}

const execFileAsync = promisify(execFile);

/**
 * The `worker` a scaffolded `cloudflare.config.ts` resolves to for `mode`, read through the website's own
 * `scripts/cloudflare-config-names.ts` stand-in loader. It runs in a plain `node` child (type stripping): this
 * suite's Vite cannot transform a website file, whose tsconfig extends a preset only an installed project has.
 */
async function resolvedWorker(websiteRoot: string, mode: string): Promise<Record<string, unknown>> {
  const loader = pathToFileURL(path.join(websiteRoot, 'scripts', 'cloudflare-config-names.ts')).href;
  const config = path.join(websiteRoot, 'src', 'config', 'templates', 'cloudflare.config.ts');
  const script = `const { standInLoader } = await import(${JSON.stringify(loader)});
process.stdout.write(JSON.stringify(await standInLoader().worker(${JSON.stringify(config)}, ${JSON.stringify(mode)})));`;
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script]);
  return JSON.parse(stdout) as Record<string, unknown>;
}

async function read(scaffold: GeneratedScaffold, ...parts: string[]): Promise<string> {
  return readFile(path.join(scaffold.projectDir, ...parts), 'utf-8');
}

/**
 * Parse `base` and `outDir` out of a generated `astro.config.ts`.
 *
 * Reads both keys or throws — a parser that returns `undefined` for a missing
 * key turns "the template stopped emitting outDir" into a passing test whose
 * expectation happens to be `undefined` too.
 */
function parseBasePair(source: string, label: string): BasePair {
  const base = /^\s*base: '([^']*)',$/m.exec(source);
  const outDir = /^\s*outDir: '([^']*)',$/m.exec(source);

  if (!base) throw new Error(`${label}: astro.config.ts declares no \`base\``);
  if (!outDir) throw new Error(`${label}: astro.config.ts declares no \`outDir\``);

  return { base: base[1]!, outDir: outDir[1]! };
}

/**
 * Assert one website's base pairing and every path-bearing config that
 * follows it. Returns the pair so a caller can prove it asserted something.
 */
async function assertWebsiteBase(scaffold: GeneratedScaffold, website: ScenarioWebsite): Promise<BasePair> {
  const label = `${scaffold.scenario.slug} (${scaffold.mode}) ${website.dir}`;
  const expected = expectedPair(website);
  const baseServing = servingPath(expected);
  const localeServing = `${baseServing}en/`;

  const actual = parseBasePair(await read(scaffold, website.dir, 'astro.config.ts'), label);

  // THE pairing assertion: one object comparison, never two key comparisons.
  expect(actual, `${label}: base/outDir pair`).toEqual(expected);

  // Everything below addresses a URL under the base. Each is a place the base
  // was hardcoded before it became conditional.
  const robots = await read(scaffold, website.dir, 'public', 'robots.txt');
  expect(robots, `${label}: robots.txt sitemap URL`).toContain(
    `${baseServing}sitemap-index.xml`,
  );

  const axe = JSON.parse(await read(scaffold, website.dir, '.axe.json')) as {
    urls: unknown;
    axe: unknown;
    reporting: unknown;
  };
  // `scripts/a11y/config-manager.ts` refuses any key its strict schema does
  // not declare, so the rendered file is pinned whole: an undeclared key here
  // would make every scaffolded `pnpm a11y` exit 1 on load.
  expect(Object.keys(axe), `${label}: .axe.json top-level keys`).toEqual([
    'urls',
    'axe',
    'reporting',
  ]);
  // The open language picker is axe-checked by the root e2e journey, not here.
  expect(axe.urls, `${label}: .axe.json scan path`).toEqual([
    { path: localeServing, name: 'Homepage' },
  ]);
  expect(axe.reporting, `${label}: .axe.json reporting`).toEqual({
    outputDir: '.a11y',
    filename: 'accessibility-report',
  });
  // The whole block, because the 44px touch-target floor lives in `checks`:
  // `target-size` at 44 with the `target-offset` spacing rescue off is the only
  // thing that makes axe gate foundation.md's floor rather than its own 24px.
  expect(axe.axe, `${label}: .axe.json axe block`).toEqual({
    timeout: 15000,
    loadDelay: 3000,
    concurrency: 3,
    tags: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice', 'ACT'],
    checks: {
      'target-size': { options: { minSize: 44 } },
      'target-offset': { enabled: false },
    },
    exclude: ['.sr-only', '[data-test-ignore-a11y]', "[aria-hidden='true']"],
  });

  const lighthouse = await read(scaffold, website.dir, '.lighthouserc.cjs');
  expect(lighthouse, `${label}: lighthouse collect URL`).toContain(
    `url: ['http://localhost${localeServing}']`,
  );

  const psi = JSON.parse(await read(scaffold, website.dir, 'psi.config.json')) as {
    urls: { url: string }[];
  };
  expect(psi.urls[0]!.url, `${label}: psi target URL`).toMatch(
    new RegExp(`^https://[^/]+${localeServing.replace(/\//g, '\\/')}$`),
  );

  const vrt = await read(scaffold, website.dir, 'tests', 'vrt', 'home.vrt.test.ts');
  expect(vrt, `${label}: VRT home goto`).toContain(`page.goto('${localeServing}')`);

  // Static: the TOML text is the config. SSR: `cloudflare.config.ts` derives the list from
  // `base`, so read the value it resolves to rather than how it is written.
  const workerFirst = expected.base === '/' ? ['/'] : [expected.base, `${expected.base}/`];
  const staticConfig = await read(
    scaffold,
    website.dir,
    'src',
    'config',
    'templates',
    'wrangler.static.template.toml',
  );
  expect(staticConfig, `${label}: wrangler.static.template.toml exact component-root routes`).toContain(
    `run_worker_first = [${workerFirst.map((p) => `"${p}"`).join(', ')}]`,
  );
  // The env routes carry `/*` by design; the Worker-first list must not.
  const staticWorkerFirstLine = staticConfig
    .split('\n')
    .find((line) => /^\s*run_worker_first/.test(line));
  expect(
    staticWorkerFirstLine,
    `${label}: wrangler.static.template.toml must not intercept localized assets`,
  ).not.toContain('*');

  const assets = (await resolvedWorker(path.join(scaffold.projectDir, website.dir), 'production'))['assets'] as
    | { runWorkerFirst?: unknown }
    | undefined;
  expect(assets?.runWorkerFirst, `${label}: cloudflare.config.ts exact component-root routes`).toEqual(
    workerFirst,
  );
  expect(
    (assets?.runWorkerFirst as string[]).some((p) => p.includes('*')),
    `${label}: cloudflare.config.ts must not intercept localized assets`,
  ).toBe(false);

  return actual;
}

/**
 * Assert the host every host-bearing config of a website names: its own domain when it has one, else the project's.
 * The routes name the project's zone for the project's domain and its subdomains, and the website's own domain
 * otherwise, which is then the apex of a zone of its own.
 */
async function assertWebsiteHost(scaffold: GeneratedScaffold, website: ScenarioWebsite): Promise<void> {
  const label = `${scaffold.scenario.slug} (${scaffold.mode}) ${website.dir}`;
  const projectDomain = (JSON.parse(await read(scaffold, '.gco.spec.json')) as { domain: string }).domain;
  const host = website.domain ?? projectDomain;
  const zone = host === projectDomain || host.endsWith(`.${projectDomain}`) ? projectDomain : host;
  const base = servingPath(expectedPair(website));

  const pkg = JSON.parse(await read(scaffold, website.dir, 'package.json')) as { config: Record<string, string> };
  expect(pkg.config['PROD_SITE_URL'], `${label}: PROD_SITE_URL`).toBe(`https://${host}`);
  expect(pkg.config['STAGING_SITE_URL'], `${label}: STAGING_SITE_URL`).toBe(`https://staging.${host}`);

  const robots = await read(scaffold, website.dir, 'public', 'robots.txt');
  expect(robots, `${label}: robots.txt sitemap origin`).toContain(`Sitemap: https://${host}${base}sitemap-index.xml`);

  const routePaths = website.atRoot ? ['/*'] : [`/${website.name}`, `/${website.name}/*`];
  const staticConfig = await read(scaffold, website.dir, 'src', 'config', 'templates', 'wrangler.static.template.toml');
  for (const [mode, routeHost] of [['production', host], ['staging', `staging.${host}`]] as const) {
    const patterns = routePaths.map((p) => `${routeHost}${p}`);
    expect(staticConfig, `${label}: wrangler.static.template.toml ${mode} routes`).toContain(
      `routes = [ ${patterns.map((pattern) => `{ pattern = "${pattern}", zone_name = "${zone}" }`).join(', ')} ]`,
    );
    const worker = await resolvedWorker(path.join(scaffold.projectDir, website.dir), mode);
    expect(worker['triggers'], `${label}: cloudflare.config.ts ${mode} routes`).toEqual(
      patterns.map((pattern) => ({ type: 'fetch', pattern, zone })),
    );
  }

  // Cloudflare reads `_headers` at the assets root alone, which is a website's `dist/` only at the root of its host.
  const headers = await read(scaffold, website.dir, 'public', '_headers').catch(() => undefined);
  if (website.atRoot) {
    expect(headers, `${label}: staging noindex _headers`).toContain(`https://staging.${host}/*`);
  } else {
    expect(headers, `${label}: no _headers under dist/<name>/`).toBeUndefined();
  }
}

/**
 * Assert every public HTTP Worker of a scenario is routed at its prefix on every host a website serves on: the
 * project's domain first, then each website's own domain in scenario order. The generated API client calls the
 * relative prefix, so a website on a host where the Worker has no route cannot reach it once deployed. A Worker with
 * no public address has no route at all.
 */
async function assertWorkerRoutes(scaffold: GeneratedScaffold): Promise<number> {
  const projectDomain = (JSON.parse(await read(scaffold, '.gco.spec.json')) as { domain: string }).domain;
  const own = websitesOf(scaffold.scenario).flatMap((w) => (w.domain === undefined ? [] : [w.domain]));
  const hosts = [projectDomain, ...own].map((host) => ({
    host,
    zone: host === projectDomain || host.endsWith(`.${projectDomain}`) ? projectDomain : host,
  }));
  const workers = scaffold.scenario.components.filter((c) => c.type === 'worker' && c.role === undefined);
  for (const worker of workers) {
    const label = `${scaffold.scenario.slug} (${scaffold.mode}) worker ${worker.name}`;
    const wrangler = await read(scaffold, 'edge', 'workers', worker.name, 'wrangler.toml');
    if (worker.internal === true) {
      expect(wrangler, `${label}: no route`).not.toMatch(/^\s*routes?\s*=|^\[\[?.*routes?\]/m);
      continue;
    }
    const prefix = worker.area === undefined ? `/edge/${worker.name}` : `/api/${worker.area}`;
    const routes = (subdomain: string): string =>
      `routes = [\n${hosts
        .map(({ host, zone }) => `    { pattern = "${subdomain}${host}${prefix}/*", zone_name = "${zone}" }`)
        .join(',\n')}\n]`;
    expect(wrangler, `${label}: staging routes on every website host`).toContain(routes('staging.'));
    expect(wrangler, `${label}: production routes on every website host`).toContain(routes(''));
  }
  return workers.length;
}

describe('structure — website base follows the website count, in lockstep with outDir [structure]', () => {
  const created = new Map<string, GeneratedScaffold>();
  const added = new Map<string, GeneratedScaffold>();

  beforeAll(async () => {
    for (const scenario of SWEPT) {
      created.set(
        scenario.slug,
        await generateViaCreate(scenario, { generateLockfile: false }),
      );
      added.set(scenario.slug, await generateViaAdd(scenario, { generateLockfile: false }));
    }
  }, 900_000);

  afterAll(async () => {
    for (const scaffold of [...created.values(), ...added.values()]) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  for (const scenario of SWEPT) {
    const websites = websitesOf(scenario);
    if (websites.length === 0) continue;

    for (const mode of ['create', 'add'] as const) {
      it(`${scenario.slug} (${mode}): every website carries the pair its count implies`, async () => {
        const scaffold = (mode === 'create' ? created : added).get(scenario.slug)!;
        expect(scaffold.mode).toBe(mode);

        const pairs: BasePair[] = [];
        for (const website of websites) {
          pairs.push(await assertWebsiteBase(scaffold, website));
          await assertWebsiteHost(scaffold, website);
        }

        // Denominator: the loop above is vacuous if the scenario lost its
        // websites, and every assertion inside it would then never run.
        expect(pairs).toHaveLength(websites.length);

        // No two websites on one host may claim the same prefix — a shared
        // base means one shadows the other at the same URL.
        const served = websites.map((w, i) => `${w.domain ?? ''}${pairs[i]!.base}`);
        expect(new Set(served).size).toBe(pairs.length);
      });
    }
  }

  it('the sweep covers both branches of the conditional', () => {
    // Guards against a scenario-matrix edit silently reducing this file to a
    // one-branch test — which is exactly what it was written to prevent.
    const soleWebsite = SCENARIOS.filter((s) => websitesOf(s).length === 1);
    const multiWebsite = SCENARIOS.filter((s) => websitesOf(s).length >= 2);
    expect(soleWebsite.map((s) => s.slug)).toContain('website-only');
    expect(multiWebsite.map((s) => s.slug)).toContain('multi-website');
    // And the root-host scenarios hold both kinds of website on both kinds of own host, beside two websites on the
    // project's domain and beside one alone there.
    expect(websitesOf(ROOT_HOSTS).map((w) => [w.name, w.atRoot])).toEqual([
      ['main', false],
      ['account', true],
      ['admin', false],
      ['docs', true],
    ]);
    expect(websitesOf(ROOT_ALONE).map((w) => [w.name, w.domain !== undefined, w.atRoot])).toEqual([
      ['www', false, true],
      ['signin', true, true],
      ['console', true, true],
    ]);
  });

  for (const mode of ['create', 'add'] as const) {
    it(`(${mode}): every HTTP Worker is routed on every host a website serves on`, async () => {
      let workers = 0;
      for (const scenario of SWEPT) {
        workers += await assertWorkerRoutes((mode === 'create' ? created : added).get(scenario.slug)!);
      }
      // Denominator: the root-alone scenario's Worker is checked, with routes on three hosts.
      expect(workers).toBeGreaterThan(0);
    });
  }

  it('the root e2e smoke test targets the website at its real base', async () => {
    // `e2e/` is a create-time root artifact rendered from the FULL component
    // graph, so it is create-only — the add path renders it before any
    // component exists and emits the no-HTTP-component skip instead.
    for (const scenario of SWEPT) {
      const websites = websitesOf(scenario);
      if (websites.length === 0) continue;

      const scaffold = created.get(scenario.slug)!;
      const smoke = await read(scaffold, 'e2e', 'smoke.e2e.test.ts');
      const first = websites[0]!;
      // One of several websites is on its own host, `<name>.localhost`, so the smoke reaches it through
      // `helpers/websites.ts` rather than by a path on the stack's `localhost`.
      const [home, forbidden] =
        websites.length === 1
          ? [`'/en/'`, `'/')`]
          : // No path on the stack's `localhost` reaches one of several websites.
            [`websiteURL(websiteNamed('${first.name}'), 'en/')`, `'/`];
      expect(smoke, `${scenario.slug}: e2e smoke enters the localized home`).toContain(`page.goto(${home})`);
      expect(smoke, `${scenario.slug}: local Astro smoke must not expect edge routing`).not.toContain(
        `page.goto(${forbidden}`,
      );
    }
  });
});
