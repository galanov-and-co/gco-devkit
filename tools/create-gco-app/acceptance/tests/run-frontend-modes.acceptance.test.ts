/**
 * run — each website mode serves every locale route from each of its servers
 * (gco-devkit#552).
 *
 * gco-devkit#552 was a config line that broke only `astro dev` in static mode:
 * every page answered 500 while `astro build` and `astro preview` stayed green,
 * and only the e2e smoke inside the Docker live stack saw it. Nothing ran the
 * servers of SSR Workers mode at all. These rows run them on the host, on
 * `withMutatedCopy` copies of the shared `fullMultiStack` scaffold's
 * `website/main` (the shared scaffold itself is never touched):
 *
 *  | mode   | server                         | asserts                         |
 *  |--------|--------------------------------|---------------------------------|
 *  | static | `astro dev`, twice             | 200, `lang`, `<h1>` per locale; |
 *  |        |                                | the page's `og:image` URL is a  |
 *  |        |                                | PNG; no dependency optimized or |
 *  |        |                                | reload; an address with no page |
 *  |        |                                | behind it, 404 in its language  |
 *  | static | `astro build`, `astro preview` | exit 0; 200, `lang`, `<h1>`;    |
 *  |        |                                | the `og:image` PNG              |
 *  | ssr    | `pnpm run mode:ssr`            | exit 0; the SSR fragment is in  |
 *  | ssr    | `pnpm run scan:osv` after it   | no vulnerability or licence     |
 *  |        |                                | violation names a package the   |
 *  |        |                                | switch declares or added to the |
 *  |        |                                | lockfile                        |
 *  | ssr    | `lint:code`, `lint:tsc`,       | exit 0; each read >0 files;     |
 *  |        | `lint:astro`, `lint:svelte`,   | `test:unit` ran the tests that  |
 *  |        | `test:unit`, before any build  | reach SSR's server `t`          |
 *  | ssr    | `astro dev`, twice             | as static                       |
 *  | ssr    | `astro build`                  | exit 0; a `development` Build   |
 *  |        |                                | Output with a Worker config and |
 *  |        |                                | no prerendered HTML document    |
 *  | ssr    | the built Worker, `astro       | 200, `lang`, `<h1>`; the        |
 *  |        | preview`                       | `og:image` PNG; asked in German,|
 *  |        |                                | the suggestion line in the HTML,|
 *  |        |                                | none after a dismissal or a     |
 *  |        |                                | stored choice; an address with  |
 *  |        |                                | no page, 404 in its language    |
 *  | ssr    | `mode:ssr`'s install           | the website declares no         |
 *  |        |                                | `@cloudflare/vite-plugin`       |
 *  | ssr    | `test:build`,                  | exit 0; each read the built     |
 *  |        | `performance:page-weight`,     | Worker's page of every served   |
 *  |        | `seo:check`, with `.astro/`    | language; `test:build` ran >0   |
 *  |        | removed (CI gets only `dist/`) | tests                           |
 *  | ssr    | `.lighthouserc.cjs` (loaded,   | starts `astro preview` on the   |
 *  |        | no server started)             | port it reads; no               |
 *  |        |                                | `staticDistDir`                 |
 *  | ssr    | `pnpm run deploy:staging       | exit 0; `cf` reached its dry-run|
 *  |        | --dry-run`                     | exit; the Build Output it read  |
 *  |        |                                | is the `staging` build, its     |
 *  |        |                                | Worker the staging name and     |
 *  |        |                                | routes; the assets root         |
 *  |        |                                | `_headers` holds the staging    |
 *  |        |                                | noindex rule                    |
 *  | ssr    | `build:production`, `astro     | 200 per user-facing language;   |
 *  |        | preview`                       | 404 for the pseudo-locales      |
 *
 * The static rows also hold the staging noindex rule at the assets root,
 * `dist/_headers`: `fullMultiStack` has several websites, so the build writes
 * it there (`src/config/staging-headers.ts`) and `public/_headers` is absent.
 *
 * `deploy:staging` runs `build:staging`, whose `astro build --mode staging` writes that mode's Build Output to
 * `.cloudflare/output/v1/`, then `cf deploy --prebuilt --no-provision` on it; `--dry-run` stops before any upload and
 * needs no account. `cf`'s dry run does not print the Worker's name, so the row reads the Build Output it deployed.
 *
 * Both starts are held to everything. The first `astro dev` after `mode:ssr`
 * is the one a mid-request dependency discovery shows on: a package the server
 * code imports and the SSR include (`src/config/modes/ssr-workers.ts`) does not
 * name is discovered there, vite reloads the workerd program, and the request
 * in flight can answer 200 with an empty body. The second, warm start would
 * not show it.
 *
 * Each server is also asked for the Open Graph image at the URL its own page
 * advertises in `og:image`, and for a sibling no page advertises. Both modes
 * render it at build from `src/pages/og/[...route].png.ts`, which SSR mode
 * marks `prerender`; when the SSR endpoint was a separate route, its advertised
 * URL answered 404 while every locale page answered 200.
 *
 * The scan after `mode:ssr` grades only what the switch installs: the shared
 * scaffold links devkit packages, whose own graph brings findings of its own
 * (`smol-toml` resolves UNKNOWN), so the row grades each package new to the
 * lockfile and every version of each package the switch declares, which a
 * fresh website or the scaffold's workers may already hold (`SSR_PACKAGES`).
 * The switch once installed `workers-og`, whose UNKNOWN
 * licence and vulnerable `satori` failed a published scaffold's `scan:osv`
 * (gco-devkit#1858). Like `run-root-checks`' scan, it needs the network
 * (deps.dev) and has no skip.
 *
 * Servers and builds run without vitest's own environment
 * (`isTestRunnerEnv`), as a user's `pnpm dev` and `pnpm build` do.
 *
 * Astro servers get `--ignore-lock`: under an agent (`CLAUDECODE`), Astro 7.2+
 * backgrounds `astro dev` and `astro preview` and the foreground exits 0, so the
 * server would not be this process group's to stop.
 */

