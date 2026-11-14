/**
 * run — each frontend mode serves every locale route from each of its servers
 * (gco-devkit#552).
 *
 * gco-devkit#552 was a config line that broke only `astro dev` in static mode:
 * every page answered 500 while `astro build` and `astro preview` stayed green,
 * and only the e2e smoke inside the Docker live stack saw it. Nothing ran the
 * servers of SSR Workers mode at all. These rows run them on the host, on
 * `withMutatedCopy` copies of the shared `fullMultiStack` scaffold's
 * `frontend/main` (the shared scaffold itself is never touched):
 *
 *  | mode   | server                         | asserts                         |
 *  |--------|--------------------------------|---------------------------------|
 *  | static | `astro dev`, twice             | 200, `lang`, `<h1>` per locale; |
 *  |        |                                | the page's `og:image` URL is a  |
 *  |        |                                | PNG; no dependency optimized or |
 *  |        |                                | reload                          |
 *  | static | `astro build`, `astro preview` | exit 0; 200, `lang`, `<h1>`;    |
 *  |        |                                | the `og:image` PNG              |
 *  | ssr    | `pnpm run mode:ssr`            | exit 0; the SSR fragment is in  |
 *  | ssr    | `astro dev`, twice             | as static                       |
 *  | ssr    | `astro build`                  | exit 0; a Worker config and no  |
 *  |        |                                | prerendered HTML document       |
 *  | ssr    | the built Worker, `wrangler    | 200, `lang`, `<h1>`; the        |
 *  |        | dev`                           | `og:image` PNG                  |
 *  | ssr    | `pnpm run deploy:staging       | exit 0; the config wrangler     |
 *  |        | --dry-run`                     | deploys is `[env.staging]`'s    |
 *  |        |                                | name and routes; the assets     |
 *  |        |                                | root `_headers` holds the       |
 *  |        |                                | staging noindex rule            |
 *
 * The static rows also hold the staging noindex rule at the assets root,
 * `dist/_headers`: `fullMultiStack` has several frontends, so the build writes
 * it there (`src/config/staging-headers.ts`) and `public/_headers` is absent.
 *
 * The SSR build redirects `wrangler deploy` to `dist/<name>/server/wrangler.json`,
 * where `--env` is ignored: only a build run with `CLOUDFLARE_ENV` writes the
 * environment's name and routes there. Built without it, `deploy:staging`
 * uploaded the top-level Worker with no routes.
 *
 * Both starts are held to everything. The first `astro dev` after `mode:ssr`
 * is the one a mid-request dependency discovery shows on: a package the server
 * code imports and the SSR include (`src/config/modes/ssr-workers.ts`) does not
 * name is discovered there, vite reloads the workerd program, and the request
 * in flight can answer 200 with an empty body. The second, warm start would
 * not show it.
 *
 * Each server is also asked for the Open Graph image at the URL its own page
 * advertises in `og:image`, and for a sibling no page advertises. The endpoint
 * file differs by mode (`src/pages/og/[...route].png.ts` static,
 * `[...route].ts` SSR), and in SSR mode the advertised URL answered 404 while
 * every locale page answered 200.
 *
 * Servers and builds run without vitest's own environment
 * (`isTestRunnerEnv`), as a user's `pnpm dev` and `pnpm build` do.
 *
 * Astro servers get `--ignore-lock`: under an agent (`CLAUDECODE`), Astro 7.2+
 * backgrounds `astro dev` and `astro preview` and the foreground exits 0, so the
 * server would not be this process group's to stop.
 */

import { existsSync } from 'node:fs';
import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  commandFailureMessage,
  frontendDir,
  isTestRunnerEnv,
  loadSharedScaffolds,
  optimizedDependencies,
  RELOAD_MARKERS,
  requireTier,
  runCommand,
  serveAndFetch,
  Tier,
  withMutatedCopy,
  type GeneratedScaffold,
  type ServeResult,
} from '../harness/index.js';

const gate = requireTier(Tier.Run);

const FRONTEND = 'main';
const ROW_TIMEOUT = 40 * 60_000;

