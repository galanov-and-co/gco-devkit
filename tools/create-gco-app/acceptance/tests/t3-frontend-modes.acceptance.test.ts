/**
 * T3 — each frontend mode serves every locale route from each of its servers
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
 *  | static | `astro dev`, first start       | 200 per locale route            |
 *  | static | `astro dev`, second start      | 200, `lang`, `<h1>` per locale; |
 *  |        |                                | no dependency reload            |
 *  | static | `astro build`, `astro preview` | exit 0; 200, `lang`, `<h1>`     |
 *  | ssr    | `pnpm run mode:ssr`            | exit 0; the SSR fragment is in  |
 *  | ssr    | `astro dev`, twice             | as static                       |
 *  | ssr    | `astro build`                  | exit 0; a Worker config and no  |
 *  |        |                                | prerendered HTML document       |
 *  | ssr    | the built Worker, `wrangler    | 200, `lang`, `<h1>`             |
 *  |        | dev`                           |                                 |
 *
 * The first `astro dev` start after `mode:ssr` re-optimizes dependencies
 * mid-request: vite discovers `@inlang/paraglide-js/urlpattern-polyfill` and
 * reloads the program. On 2026-09-25 that first request once answered 200 with
 * an empty body, so the first start is held to its status only, and what it
 * served is logged. The second start is held to everything, including no
 * reload.
 *
 * Astro servers get `--ignore-lock`: under an agent (`CLAUDECODE`), Astro 7.2+
 * backgrounds `astro dev` and `astro preview` and the foreground exits 0, so the
 * server would not be this process group's to stop.
 */

import { existsSync } from 'node:fs';
import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  frontendDir,
  loadSharedScaffolds,
  RELOAD_MARKERS,
  requireTier,
  runCommand,
  serveAndFetch,
  Tier,
  withMutatedCopy,
  type GeneratedScaffold,
  type ServeResult,
} from '../harness/index.js';

const gate = requireTier(Tier.T3);

const FRONTEND = 'main';
const ROW_TIMEOUT = 40 * 60_000;

async function runOrThrow(cwd: string, args: string[], label: string): Promise<void> {
  const result = await runCommand('pnpm', args, { cwd, timeout: 12 * 60_000 });
  if (result.exitCode !== 0) {
    throw new Error(`${label} exited ${result.exitCode}:\n${result.output.slice(-4000)}`);
  }
}

/** The declared locales, read from the rendered `LOCALES` export. */
async function declaredLocales(frontend: string): Promise<string[]> {
  const source = await readFile(path.join(frontend, 'src/i18n/locales.ts'), 'utf-8');
  const list = /export const LOCALES = \[([^\]]*)\] as const;/.exec(source)?.[1];
  const locales = [...(list ?? '').matchAll(/'([^']+)'/g)].map((match) => match[1] ?? '');
  expect(locales.length, `no LOCALES export in ${frontend}/src/i18n/locales.ts`).toBeGreaterThan(0);
  return locales;
}

const routesFor = (locales: readonly string[]) => locales.map((locale) => `/${FRONTEND}/${locale}/`);

/** Every locale route answered 200 with its own `lang` and a non-empty `<h1>`. */
function expectEveryRoute(label: string, served: ServeResult, locales: readonly string[]): void {
  const tail = served.output.slice(-4000);
  expect(served.started, `${label}: the server never answered:\n${tail}`).toBe(true);
  expect(
    served.routes.map(({ path: routePath, status, lang }) => ({ path: routePath, status, lang })),
    `${label}: locale routes\n${tail}`,
  ).toEqual(routesFor(locales).map((routePath, i) => ({ path: routePath, status: 200, lang: locales[i] })));
  for (const route of served.routes) {
    expect(route.h1, `${label}: ${route.path} has no <h1>`).toBeTruthy();
  }
  console.log(`[frontend-modes] ${label}: ${JSON.stringify(served.routes)}`);
}

function reloadLines(output: string): string[] {
  return output.split('\n').filter((line) => RELOAD_MARKERS.test(line));
}

const astroDev = (port: number) => [
  'dotenv', '--', 'astro', 'dev', '--ignore-lock', '--host', '127.0.0.1', '--port', String(port),
];

/**
 * `astro dev` started twice. The first start after an install may re-optimize
 * dependencies mid-request (after `mode:ssr`, vite discovers
 * `@inlang/paraglide-js/urlpattern-polyfill`), so it must answer 200 and what
 * it served is logged. The second, warm start is held to every assertion and
 * must not reload.
 */
async function devTwice(cwd: string, mode: string, locales: readonly string[]): Promise<void> {
  const first = await serveAndFetch({ cwd, args: astroDev, paths: routesFor(locales) });
  expect(first.started, `${mode} astro dev (first start) never answered:\n${first.output.slice(-4000)}`).toBe(true);
  expect(first.routes.map((route) => route.status), `${mode} astro dev (first start)`).toEqual(locales.map(() => 200));
  console.log(
    `[frontend-modes] ${mode} astro dev (first start): ${JSON.stringify(first.routes)}; reload lines: ${JSON.stringify(reloadLines(first.output))}`,
  );
  const second = await serveAndFetch({ cwd, args: astroDev, paths: routesFor(locales) });
  expectEveryRoute(`${mode} astro dev (second start)`, second, locales);
  expect(reloadLines(second.output), `${mode} astro dev reloaded on a warm start:\n${second.output.slice(-4000)}`).toEqual([]);
}

async function build(cwd: string, mode: string): Promise<void> {
  await rm(path.join(cwd, 'dist'), { recursive: true, force: true });
  await runOrThrow(cwd, ['run', 'build'], `${mode} astro build`);
}

describe('T3 — each frontend mode serves every locale route [gco-devkit#552]', () => {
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
          const preview = await serveAndFetch({
            cwd,
            args: (port) => ['astro', 'preview', '--ignore-lock', '--host', '127.0.0.1', '--port', String(port)],
            paths: routesFor(locales),
          });
          expectEveryRoute('static astro preview', preview, locales);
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
          const locales = await declaredLocales(cwd);
          await devTwice(cwd, 'ssr', locales);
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
            paths: routesFor(locales),
          });
          expectEveryRoute('ssr wrangler dev (built Worker)', worker, locales);
        },
        { label: 'frontend-modes-ssr', excludeNodeModules: false },
      );
    },
    ROW_TIMEOUT,
  );
});