import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  astroCheckSummary,
  commandFailureMessage,
  countEslintFiles,
  countSvelteCheckFiles,
  countTestsForFile,
  countTotalTests,
  describeLicenseOutcome,
  findingsOnNewPackages,
  licenseResolutionRan,
  lockfilePackages,
  osvVulnerabilityTotal,
  websiteDir,
  isTestRunnerEnv,
  loadSharedScaffolds,
  optimizedDependencies,
  readNewestPageWeightReport,
  readPage,
  readSeoReport,
  RELOAD_MARKERS,
  requireTier,
  runCommand,
  runVitestJson,
  serveAndFetch,
  Tier,
  type Probe,
  type ProbeAnswer,
  withMutatedCopy,
  type CommandResult,
  type GeneratedScaffold,
  type ServeResult,
} from '../harness/index.js';
import { SSR_PACKAGES } from '../harness/ssr-packages.js';

const gate = requireTier(Tier.Run);

const WEBSITE = 'main';
const ROW_TIMEOUT = 40 * 60_000;

async function runOrThrow(
  cwd: string,
  args: string[],
  label: string,
  env?: Record<string, string>,
): Promise<void> {
  const timeout = 12 * 60_000;
  const result = await runCommand('pnpm', args, { cwd, timeout, env, unsetEnv: isTestRunnerEnv });
  if (result.exitCode !== 0) throw new Error(commandFailureMessage(label, result, timeout));
}

/** A list of locales, read from a rendered export of `src/i18n/locales.ts`: `LOCALES` unless named. */
async function declaredLocales(website: string, name = 'LOCALES'): Promise<string[]> {
  const source = await readFile(path.join(website, 'src/i18n/locales.ts'), 'utf-8');
  const list = new RegExp(`export const ${name} = \\[([^\\]]*)\\] as const;`).exec(source)?.[1];
  const locales = [...(list ?? '').matchAll(/'([^']+)'/g)].map((match) => match[1] ?? '');
  expect(locales.length, `no ${name} export in ${website}/src/i18n/locales.ts`).toBeGreaterThan(0);
  return locales;
}

const routesFor = (locales: readonly string[]) => locales.map((locale) => `/${WEBSITE}/${locale}/`);

/**
 * Every locale route answered 200 with its own `lang` and a non-empty `<h1>`, and each `unserved` locale's route
 * (served.routes lists them after the rest) answered 404.
 */
function expectEveryRoute(
  label: string,
  served: ServeResult,
  locales: readonly string[],
  unserved: readonly string[] = [],
): void {
  const tail = served.output.slice(-4000);
  expect(served.started, `${label}: the server never answered:\n${tail}`).toBe(true);
  expect(
    served.routes.map(({ path: routePath, status, lang }, i) =>
      i < locales.length ? { path: routePath, status, lang } : { path: routePath, status },
    ),
    `${label}: locale routes\n${tail}`,
  ).toEqual([
    ...routesFor(locales).map((routePath, i) => ({
      path: routePath,
      status: 200,
      lang: locales[i],
    })),
    ...routesFor(unserved).map((routePath) => ({ path: routePath, status: 404 })),
  ]);
  for (const route of served.routes.slice(0, locales.length)) {
    expect(route.h1, `${label}: ${route.path} has no <h1>`).toBeTruthy();
  }
  console.log(`[frontend-modes] ${label}: ${JSON.stringify(served.routes)}`);
}