async function runOrThrow(cwd: string, args: string[], label: string): Promise<void> {
  const timeout = 12 * 60_000;
  const result = await runCommand('pnpm', args, { cwd, timeout, unsetEnv: isTestRunnerEnv });
  if (result.exitCode !== 0) throw new Error(commandFailureMessage(label, result, timeout));
}

/** A list of locales, read from a rendered export of `src/i18n/locales.ts`: `LOCALES` unless named. */
async function declaredLocales(frontend: string, name = 'LOCALES'): Promise<string[]> {
  const source = await readFile(path.join(frontend, 'src/i18n/locales.ts'), 'utf-8');
  const list = new RegExp(`export const ${name} = \\[([^\\]]*)\\] as const;`).exec(source)?.[1];
  const locales = [...(list ?? '').matchAll(/'([^']+)'/g)].map((match) => match[1] ?? '');
  expect(locales.length, `no ${name} export in ${frontend}/src/i18n/locales.ts`).toBeGreaterThan(0);
  return locales;
}

const routesFor = (locales: readonly string[]) => locales.map((locale) => `/${FRONTEND}/${locale}/`);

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
    ...routesFor(locales).map((routePath, i) => ({ path: routePath, status: 200, lang: locales[i] })),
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
 * The advertised image answered 200 as a PNG with a body under this frontend's base, and its unadvertised sibling
 * 404. The body counts: a request a reload cuts answers 200 with none.
 */
function expectOgImage(label: string, served: ServeResult): void {
  const answers = served.followed.map(({ path: routePath, status, contentType, length }) =>
    status === 200 ? { path: routePath, status, contentType, empty: length === 0 } : { path: routePath, status },
  );
  expect(answers, `${label}: the og:image URL the page advertises\n${served.output.slice(-4000)}`).toEqual([
    { path: `/${FRONTEND}/og/site.png`, status: 200, contentType: 'image/png', empty: false },
    { path: `/${FRONTEND}/og/no-such-image.png`, status: 404 },
  ]);
  console.log(`[frontend-modes] ${label}: ${JSON.stringify(answers)}`);
}

function reloadLines(output: string): string[] {
  return output.split('\n').filter((line) => RELOAD_MARKERS.test(line));
}

const astroDev = (port: number) => [
  'dotenv', '--', 'astro', 'dev', '--ignore-lock', '--host', '127.0.0.1', '--port', String(port),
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
  unserved: readonly string[] = [],
): Promise<void> {
  await runOrThrow(cwd, ['run', 'i18n:sync'], `${mode} i18n:sync`);
  await rm(path.join(cwd, 'node_modules/.vite'), { recursive: true, force: true });
  for (const start of ['first start', 'second start']) {
    const served = await serveAndFetch({
      cwd,
      args: astroDev,
      paths: routesFor([...locales, ...unserved]),
      followUp: ogPaths,
    });
    const label = `${mode} astro dev (${start})`;
    // The package first: an empty page is what a mid-request discovery serves.
    expect(optimizedDependencies(served.output), `${label} optimized dependencies mid-request`).toEqual([]);
    expect(reloadLines(served.output), `${label} reloaded:\n${served.output.slice(-4000)}`).toEqual([]);
    expectEveryRoute(label, served, locales, unserved);
    expectOgImage(label, served);
  }
}

/** The staging noindex rule the build writes for this frontend, from its `STAGING_SITE_URL`. */
async function stagingRule(cwd: string): Promise<string> {
  const pkg = JSON.parse(await readFile(path.join(cwd, 'package.json'), 'utf-8')) as {
    config: { STAGING_SITE_URL: string };
  };
  return `${new URL(pkg.config.STAGING_SITE_URL).origin}/${FRONTEND}/*\n  X-Robots-Tag: noindex\n`;
}

async function build(cwd: string, mode: string): Promise<void> {
  await rm(path.join(cwd, 'dist'), { recursive: true, force: true });
  await runOrThrow(cwd, ['run', 'build'], `${mode} astro build`);
}