/**
 * The paths that follow a server's locale routes: the first page's own `og:image` URL, and a sibling of it that no
 * page advertises. A page with no `og:image` yields a path that fails `expectOgImage` by its name.
 */
function ogPaths(routes: readonly { ogImage: string | undefined }[]): string[] {
  const advertised = routes[0]?.ogImage;
  if (advertised === undefined) return ['/no-og-image-on-the-first-page'];
  const { pathname } = new URL(advertised);
  return [pathname, pathname.replace(/[^/]+$/, 'no-such-image.png')];
}

/**
 * The advertised image answered 200 as a PNG with a body under this website's base, and its unadvertised sibling
 * 404. The body counts: a request a reload cuts answers 200 with none.
 */
function expectOgImage(label: string, served: ServeResult): void {
  const answers = served.followed.map(({ path: routePath, status, contentType, length }) =>
    status === 200
      ? { path: routePath, status, contentType, empty: length === 0 }
      : { path: routePath, status },
  );
  expect(
    answers,
    `${label}: the og:image URL the page advertises\n${served.output.slice(-4000)}`,
  ).toEqual([
    { path: `/${WEBSITE}/og/site.png`, status: 200, contentType: 'image/png', empty: false },
    { path: `/${WEBSITE}/og/no-such-image.png`, status: 404 },
  ]);
  console.log(`[frontend-modes] ${label}: ${JSON.stringify(answers)}`);
}

/** Addresses with no page behind them, one in a language written from right to left. */
const NOT_FOUND_PROBES: readonly Probe[] = ['de', 'ar'].map((locale) => ({
  path: `/${WEBSITE}/${locale}/nowhere/`,
  headers: {},
}));

/** Each address with no page behind it answered 404 with the website's own page, in the language of the address. */
function expectNotFound(label: string, probed: readonly ProbeAnswer[]): void {
  expect(
    probed.map(({ path: address, status, body }) => ({
      address,
      status,
      lang: readPage(body).lang,
      titled: Boolean(readPage(body).h1),
    })),
    `${label}: addresses with no page behind them`,
  ).toEqual(
    NOT_FOUND_PROBES.map(({ path: address }) => ({
      address,
      status: 404,
      lang: address.split('/')[2],
      titled: true,
    })),
  );
}

function reloadLines(output: string): string[] {
  return output.split('\n').filter((line) => RELOAD_MARKERS.test(line));
}

const astroDev = (port: number) => [
  'dotenv',
  '--',
  'astro',
  'dev',
  '--ignore-lock',
  '--host',
  '127.0.0.1',
  '--port',
  String(port),
];

const astroPreview = (port: number) => [
  'astro',
  'preview',
  '--ignore-lock',
  '--host',
  '127.0.0.1',
  '--port',
  String(port),
];

/**
 * `astro dev` started twice, the first time on a cold dependency cache. Each
 * start serves every route whole and optimizes no dependency after it is up:
 * a package vite discovers mid-request is named by `optimizedDependencies`.
 * `gco-i18n sync` runs first, as `pnpm dev` runs it: the shared scaffold's
 * catalogs were filled after `create` compiled them.
 */
async function devTwice(
  cwd: string,
  mode: string,
  locales: readonly string[],
): Promise<void> {
  await runOrThrow(cwd, ['run', 'i18n:sync'], `${mode} i18n:sync`);
  await rm(path.join(cwd, 'node_modules/.vite'), { recursive: true, force: true });
  for (const start of ['first start', 'second start']) {
    const served = await serveAndFetch({
      cwd,
      args: astroDev,
      paths: routesFor(locales),
      followUp: ogPaths,
      probes: NOT_FOUND_PROBES,
    });
    const label = `${mode} astro dev (${start})`;
    // The package first: an empty page is what a mid-request discovery serves.
    expect(
      optimizedDependencies(served.output),
      `${label} optimized dependencies mid-request`,
    ).toEqual([]);
    expect(reloadLines(served.output), `${label} reloaded:\n${served.output.slice(-4000)}`).toEqual(
      [],
    );
    expectEveryRoute(label, served, locales);
    expectOgImage(label, served);
    expectNotFound(label, served.probed);
  }
}

/** The website's `package.json` `config`. */
async function readPackageConfig(cwd: string): Promise<{ STAGING_SITE_URL: string }> {
  const pkg = JSON.parse(await readFile(path.join(cwd, 'package.json'), 'utf-8')) as {
    config: { STAGING_SITE_URL: string };
  };
  return pkg.config;
}