describe('run — each frontend mode serves every locale route [gco-devkit#552]', () => {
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
          const cwd = path.join(copy, frontendDir(FRONTEND));
          expect(await readFile(path.join(cwd, 'src/config/frontend-mode.ts'), 'utf-8')).toContain(
            "from './modes/static.ts'",
          );
          const locales = await declaredLocales(cwd);
          await devTwice(cwd, 'static', locales);
          await build(cwd, 'static');
          expect(existsSync(path.join(cwd, 'public/_headers')), 'a frontend of several has public/_headers').toBe(false);
          expect(await readFile(path.join(cwd, 'dist/_headers'), 'utf-8')).toBe(await stagingRule(cwd));
          const preview = await serveAndFetch({
            cwd,
            args: (port) => ['astro', 'preview', '--ignore-lock', '--host', '127.0.0.1', '--port', String(port)],
            paths: routesFor(locales),
            followUp: ogPaths,
          });
          expectEveryRoute('static astro preview', preview, locales);
          expectOgImage('static astro preview', preview);
        },
        { label: 'frontend-modes-static', excludeNodeModules: false },
      );
    },
    ROW_TIMEOUT,
  );

  it.skipIf(gate.skip)(
    `SSR Workers mode: astro dev, astro build and the built Worker under wrangler dev serve every locale route (${gate.reason})`,
    async () => {
      await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const cwd = path.join(copy, frontendDir(FRONTEND));
          await runOrThrow(cwd, ['run', 'mode:ssr'], 'mode:ssr');
          expect(await readFile(path.join(cwd, 'src/config/frontend-mode.ts'), 'utf-8')).toContain(
            "from './modes/ssr-workers.ts'",
          );
          // SSR mode serves the user-facing languages; the pseudo-locales' catalogs are never uploaded, so their
          // routes answer 404 (decisions.md PD-106).
          const locales = await declaredLocales(cwd, 'USER_FACING_LOCALES');
          const unserved = (await declaredLocales(cwd)).filter((locale) => !locales.includes(locale));
          expect(unserved, 'no pseudo-locale to prove SSR mode leaves unserved').not.toEqual([]);
          await devTwice(cwd, 'ssr', locales, unserved);
          await build(cwd, 'ssr');
          // The Worker renders the pages: the build emits its server bundle
          // and no HTML document for any locale route, so a 200 below cannot
          // be a prerendered asset.
          const dist = path.join(cwd, 'dist', FRONTEND);
          expect(existsSync(path.join(dist, 'server/wrangler.json')), 'ssr build emitted no Worker config').toBe(true);
          const documents = (await readdir(dist, { recursive: true })).filter((file) => file.endsWith('.html'));
          expect(documents, 'ssr build prerendered HTML documents').toEqual([]);
          const worker = await serveAndFetch({
            cwd,
            args: (port) => ['wrangler', 'dev', '--ip', '127.0.0.1', '--port', String(port)],
            paths: routesFor([...locales, ...unserved]),
            followUp: ogPaths,
          });
          expectEveryRoute('ssr wrangler dev (built Worker)', worker, locales, unserved);
          expectOgImage('ssr wrangler dev (built Worker)', worker);

          // `deploy:staging` builds with CLOUDFLARE_ENV, so the config wrangler is redirected to
          // carries [env.staging]; `--dry-run` stops before any upload and needs no account.
          await runOrThrow(cwd, ['run', 'deploy:staging', '--dry-run'], 'ssr deploy:staging --dry-run');
          const declared = (parseToml(await readFile(path.join(cwd, 'wrangler.toml'), 'utf-8')) as {
            env: { staging: { name: string; routes: unknown[] } };
          }).env.staging;
          const deployed = JSON.parse(await readFile(path.join(dist, 'server/wrangler.json'), 'utf-8')) as {
            name: string;
            routes: unknown;
            targetEnvironment: unknown;
          };
          expect(declared.name).toMatch(/-main-staging$/);
          expect(
            { name: deployed.name, routes: deployed.routes, targetEnvironment: deployed.targetEnvironment },
            'the config deploy:staging uploads',
          ).toEqual({ name: declared.name, routes: declared.routes, targetEnvironment: 'staging' });
          const headers = await readFile(path.join(dist, 'client/_headers'), 'utf-8');
          expect(headers, 'the assets root _headers').toContain(await stagingRule(cwd));
          expect(headers, "the adapter's own rules are kept").toContain('Cache-Control');
        },
        { label: 'frontend-modes-ssr', excludeNodeModules: false },
      );
    },
    ROW_TIMEOUT,
  );
});