/** The staging noindex rule the build writes for this website, from its `STAGING_SITE_URL`. */
async function stagingRule(cwd: string): Promise<string> {
  return `${new URL((await readPackageConfig(cwd)).STAGING_SITE_URL).origin}/${WEBSITE}/*\n  X-Robots-Tag: noindex\n`;
}

/** Where an SSR build writes its Build Output, whatever Astro's `outDir`. */
const BUILD_OUTPUT = '.cloudflare/output/v1';

/** The mode the last SSR build was made in, as its Build Output records it. */
async function buildMode(cwd: string): Promise<string | undefined> {
  const config = JSON.parse(
    await readFile(path.join(cwd, BUILD_OUTPUT, 'config.json'), 'utf-8'),
  ) as {
    buildContext?: { mode?: string };
  };
  return config.buildContext?.mode;
}

/** What `scripts/served-pages.ts` prints once it has written the pages the built Worker served. */
const SERVED = /^served-pages: (\d+) page\(s\) served by the built Worker/m;
/** What it prints when it reads the pages an earlier run rendered from the same build, starting no Worker. */
const READ_AGAIN = /^served-pages: (\d+) page\(s\) rendered from this build earlier/m;

/**
 * The website declares no `@cloudflare/vite-plugin`: the adapter brings its own. The plugin that builds the Build
 * Output pins `@cloudflare/config` exactly and `cf`, which deploys it, takes it by caret, so the two may read different
 * copies for as long as one release is past the release-age gate and the other is not. Whether they work together is
 * for the `deploy:staging --dry-run` below to say; this logs the copies it ran with.
 */
async function expectAdapterVitePlugin(cwd: string): Promise<void> {
  const pkg = JSON.parse(await readFile(path.join(cwd, 'package.json'), 'utf-8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  expect(
    { ...pkg.dependencies, ...pkg.devDependencies }['@cloudflare/vite-plugin'],
    'the SSR website declares @cloudflare/vite-plugin',
  ).toBeUndefined();
  const versionAt = async (dir: string): Promise<string> =>
    (JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf-8')) as { version: string })
      .version;
  const adapter = await realpath(path.join(cwd, 'node_modules/@astrojs/cloudflare'));
  const plugin = await realpath(path.join(adapter, '../../@cloudflare/vite-plugin'));
  const cf = await realpath(path.join(cwd, 'node_modules/cf'));
  const pluginConfig = await realpath(path.join(plugin, '../../@cloudflare/config'));
  const cfConfig = await realpath(path.join(cf, '../@cloudflare/config'));
  console.log(
    `[frontend-modes] @astrojs/cloudflare ${await versionAt(adapter)} builds with @cloudflare/vite-plugin ` +
      `${await versionAt(plugin)} (@cloudflare/config ${await versionAt(pluginConfig)}) and deploys with cf ` +
      `${await versionAt(cf)} (@cloudflare/config ${await versionAt(cfConfig)})`,
  );
}

/**
 * The checks that read pages, in SSR mode, where the build writes none: each reads the page the built Worker serves
 * for every served language (`scripts/served-pages.ts`), and passes. `test:build` renders them; the checks after it
 * read the same pages again, as CI's page checks read Build Website's (`gco-website-ci.yml`). One at a time.
 */
async function expectServedPageChecks(cwd: string, locales: readonly string[]): Promise<void> {
  const timeout = 12 * 60_000;
  const tests = await runVitestJson(['run', '--config', 'vitest.build.config.ts'], {
    cwd,
    timeout,
    unsetEnv: isTestRunnerEnv,
  });
  const runs: { label: string; result: CommandResult }[] = [{ label: 'test:build', result: tests }];
  for (const script of ['performance:page-weight', 'seo:check']) {
    const result = await runCommand('pnpm', ['run', script], {
      cwd,
      timeout,
      unsetEnv: isTestRunnerEnv,
    });
    runs.push({ label: script, result });
  }
  for (const { label, result } of runs) {
    expect(result.exitCode, commandFailureMessage(`ssr ${label}`, result, timeout)).toBe(0);
    expect(
      Number((label === 'test:build' ? SERVED : READ_AGAIN).exec(result.output)?.[1]),
      `ssr ${label} did not read the Worker's page of every served language:\n${result.output.slice(-3000)}`,
    ).toBe(locales.length);
  }
  // The checks after `test:build` read every HTML file it left in the served directory, not only the key's count.
  const html = (
    await readdir(path.join(cwd, '.astro', 'served-pages'), { recursive: true })
  ).filter((file) => file.endsWith('.html')).length;
  expect(
    html,
    'the served directory holds fewer HTML files than served languages',
  ).toBeGreaterThanOrEqual(locales.length);
  expect(
    (await readNewestPageWeightReport(cwd)).pages.length,
    'pages performance:page-weight measured',
  ).toBe(html);
  // `seo:check` counts its sitemap check as one more result.
  expect((await readSeoReport(cwd))?.totalFiles, 'pages seo:check validated, and the sitemap').toBe(
    html + 1,
  );
  expect(countTotalTests(tests), 'ssr test:build ran no test (no-op proof)').toBeGreaterThan(0);
  console.log(
    `[frontend-modes] ssr test:build ran ${countTotalTests(tests)} tests over ${locales.length} served pages`,
  );
}

/** The port a server command starts `astro preview` on. */
const ASTRO_PREVIEW = /\bastro preview\b.*--port (\S+)/;

/**
 * Lighthouse, in SSR mode, starts `astro preview` on the last build, not a static server on `dist/`. The config is
 * loaded as Lighthouse loads it; no server is started.
 */
async function expectWorkerServedConfigs(cwd: string): Promise<void> {
  // Loaded from the parent directory, as the acceptance Lighthouse row requires the config: it must find its
  // website's files beside itself, not in the current directory.
  const load = async (label: string, cmd: string, script: string): Promise<unknown> => {
    const result = await runCommand(cmd, ['-e', script], {
      cwd: path.dirname(cwd),
      timeout: 120_000,
      unsetEnv: isTestRunnerEnv,
    });
    expect(result.exitCode, commandFailureMessage(`load ${label}`, result, 120_000)).toBe(0);
    return JSON.parse(result.stdout.trim().split('\n').at(-1)!) as unknown;
  };
  const lighthouse = (await load(
    '.lighthouserc.cjs',
    process.execPath,
    `process.stdout.write(JSON.stringify(require(${JSON.stringify(path.join(cwd, '.lighthouserc.cjs'))}).ci.collect) + '\\n')`,
  )) as { staticDistDir?: string; startServerCommand?: string; url: string[] };
  expect(lighthouse.staticDistDir, 'ssr Lighthouse still reads a static dist/').toBeUndefined();
  const lighthousePort = ASTRO_PREVIEW.exec(lighthouse.startServerCommand ?? '')?.[1];
  expect(
    lighthousePort,
    `ssr Lighthouse startServerCommand does not run astro preview: ${lighthouse.startServerCommand ?? ''}`,
  ).toBeDefined();
  for (const url of lighthouse.url)
    expect(new URL(url).port, `ssr Lighthouse URL ${url}`).toBe(lighthousePort);
  // Under a detected agent, Astro backgrounds a preview started without it.
  expect(lighthouse.startServerCommand, 'ssr Lighthouse startServerCommand').toContain('--ignore-lock');
  console.log(`[frontend-modes] ssr Lighthouse serves the build with astro preview`);
}

/**
 * The suggestion line in SSR mode, asked of the built Worker: an English page requested in German, as a first visit,
 * after a dismissal and after a stored choice (gco-devkit#1618).
 */
const SUGGESTION_PROBES: readonly Probe[] = [
  { path: `/${WEBSITE}/en/`, headers: { 'Accept-Language': 'de-DE,de;q=0.9' } },
  {
    path: `/${WEBSITE}/en/`,
    headers: { 'Accept-Language': 'de-DE,de;q=0.9', Cookie: 'lang-offer=1' },
  },
  {
    path: `/${WEBSITE}/en/`,
    headers: { 'Accept-Language': 'de-DE,de;q=0.9', Cookie: 'locale=en' },
  },
];

/** The text of an element's contents, tags stripped and whitespace collapsed. */
const text = (html: string): string =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * The server renders the whole line into the first visit's HTML, in German, linking the German page, with none of
 * the picker module's `data-lang-offer` hooks on its root, so the module fetches nothing; after a dismissal or a
 * stored choice it renders none.
 */
async function expectServerSuggestion(cwd: string, probed: readonly ProbeAnswer[]): Promise<void> {
  const strings = JSON.parse(
    await readFile(path.join(cwd, 'public/_i18n/offer/de.json'), 'utf-8'),
  ) as {
    line: string;
    link: string;
    close: string;
  };
  const [first, dismissed, chosen] = probed;
  expect(
    probed.map(({ status }) => status),
    'the suggestion probes answered',
  ).toEqual([200, 200, 200]);
  const html = first?.body ?? '';
  const found = /<aside\b[^>]*\bdata-lang-suggestion\b[^>]*>/.exec(html);
  const root = found?.[0];
  expect(root, 'the first visit carries no server-rendered suggestion line').toBeDefined();
  expect(root, 'the line is shown, in German').toMatch(/\blang="de"/);
  expect(root, 'the line is shown').not.toMatch(/\bhidden\b/);
  expect(html, "the picker module's offer hook is on the page").not.toMatch(/\bdata-lang-offer="/);
  const paragraph =
    /<p\b[^>]*>([\s\S]*?<a\b[^>]*\bdata-lang-offer-link\b[\s\S]*?)<\/p>/.exec(
      html.slice(found?.index ?? 0),
    )?.[1] ?? '';
  expect(text(paragraph), 'the line and its link, a space between').toBe(
    `${strings.line} ${strings.link}`,
  );
  expect(paragraph, 'the link leads to the German page').toMatch(
    new RegExp(`href="/${WEBSITE}/de/"`),
  );
  expect(html, "the close button's name").toContain(`aria-label="${strings.close}"`);
  for (const [label, answer] of [
    ['after a dismissal', dismissed],
    ['after a stored choice', chosen],
  ] as const)
    expect(answer?.body ?? '', `a suggestion line ${label}`).not.toMatch(
      /\bdata-lang-(?:suggestion|offer)\b/,
    );
}

/** The package name of a lockfile key, `name@version`. */
const keyName = (key: string): string => key.slice(0, key.lastIndexOf('@'));

/**
 * `scan:osv` from the project root, after `mode:ssr`: no vulnerability and no licence violation names a package that
 * is in the lockfile now and either was not in `before` or is one the switch declares (`SSR_PACKAGES`). Both halves
 * of the scan must have run, the graded set must hold packages, and the findings must be readable
 * (`findingsOnNewPackages` reports an unread table), or the comparison grades nothing.
 */
async function expectNoFindingsOnSwitchedPackages(
  projectDir: string,
  websiteRoot: string,
  before: ReadonlySet<string>,
): Promise<void> {
  const pkg = JSON.parse(await readFile(path.join(websiteRoot, 'package.json'), 'utf-8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const declared = { ...pkg.dependencies, ...pkg.devDependencies };
  expect(
    SSR_PACKAGES.filter((name) => declared[name] === undefined),
    'packages mode:ssr installs that the switched website does not declare',
  ).toEqual([]);
  const after = lockfilePackages(await readFile(path.join(projectDir, 'pnpm-lock.yaml'), 'utf-8'));
  // `before` without the switch's own packages, so each of their versions counts as new and is graded.
  const baseline = new Set([...before].filter((key) => !SSR_PACKAGES.includes(keyName(key))));
  const added = [...after].filter((key) => !baseline.has(key));
  expect(
    SSR_PACKAGES.filter((name) => !added.some((key) => keyName(key) === name)),
    'packages mode:ssr installs that the lockfile does not hold',
  ).toEqual([]);
  const timeout = 10 * 60_000;
  const scan = await runCommand('pnpm', ['run', 'scan:osv'], { cwd: projectDir, timeout });
  const tail = scan.output.slice(-3000);
  expect(
    osvVulnerabilityTotal(scan),
    `ssr scan:osv printed no vulnerability summary:\n${tail}`,
  ).toBeDefined();
  expect(licenseResolutionRan(scan), `ssr scan:osv: ${describeLicenseOutcome(scan)}\n${tail}`).toBe(
    true,
  );
  expect(
    findingsOnNewPackages(scan, baseline, after),
    `scan:osv findings on packages mode:ssr installed (${added.length} graded)`,
  ).toEqual([]);
  console.log(
    `[frontend-modes] ssr scan:osv exit ${scan.exitCode}: no finding on the ${added.length} packages mode:ssr installed or added`,
  );
}

/**
 * The website's own gates, right after `mode:ssr` and before any dev server or build, as a product runs them, one at
 * a time: each exits 0 and reports the work it did.
 * Every one of them failed here once (gco-devkit#832, gco-devkit#1389): each mode type-checks and lints every source
 * file in its TypeScript program, so a package the switch removes or a directive only one mode needs fails the other
 * mode, and the server `t` this mode's unit tests reach imports `cloudflare:workers`, which only the vitest alias
 * resolves outside workerd. `tsconfig.json` excludes SSR mode's config fragment from `include`; this mode's
 * `src/config/frontend-mode.ts` re-exports it, so the program holds it and the adapter's types.
 */
async function expectWebsiteGates(cwd: string): Promise<void> {
  const timeout = 8 * 60_000;
  const run = (args: string[]): Promise<CommandResult> =>
    runCommand('pnpm', ['run', ...args], { cwd, timeout, unsetEnv: isTestRunnerEnv });
  const passed = (label: string, result: CommandResult): void =>
    expect(result.exitCode, commandFailureMessage(`ssr ${label}`, result, timeout)).toBe(0);

  const code = await run(['lint:code', '--format', 'json']);
  passed('lint:code', code);
  expect(countEslintFiles(code), 'ssr lint:code linted no file (no-op proof)').toBeGreaterThan(0);
  expect(code.output, 'ssr lint:code did not lint the SSR config fragment').toContain(
    '/src/config/modes/ssr-workers.ts',
  );

  const tsc = await run(['lint:tsc', '--extendedDiagnostics', '--listFiles']);
  passed('lint:tsc', tsc);
  const tscFiles = Number(/^Files:\s+(\d+)/m.exec(tsc.output)?.[1] ?? 0);
  expect(tscFiles, 'ssr lint:tsc read no file (no-op proof)').toBeGreaterThan(0);
  for (const file of ['/src/config/modes/ssr-workers.ts', '/@astrojs/cloudflare/dist/index.d.ts']) {
    expect(tsc.output, `ssr lint:tsc did not check ${file}`).toContain(file);
  }

  const astro = await run(['lint:astro']);
  passed('lint:astro', astro);
  expect(
    astroCheckSummary(astro.output)?.files ?? 0,
    'ssr lint:astro checked no file (no-op proof)',
  ).toBeGreaterThan(0);

  const svelte = await run(['lint:svelte', '--output', 'machine']);
  passed('lint:svelte', svelte);
  expect(
    countSvelteCheckFiles(svelte),
    'ssr lint:svelte checked no file (no-op proof)',
  ).toBeGreaterThan(0);

  const dir = await mkdtemp(path.join(tmpdir(), 'gco-frontend-modes-unit-'));
  try {
    const reportFile = path.join(dir, 'report.json');
    const unit = await run(['test:unit', '--reporter=json', `--outputFile.json=${reportFile}`]);
    passed('test:unit', unit);
    const report = { ...unit, report: await readFile(reportFile, 'utf-8').catch(() => '') };
    expect(countTotalTests(report), 'ssr test:unit ran no test (no-op proof)').toBeGreaterThan(0);
    // This file imports the server `t` the mode's re-export names, here SSR's: the one that reads `cloudflare:workers`.
    expect(
      countTestsForFile(report, 'src/i18n/served-locale.unit.test.ts'),
      'ssr test:unit ran no test of src/i18n/served-locale.unit.test.ts',
    ).toBeGreaterThan(0);
    console.log(
      `[frontend-modes] ssr gates green: eslint ${countEslintFiles(code)} files, tsc ${tscFiles}, ` +
        `astro check ${astroCheckSummary(astro.output)!.files}, svelte-check ${countSvelteCheckFiles(svelte)}, ` +
        `test:unit ${countTotalTests(report)} tests`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function build(cwd: string, mode: string): Promise<void> {
  await rm(path.join(cwd, 'dist'), { recursive: true, force: true });
  await runOrThrow(cwd, ['run', 'build'], `${mode} astro build`);
}

describe('run — each website mode serves every locale route [gco-devkit#552]', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = (await loadSharedScaffolds()).fullMultiStack;
  });

  it.skipIf(gate.skip)(
    `static mode: astro dev, astro build and astro preview serve every locale route (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const cwd = path.join(copy, websiteDir(WEBSITE));
          expect(await readFile(path.join(cwd, 'src/config/frontend-mode.ts'), 'utf-8')).toContain(
            "from './modes/static.ts'",
          );
          const locales = await declaredLocales(cwd);
          await devTwice(cwd, 'static', locales);
          await build(cwd, 'static');
          expect(
            existsSync(path.join(cwd, 'public/_headers')),
            'a website of several has public/_headers',
          ).toBe(false);
          expect(await readFile(path.join(cwd, 'dist/_headers'), 'utf-8')).toBe(
            await stagingRule(cwd),
          );
          const preview = await serveAndFetch({
            cwd,
            args: astroPreview,
            paths: routesFor(locales),
            followUp: ogPaths,
          });
          expectEveryRoute('static astro preview', preview, locales);
          expectOgImage('static astro preview', preview);
        },
        { label: 'frontend-modes-static' },
      );
    },
    ROW_TIMEOUT,
  );

  it.skipIf(gate.skip)(
    `SSR Workers mode: astro dev, astro build and the built Worker under astro preview serve every locale route (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const cwd = path.join(copy, websiteDir(WEBSITE));
          const before = lockfilePackages(
            await readFile(path.join(copy, 'pnpm-lock.yaml'), 'utf-8'),
          );
          await runOrThrow(cwd, ['run', 'mode:ssr'], 'mode:ssr');
          expect(await readFile(path.join(cwd, 'src/config/frontend-mode.ts'), 'utf-8')).toContain(
            "from './modes/ssr-workers.ts'",
          );
          await expectNoFindingsOnSwitchedPackages(copy, cwd, before);
          await expectWebsiteGates(cwd);
          const locales = await declaredLocales(cwd);
          await expectAdapterVitePlugin(cwd);
          await devTwice(cwd, 'ssr', locales);
          await build(cwd, 'ssr');
          // The Worker renders the pages: the build emits its Build Output, in the `development` mode the plain
          // build names, and no HTML document for any locale route, so a 200 below cannot be a prerendered asset.
          expect(await buildMode(cwd), 'the plain ssr build').toBe('development');
          expect(
            existsSync(path.join(cwd, BUILD_OUTPUT, 'workers/default/worker.config.json')),
            'ssr build emitted no Worker config',
          ).toBe(true);
          const documents = [
            ...(await readdir(path.join(cwd, BUILD_OUTPUT), { recursive: true })),
            ...(await readdir(path.join(cwd, 'dist'), { recursive: true })),
          ].filter((file) => file.endsWith('.html'));
          expect(documents, 'ssr build prerendered HTML documents').toEqual([]);
          expect(
            locales,
            'the scaffold serves German, which the suggestion line probes offer',
          ).toContain('de');
          const worker = await serveAndFetch({
            cwd,
            args: astroPreview,
            paths: routesFor(locales),
            followUp: ogPaths,
            probes: [...SUGGESTION_PROBES, ...NOT_FOUND_PROBES],
          });
          expectEveryRoute('ssr astro preview (built Worker)', worker, locales);
          expectOgImage('ssr astro preview (built Worker)', worker);
          await expectServerSuggestion(cwd, worker.probed.slice(0, SUGGESTION_PROBES.length));
          expectNotFound(
            'ssr astro preview (built Worker)',
            worker.probed.slice(SUGGESTION_PROBES.length),
          );
          await expectWorkerServedConfigs(cwd);
          // The CI jobs that run these checks get only the build's `dist/` (gco-website-ci.yml).
          await rm(path.join(cwd, '.astro'), { recursive: true, force: true });
          await expectServedPageChecks(cwd, locales);

          // `deploy:staging` builds the `staging` Build Output and `cf deploy --prebuilt` reads it; `--dry-run` stops
          // before any upload and needs no account.
          const dry = await runCommand('pnpm', ['run', 'deploy:staging', '--dry-run'], {
            cwd,
            timeout: 12 * 60_000,
            unsetEnv: isTestRunnerEnv,
            env: { CF_SEND_TELEMETRY: 'false', CLOUDFLARE_DEPENDENCIES_INSTRUMENTATION: 'false' },
          });
          expect(
            dry.exitCode,
            commandFailureMessage('ssr deploy:staging --dry-run', dry, 12 * 60_000),
          ).toBe(0);
          expect(dry.output, 'cf deploy reached its dry-run exit').toContain(
            '--dry-run: exiting now.',
          );
          expect(await buildMode(cwd), 'the Build Output deploy:staging deploys').toBe('staging');
          const zone = /^const zone = '([^']+)';$/m.exec(
            await readFile(path.join(cwd, 'cloudflare.config.ts'), 'utf-8'),
          )?.[1];
          expect(zone, 'cloudflare.config.ts names its zone').toBeDefined();
          const deployed = JSON.parse(
            await readFile(
              path.join(cwd, BUILD_OUTPUT, 'workers/default/worker.config.json'),
              'utf-8',
            ),
          ) as { name: string; triggers: unknown };
          const host = new URL((await readPackageConfig(cwd)).STAGING_SITE_URL).host;
          expect(deployed.name, 'the Worker deploy:staging deploys').toMatch(/-main-staging$/);
          expect(deployed.triggers, 'the routes deploy:staging deploys').toEqual(
            [`${host}/${WEBSITE}`, `${host}/${WEBSITE}/*`].map((pattern) => ({
              type: 'fetch',
              pattern,
              zone,
            })),
          );
          const headers = await readFile(
            path.join(cwd, BUILD_OUTPUT, 'workers/default/assets/_headers'),
            'utf-8',
          );
          expect(headers, 'the assets root _headers').toContain(await stagingRule(cwd));
          expect(headers, "the adapter's own rules are kept").toContain('Cache-Control');

          // Production leaves out the pseudo-locales, whose catalogs it does not upload.
          await runOrThrow(cwd, ['run', 'build:production'], 'ssr build:production');
          const userFacing = await declaredLocales(cwd, 'USER_FACING_LOCALES');
          const pseudo = locales.filter((locale) => !userFacing.includes(locale));
          expect(pseudo, 'the scaffold declares no pseudo-locale').not.toEqual([]);
          const production = await serveAndFetch({
            cwd,
            args: astroPreview,
            paths: routesFor([...userFacing, ...pseudo]),
          });
          expectEveryRoute('ssr production build', production, userFacing, pseudo);
        },
        { label: 'frontend-modes-ssr' },
      );
    },
    ROW_TIMEOUT,
  );
});
