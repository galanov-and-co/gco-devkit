/**
 * run — website checks.
 *
 * Covers every website check row, three-phase, against an installed scaffold:
 *
 *  | check                     | positive + no-op proof       | negative          |
 *  |---------------------------|------------------------------|-------------------|
 *  | build (astro)             | `dist/` non-empty;           | breaking import;  |
 *  |                           | assert-build's summary:      | an emptied        |
 *  |                           | catalogs > 0, messages > 0   | `public/_i18n/`   |
 *  |                           |                              | catalog, named    |
 *  | format:check              | runs                         | mis-indented file |
 *  | lint:css                  | runs; files-linted > 0       | stylelint rule    |
 *  |                           | (copy) a px `--text-*` token | px `font-size` in |
 *  |                           | with a reasoned disable      | `.astro`; px      |
 *  |                           | passes                       | `--text-*` token; |
 *  |                           |                              | reasonless disable|
 *  | lint:code                 | runs; files-linted > 0       | no-debugger rule; |
 *  |                           |                              | deep `.svelte`    |
 *  |                           |                              | boundary import;  |
 *  |                           |                              | `.svelte` a11y    |
 *  | lint:astro                | astro check's summary: root  | astro type error  |
 *  |                           | is this website, files >=   |                   |
 *  |                           | `.astro` sources, 0 errors   |                   |
 *  | lint:svelte               | `.svelte` sources > 0;       | `.svelte` type err|
 *  |                           | completed diagnostics run    |                   |
 *  | test:unit (+coverage)     | tests > 0                    | failing test;     |
 *  |                           |                              | coverage-drop     |
 *  | test:unit (svelte island) | ISLAND-FILE tests > 0        | broken island     |
 *  |                           | (file-attributed, not suite) | assertion         |
 *  | test:unit (arch fitness)  | FITNESS-FILE tests > 0       | shared→modules    |
 *  |                           | (file-attributed, green)     | `.svelte` import  |
 *  | test:integration          | tests > 0                    | failing test      |
 *  | a11y                      | REPORT: pages scanned > 0,   | `<img>` no alt;   |
 *  |                           | all served 200; NO preview   | stacked 40px      |
 *  |                           | daemon left listening        | buttons (REPORT:  |
 *  |                           |                              | `target-size`)    |
 *  | seo:check                 | REPORT from this run:        | break a <title>   |
 *  |                           | totalFiles = built pages + 1 |                   |
 *  |                           | (the sitemap)                |                   |
 *  | test:build                | both build test FILES        | head image alt    |
 *  |                           | collected (file-attributed)  | kept with its     |
 *  |                           |                              | isolation marks;  |
 *  |                           |                              | a picker row's    |
 *  |                           |                              | own name w/o lang |
 *  | performance:page-weight   | REPORT: island JS measured,  | bloat the HTML    |
 *  |                           | attributed, and walked       | document;         |
 *  |                           | (not a table parse)          | bloat the island  |
 *  |                           |                              | import graph;     |
 *  |                           |                              | a React island    |
 *  |                           |                              | page              |
 *  | performance:lighthouse    | exit 0; this run saved one   | (no clean neg)    |
 *  |                           | scored lhr per configured    |                   |
 *  |                           | run × configured URL, each   |                   |
 *  |                           | of a configured page, the    |                   |
 *  |                           | website's own among them    |                   |
 *
 * PAGE WEIGHT (island hydration JS). `performance:page-weight` reported
 * `javascript: 0 B` on every hydrated page while it read markup only:
 * island entries load through a runtime `import()` off `<astro-island>`
 * attributes, which markup-only discovery never parsed. Its positive therefore
 * parses the tool's own JSON report — never the printed table, whose columns are
 * presentation — and asserts island JS was measured, attributed to the island
 * that pulls it in, charged to the `javascript` budget, and reached through the
 * import graph. Two negatives split the mechanism: one breaches through the HTML
 * document (measurable long before any graph walk), one breaches through the
 * island's own import graph and grows the document by nothing. A third asserts
 * the React fallback island end to end — a React fallback island page fails the Svelte-sized
 * `script` budget and passes ONLY with a per-page entry keyed on the real page
 * path (`/<componentName>/…`).
 *
 * THE PROBE ISLAND. The website template ships no island, so every row whose
 * subject is one (`lint:svelte`, the island unit test, the two `.svelte`
 * `lint:code` negatives, the fitness negative and the island page-weight rows)
 * installs `acceptance/fixtures/probe-island/` (a `counter` module and an
 * `island-probe` page under `src/pages/<defaultLocale>/`) into its
 * `withMutatedCopy` copy and runs its positive there as well as its negative.
 *
 * SVELTE ISLANDS. The `lint:svelte` gate + the `.svelte` compile
 * path of the existing checks are proved non-vacuously here:
 *  - `lint:svelte` positive proves the website contains `.svelte` sources and
 *    svelte-check reports a completed diagnostics run; its negative injects a
 *    `.svelte` TS error → non-zero exit. Current svelte-check prints no checked-
 *    file count, so claiming one from stdout would be fabricated evidence.
 *  - the Svelte unit-test positive attributes the reporter count to the island
 *    test FILE (a suite-wide `numTotalTests > 0` is VACUOUS w.r.t. `.svelte`
 *    collection); its negative breaks the island assertion.
 *  - two `lint:code` negatives prove existing gates are NOT vacuous on
 *    `.svelte`: a deep cross-module import fires `local/module-boundary` (the
 *    mandatory silent-hole guard), and an `<img>` without `alt` fires
 *    `svelte/valid-compile` — the ENTIRE static a11y net for `.svelte`, so its repeatable proof is MANDATORY (a11y keep-or-drop:
 *    KEPT, upgraded from optional; it costs one extra mutated-copy run but is
 *    the only static a11y coverage `.svelte` has).
 *
 * ARCHITECTURE FITNESS. The scaffold ships an always-on
 * `src/architecture.unit.test.ts` — the ONLY automated gate for circular
 * dependencies + `src/shared/`→`@/modules/` isolation (`local/module-boundary`
 * does barrel-only enforcement, no cycle detection). Its scanner covers
 * `.ts`/`.tsx`/`.svelte`. Proved here under `test:unit`: the positive attributes
 * the reporter count to the FITNESS FILE (green on the shared scaffold, and on
 * the probe-island copy, which adds a domain module);
 * the negative injects a `src/shared/` `.svelte` island importing `@/modules/` —
 * a violation a `.svelte`-blind scanner would miss, so it doubles as the
 * scanner's `.svelte`-coverage proof.
 *
 * `performance:lighthouse` is positive+no-op only (threshold /
 * environment sensitive) — no negative mutation. Its positive still gates on
 * exit 0, so lhci's `error`-level assertions (category scores >= 0.95 on
 * mobile, LCP, unused and unminified JS/CSS, font-display) fail the row, and a
 * template change that breaches one is what the row should report.
 *
 * Two of them are switched off for this row: `total-blocking-time` and
 * `categories:performance`, whose score weighs TBT. Lighthouse simulates TBT
 * from the main-thread work it observes, times its 4x CPU slowdown, so CPU
 * contention from other jobs on a shared fleet box inflates it: an unchanged
 * scaffold has breached the product's 150 ms budget there with every run above
 * it. The product budget stays the gate where it was calibrated: each
 * product's own CI runs it on a hosted runner (`gco-website-ci.yml`). The row
 * instead holds each URL's best run to `FLEET_TBT_CEILING_MS` (600 ms, in
 * `harness/lighthouse-tbt.ts`) and prints every run's TBT and `benchmarkIndex`.
 * The gap is deliberate: a template regression between 150 and 600 ms
 * surfaces only in product CI.
 *
 * `vrt:check` is a website row too, but `run-website-visual` registers its two
 * keys (`VISUAL_ROW_KEYS`), so the Docker-run rows run and are timed on their
 * own; this file registers every other website row (`{ except: VISUAL_ROW_KEYS }`).
 *
 * NO-OP RULES:
 *  - lint:css / lint:code run with a JSON formatter → files-linted > 0.
 *  - test:unit / test:integration parse the vitest JSON reporter → tests > 0.
 *  - test:build attributes tests to each of its two files.
 *  - build asserts `dist/` is non-empty and parses assert-build's summary.
 *
 * `multi-website` asserts PER-INSTANCE: both `main` and `admin`
 * websites are asserted. The FIRST (`main`) runs every row above; the SECOND
 * (`admin`) runs three, chosen by which property is per-instance:
 *
 *  | kept on a later website | why it is per-instance                         |
 *  |--------------------------|------------------------------------------------|
 *  | `build` [positive]             | `astro.config.ts` carries the per-instance      |
 *  |                          | `base: '/<name>'` + `outDir: 'dist/<name>/'`    |
 *  |                          | pair, and the no-op proof reads this instance's |
 *  |                          | own `dist/`. (It is not the only interpolated   |
 *  |                          | website config — `.axe.json`, `.lighthouserc`, |
 *  |                          | `psi.config.json`, `robots.txt` and the VRT     |
 *  |                          | pair follow the same base — but it is the one   |
 *  |                          | `build` reads.)                                 |
 *  | `lint:astro` [positive]        | `astro check` is a TYPE layer `build` does not  |
 *  |                          | run; `BaseLayout.astro` types against the       |
 *  |                          | instance's own interpolated `package.json`      |
 *  |                          | (`#pkg`). The pages themselves now ship         |
 *  |                          | verbatim, so this is the row's one per-instance |
 *  |                          | input.                                          |
 *  | `performance:page-weight`| the per-page budget key is the page path the    |
 *  | — React island           | interpolated `base` produces                    |
 *  |                          | (`/<name>/<defaultLocale>/react-probe`), and    |
 *  |                          | the three legs                                  |
 *  |                          | assert exactly that: no entry FAILS, an entry   |
 *  |                          | keyed `/react-probe` still FAILS, and one keyed |
 *  |                          | on the real per-instance path PASSES            |
 *
 * The rest run identical tooling over identically rendered sources with
 * verbatim (non-interpolated) configs, so a second execution repeats work
 * rather than covering a second thing. Two consequences worth stating: the
 * later instance's `vrt:check` rows go with them (they are currently RED on a
 * pinned-image drift, so that signal now comes from the first instance only),
 * and its `performance:page-weight` island/document negatives go while the
 * per-page BUDGET-KEY property above stays covered.
 */

import { readdir, readFile, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  builtPagePaths,
  countEslintFiles,
  countFilesRecursive,
  countStylelintFiles,
  countSvelteCheckFiles,
  countTestsForFile,
  countTotalTests,
  astroCheckSummary,
  builtHtmlPages,
  eslintMessages,
  websiteDir,
  stylelintWarnings,
  lintCssDigest,
  loadSharedScaffolds,
  mutations,
  pageWeightPage,
  readLighthouseRuns,
  fleetTbtVerdict,
  readNewestA11yReport,
  readNewestPageWeightReport,
  readSeoReport,
  readUnitCoverageFile,
  requireTier,
  rowGate,
  runCommand,
  runVitestJson,
  VISUAL_ROW_KEYS,
  Tier,
  vitestThresholdBreaches,
  withMutatedCopy,
  type CommandResult,
  type GeneratedScaffold,
  type InstanceBattery,
  type VitestJsonResult,
  withoutCommandEcho,
} from '../harness/index.js';
import {
  installProbeIsland,
  PROBE_ISLAND_TEST_SUFFIX,
  probeIslandPagePath,
} from '../harness/probe-island.js';
import { feScript, websiteBuildOnce } from '../harness/website-build.js';
import { freeLoopbackPort } from '../harness/free-port.js';
import { ownedPreviewPids } from '../harness/preview-pids.js';

/**
 * Reported-path suffix of the scaffolded architecture fitness test. Attributing
 * the reporter's per-file test count to THIS file proves the always-on fitness
 * gate is actually collected and green — a suite-wide `numTotalTests > 0`
 * cannot distinguish "fitness test ran green" from "fitness test silently
 * dropped, other tests carried the total".
 */
const ARCH_FITNESS_TEST_SUFFIX = 'src/architecture.unit.test.ts';


const gate = requireTier(Tier.Run);

/** Count authored `.svelte` sources, excluding dependency/build/generated trees. */
async function countSvelteSources(dir: string): Promise<number> {
  const excluded = new Set(['node_modules', 'dist', 'generated']);
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }

  let count = 0;
  for (const entry of entries) {
    if (excluded.has(entry.name)) continue;
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) count += await countSvelteSources(absolute);
    else if (entry.isFile() && entry.name.endsWith('.svelte')) count += 1;
  }
  return count;
}

/**
 * Concatenate every stylesheet Astro emitted under `dist/`.
 *
 * The bundled stylesheet's filename carries a content hash (`_astro/*.css`), so
 * it cannot be named; and a build may legitimately emit more than one. Reading
 * all of them and joining keeps the assertion about what the SITE ships rather
 * than about one file's name.
 */
async function emittedCss(distDir: string): Promise<string> {
  let entries;
  try {
    entries = await readdir(distDir, { withFileTypes: true });
  } catch {
    return '';
  }

  let css = '';
  for (const entry of entries) {
    const absolute = path.join(distDir, entry.name);
    if (entry.isDirectory()) css += await emittedCss(absolute);
    else if (entry.isFile() && entry.name.endsWith('.css')) {
      css += await readFile(absolute, 'utf-8');
    }
  }
  return css;
}

/**
 * The emitted-CSS selector for a probe utility.
 *
 * Tailwind escapes the bracket pair in an arbitrary-value utility, so the class
 * `mt-[17px]` is the selector `.mt-\[17px\]`. Asserting on the raw class string
 * would match the utility's own name wherever it appears (a source map, a
 * comment) instead of a real rule.
 */
function probeSelector(utility: string): string {
  return `.${utility.replace(/[[\]]/g, (bracket) => `\\${bracket}`)}`;
}

/**
 * Install the Playwright Chromium browser for a website instance (the
 * "browsers" capability). The website `a11y` check runs axe in a REAL host
 * Chromium via `@axe-core/playwright` — unlike `vrt:check`, which uses the
 * pinned Playwright Docker image.
 *
 * Run from the WEBSITE directory: the `playwright` bin is provided by the
 * website's `@playwright/test` devDependency (the scaffold ROOT only carries
 * `@playwright/cli`, a different bin). `playwright install` is idempotent (a
 * host-wide browser cache); a failure is surfaced so an a11y test failure is
 * never mistaken for a missing-browser gap.
 */
async function installBrowsers(
  scaffold: GeneratedScaffold,
  websiteName: string,
): Promise<void> {
  const result = await runCommand(
    'pnpm',
    ['exec', 'playwright', 'install', 'chromium'],
    {
      cwd: path.join(scaffold.projectDir, websiteDir(websiteName)),
      timeout: 8 * 60_000,
    },
  );
  if (result.exitCode !== 0) {
    throw new Error(
      `playwright install chromium failed (exit ${result.exitCode}):\n` +
        result.output,
    );
  }
}

/**
 * The Chrome `lhci` launches for `performance:lighthouse`: the host's own when
 * `CHROME_PATH` names one, else the Chromium {@link installBrowsers} put in
 * Playwright's cache. chrome-launcher finds no Chrome on a host without one
 * installed, as on the fleet runners (packed run 44161895440: `Chrome
 * installation not found`); the scaffold's own CI runs on a hosted image that
 * ships Chrome.
 */
let lighthouseEnv: Record<string, string> = {};

/**
 * Chromium's sandbox starts neither as root (`Running as root without --no-sandbox
 * is not supported`) nor where the host lets no unprivileged user open a user
 * namespace (`No usable sandbox!`), and the fleet's Linux runners are one or the
 * other. The pages here are the scaffold's own. `autorun` hands every `--collect.*`
 * flag to its `collect` step.
 */
const lighthouseArgs: string[] = [
  ...(process.platform === 'linux' ? ['--collect.settings.chromeFlags=--no-sandbox'] : []),
  // `autorun` hands every `--assert.*` flag to its `assert` step, which merges
  // it into the config's assertions: these two go off and the rest stay. The
  // header says why, and what the row asserts on TBT instead.
  '--assert.assertions.total-blocking-time=off',
  '--assert.assertions.categories:performance=off',
];

async function playwrightChromium(
  scaffold: GeneratedScaffold,
  websiteName: string,
): Promise<string> {
  const result = await runCommand(
    'node',
    ['-e', "process.stdout.write(require('@playwright/test').chromium.executablePath())"],
    { cwd: path.join(scaffold.projectDir, websiteDir(websiteName)), timeout: 60_000 },
  );
  if (result.exitCode !== 0) {
    throw new Error(`could not read Playwright's Chromium path:\n` + result.output);
  }
  return result.stdout.trim();
}

/**
 * The pids of the `astro preview` servers the a11y check left for ONE website
 * directory, by process, never by port: {@link ownedPreviewPids} over `ps` and
 * the directory's `.astro/preview.json`. `ps` rather than a `pkill -f "astro
 * preview"` pattern: the daemon's command line is `node …/astro.mjs preview`,
 * which that pattern never matched.
 */
async function previewPids(websiteDir: string): Promise<string[]> {
  const roots = [...new Set([websiteDir, await realpath(websiteDir).catch(() => websiteDir)])];
  const listing = await runCommand('ps', ['-axww', '-o', 'pid=,command='], { cwd: '/tmp', timeout: 10_000 });
  const lockPids: number[] = [];
  for (const root of roots) {
    try {
      const lock = JSON.parse(await readFile(path.join(root, '.astro', 'preview.json'), 'utf-8')) as { pid?: unknown };
      if (typeof lock.pid === 'number') lockPids.push(lock.pid);
    } catch {
      // No lock: this Astro wrote none, or no server ran here.
    }
  }
  return ownedPreviewPids(listing.stdout, roots, lockPids);
}

/**
 * The env for one `pnpm run a11y`: a free loopback port as `PREVIEW_PORT`, so
 * the check's preview server never binds the default 4321 another lane or
 * checkout may be using.
 */
async function a11yEnv(): Promise<Record<string, string>> {
  return { PREVIEW_PORT: String(await freeLoopbackPort()) };
}

/**
 * Stop every preview server {@link previewPids} finds for `websiteDir` — a
 * SAFETY NET, not the mechanism under test.
 *
 * The scaffolded script stops its own daemon (`astro preview stop`, then a
 * SIGKILL escalation), and the positive row reads the leak BEFORE this runs.
 * That ordering matters: leak detection has to happen before the net catches
 * anything, or this helper would hide the very regression it was written for.
 *
 * It stays because a crashed or timed-out run can still leave a daemon behind,
 * and the next run in that directory adopts it through the lock file and scans
 * STALE content: a negative against a mutated copy passing because the
 * surviving server still served the unmutated original (a no-op false-positive).
 * A copy carries its source's lock, so the shared directory's servers are
 * stopped before each copy is made.
 */
async function stopPreviews(websiteDir: string): Promise<void> {
  for (const pid of await previewPids(websiteDir)) {
    try {
      process.kill(Number(pid), 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
}

/**
 * Run the website check matrix against ONE website instance.
 * `full-multi-stack` registers this twice (the per-instance assertion).
 *
 * The FIRST website runs every row; every LATER one runs only the rows NOT
 * registered through `firstInstanceOnly` — see the header's per-instance table.
 */
function websiteChecks(
  getScaffold: () => GeneratedScaffold,
  name: string,
  battery: InstanceBattery,
): void {
  describe(`website "${name}"`, () => {
    /**
     * Registration gate for this instance's battery. Every row below names its
     * key; `rows(key)` yields `it` when this battery runs the row and a
     * registrar that registers NOTHING when it does not — never `it.skip`,
     * which would report a skip for a row that does not exist here.
     *
     * The rows a LATER website does not run all invoke the same tool over the
     * same rendered sources with the same non-interpolated config as the first
     * instance — `eslint.config.js`, `prettier.config.cjs`, the two vitest
     * configs and `tsconfig.json` ship verbatim — so a second execution repeats
     * work rather than covering a second thing.
     */
    const rows = rowGate('website', it, { battery, except: VISUAL_ROW_KEYS });

    const feDir = (scaffold: GeneratedScaffold) =>
      path.join(scaffold.projectDir, websiteDir(name));

    /**
     * Build the website once (`harness/website-build.ts`) — many checks
     * (a11y, seo, test:build) need dist/. Per instance: this `describe` runs
     * twice.
     *
     * **Five call sites** on the FULL battery: the Tailwind positive, `a11y`,
     * `seo:check`, `test:build` and `performance:lighthouse`. The page-weight
     * positive builds its own probe-island copy instead: the shared scaffold
     * has no island to measure. The `build` positive below deliberately does
     * NOT route through here: it is an assertion about the build, not a
     * prerequisite for one. On the PER-INSTANCE battery all five call sites are
     * unregistered, so this memo has ZERO callers there, and costs nothing.
     */
    const ensureBuilt = websiteBuildOnce(getScaffold, name);

    /**
     * Run `body` on a `withMutatedCopy` copy that carries the probe island
     * (`acceptance/fixtures/probe-island/`). The template ships no island, so
     * every row whose subject is one installs it, for its positive and its
     * negative alike; the shared scaffold never sees it.
     */
    const withIslandCopy = <T,>(
      label: string,
      body: (copy: string, fe: string) => Promise<T>,
    ): Promise<T> =>
      withMutatedCopy(
        getScaffold().projectDir,
        async (copy) => {
          await installProbeIsland(copy, name, await mutations.projectDefaultLocale(copy));
          return body(copy, path.join(copy, websiteDir(name)));
        },
        { label },
      );

    /** Build a copy's website; throws with the build's tail when it fails. */
    const buildCopy = async (fe: string, label: string): Promise<void> => {
      const built = await runCommand('pnpm', ['run', 'build'], {
        cwd: fe,
        timeout: 8 * 60_000,
      });
      if (built.exitCode !== 0) {
        throw new Error(`${label} build failed:\n` + built.output.slice(-2500));
      }
    };

    // ── build (astro) ────────────────────────────────────────────────────
    rows('build:positive').skipIf(gate.skip)(
      `build — produces a non-empty dist/ [positive] (${gate.reason})`,
      async () => {
        const scaffold = getScaffold();
        const result = await feScript(scaffold, name, { script: 'build' });
        expect(
          result.exitCode,
          `website ${name} build failed:\n` + result.output.slice(-2500),
        ).toBe(0);
        // No-op proof — Astro must have emitted dist/.
        const distCount = await countFilesRecursive(
          path.join(feDir(scaffold), 'dist'),
        );
        expect(
          distCount,
          `website ${name} build emitted no dist/ output`,
        ).toBeGreaterThan(0);
        // The chain's last step, `scripts/i18n/assert-build.ts`, read real
        // catalogs: its own summary, parsed, not exit 0 alone.
        const asserted = /Build asserts passed: (\d+) catalogs of (\d+) messages/.exec(
          result.output,
        );
        expect(
          asserted,
          `website ${name} build printed no assert-build summary:\n` +
            result.output.slice(-2500),
        ).not.toBeNull();
        expect(Number(asserted![1]), 'assert-build compared 0 catalogs').toBeGreaterThan(0);
        expect(Number(asserted![2]), 'assert-build found 0 source messages').toBeGreaterThan(0);
      },
      10 * 60_000,
    );

    rows('build:negative').skipIf(gate.skip)('build — fails on a breaking import [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateWebsiteBuild(copy, name);
          return runCommand('pnpm', ['run', 'build'], {
            cwd: path.join(copy, websiteDir(name)),
            timeout: 8 * 60_000,
          });
        },
        { label: `fe-${name}-build-neg` },
      );
      expect(
        result.exitCode,
        `website ${name} build must FAIL on a build-breaking import:\n` +
          result.output.slice(-2500),
      ).not.toBe(0);
    }, 12 * 60_000);

    // The build's catalog assert, red on an emptied compiled catalog. The copy
    // is built first (assert-build reads `dist/`), then the chain's last step
    // runs on its own: `pnpm build` would re-run `i18n:sync`, which recompiles
    // the catalog the mutation emptied.
    rows('build:assert:negative').skipIf(gate.skip)(
      'build — its catalog assert fails on an emptied public/_i18n/<tag>.json, naming the tag [negative]',
      async () => {
        const scaffold = getScaffold();
        const { tag, result } = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            const fe = path.join(copy, websiteDir(name));
            await buildCopy(fe, 'assert-build-neg');
            const emptied = await mutations.mutateWebsiteEmptyCatalog(copy, name);
            const run = await runCommand('pnpm', ['exec', 'tsx', 'scripts/i18n/assert-build.ts'], {
              cwd: fe,
              timeout: 4 * 60_000,
            });
            return { tag: emptied, result: run };
          },
          { label: `fe-${name}-assert-build-neg` },
        );
        expect(
          result.exitCode,
          `website ${name} assert-build must FAIL on an emptied ${tag} catalog:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);
        // Emptied, it lacks every key it must hold.
        expect(result.output).toMatch(
          new RegExp(`public/_i18n/${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.json: lacks (\\d+) of the \\1 keys it must hold`),
        );
      },
      14 * 60_000,
    );

    // ── tailwind scan boundary ───────────────────────────────────────────
    /**
     * The emitted stylesheet contains the utilities the SITE uses, and nothing
     * from the build tooling beside it (gco-devkit#217).
     *
     * Tailwind v4 scans the project root automatically unless the stylesheet
     * says otherwise, so `scripts/`, `tests/` and every dotfile feed the scan
     * and every utility-looking string in them becomes a real rule in the
     * shipped CSS. Nothing downstream notices: the build succeeds, the page
     * renders, the budget absorbs it, and the dead CSS grows with the repo
     * rather than with the site.
     *
     * The correction has TWO halves — `source(none)` to switch the root scan
     * off, and an `@source` glob that actually resolves (Tailwind resolves it
     * relative to the CSS FILE) — and only a runtime reading of the emitted CSS
     * can tell the fixed pair apart from a stylesheet that now scans nothing.
     * Hence the live-utility assertion below and the differential negative.
     */
    rows('tailwind-scan:positive').skipIf(gate.skip)(
      'tailwind — the emitted stylesheet keeps the utilities the site uses [positive]',
      async () => {
        const scaffold = getScaffold();
        await ensureBuilt();
        const css = await emittedCss(path.join(feDir(scaffold), 'dist'));

        // No-op proof: a stylesheet that emitted nothing would satisfy
        // every absence claim in the negative row below, so the positive row
        // is what establishes that this build emits utilities at all.
        expect(
          css.length,
          `website ${name} emitted no CSS at all under dist/`,
        ).toBeGreaterThan(0);
        // `max-w-4xl` is on the `<main>` of every page the template ships.
        expect(
          css.includes('.max-w-4xl'),
          `website ${name} stylesheet lost .max-w-4xl — the scan is bounded to nothing`,
        ).toBe(true);
      },
      12 * 60_000,
    );

    rows('tailwind-scan:negative').skipIf(gate.skip)(
      'tailwind — a utility written in build tooling never reaches the stylesheet [negative]',
      async () => {
        const scaffold = getScaffold();
        const css = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateWebsiteTailwindScanProbes(copy, name);
            const feRoot = path.join(copy, websiteDir(name));
            const result = await runCommand('pnpm', ['run', 'build'], {
              cwd: feRoot,
              timeout: 8 * 60_000,
            });
            expect(
              result.exitCode,
              `website ${name} build failed with the scan probes planted:\n` +
                result.output.slice(-2500),
            ).toBe(0);
            return emittedCss(path.join(feRoot, 'dist'));
          },
          { label: `fe-${name}-tailwind-scan-neg` },
        );

        const inTooling = probeSelector(mutations.TAILWIND_SCAN_PROBES.buildTooling);

        // The control arm, one entry per extension the glob declares. One probe
        // in per extension, one out, from ONE build: without the present-claims
        // the absence claim below passes on a build that emitted nothing, and
        // without one per extension the row reads the glob's BASE while its
        // extension LIST — where `.md` and `.html` silently fell out once — goes
        // ungated (gco-devkit#217).
        const sourceArm: readonly (readonly [string, string])[] = [
          ['src/t3-tailwind-scan-probe.ts', mutations.TAILWIND_SCAN_PROBES.pageSource],
          ['src/t3-tailwind-scan-probe.md', mutations.TAILWIND_SCAN_PROBES.pageMarkdown],
          ['src/t3-tailwind-scan-probe.html', mutations.TAILWIND_SCAN_PROBES.pageHtml],
        ];
        // A loop over a derived set is vacuous when the set is empty; pin its size.
        expect(sourceArm).toHaveLength(3);

        for (const [probeFile, utility] of sourceArm) {
          const selector = probeSelector(utility);
          expect(
            css.includes(selector),
            `website ${name} stylesheet is missing ${selector}, planted in ${probeFile} — ` +
              "the Tailwind @source glob does not scan that file's extension, so a " +
              'utility named only there is dropped from the shipped stylesheet',
          ).toBe(true);
        }

        expect(
          css.includes(inTooling),
          `website ${name} stylesheet contains ${inTooling}, planted under scripts/ — ` +
            'the Tailwind scan still reaches build tooling',
        ).toBe(false);
      },
      14 * 60_000,
    );

    // ── format:check ─────────────────────────────────────────────────────
    rows('format:check:positive').skipIf(gate.skip)('format:check — passes on a clean scaffold [positive]', async () => {
      const result = await feScript(getScaffold(), name, { script: 'format:check' });
      expect(
        result.exitCode,
        `website ${name} format:check failed:\n` + result.output.slice(-2000),
      ).toBe(0);
    }, 8 * 60_000);

    rows('format:check:negative').skipIf(gate.skip)('format:check — fails on a mis-indented file [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateWebsiteFormat(copy, name);
          return runCommand('pnpm', ['run', 'format:check'], {
            cwd: path.join(copy, websiteDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label: `fe-${name}-format-neg` },
      );
      expect(
        result.exitCode,
        `website ${name} format:check must FAIL on an unformatted file:\n` +
          result.output.slice(-2500),
      ).not.toBe(0);
    }, 10 * 60_000);

    // ── lint:css ─────────────────────────────────────────────────────────
    rows('lint:css:positive').skipIf(gate.skip)(
      'lint:css — passes; files-linted > 0 [positive]',
      async () => {
        const scaffold = getScaffold();
        // The scaffold's `lint:css` is stylelint; run it with the JSON
        // formatter for the files-linted proof.
        const result = await runCommand(
          'pnpm',
          [
            'exec',
            'stylelint',
            'src/**/*.{css,astro,html,mdx}',
            '--formatter',
            'json',
          ],
          { cwd: feDir(scaffold), timeout: 6 * 60_000 },
        );
        expect(
          result.exitCode,
          `website ${name} stylelint reported issues on a clean scaffold:\n` +
            result.output.slice(-1500),
        ).toBe(0);
        expect(
          countStylelintFiles(result),
          `website ${name} stylelint linted 0 files — no-op`,
        ).toBeGreaterThan(0);
      },
      8 * 60_000,
    );

    /**
     * `lint:css` with stylelint's JSON report, on a `withMutatedCopy` copy.
     * Extra arguments reach the script's own `stylelint` call, so the copy is
     * linted with the scaffold's glob, `--cache` and `--max-warnings 0`.
     */
    const lintCssJsonOnCopy = (
      label: string,
      mutate: (copy: string, name: string) => Promise<void>,
    ): Promise<CommandResult> =>
      withMutatedCopy(
        getScaffold().projectDir,
        async (copy) => {
          await mutate(copy, name);
          return runCommand('pnpm', ['run', 'lint:css', '--formatter', 'json'], {
            cwd: path.join(copy, websiteDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label: `fe-${name}-${label}` },
      );

    /**
     * A units negative fails on exactly ONE problem: the named rule, in the file
     * the mutation wrote. Exit 2 is stylelint's "problems found"; 1 (a crash) and
     * 78 (a config error) mean it never graded the file. The single-problem pin
     * keeps the class-name pattern or strict-value from standing in for the rule.
     */
    const expectOnlyProblem = (
      result: CommandResult,
      file: string,
      rule: string,
      text?: string,
    ): void => {
      const report = lintCssDigest(result);
      expect(result.exitCode, `website ${name} lint:css must exit 2 on ${rule}: ${report}`).toBe(2);
      const problems = stylelintWarnings(result);
      expect(
        problems,
        `website ${name} lint:css must report only ${rule}: ${report}`,
      ).toHaveLength(1);
      const [problem] = problems;
      expect(problem!.rule).toBe(rule);
      expect(
        problem!.source.endsWith(`/${file}`),
        `problem is in ${problem!.source}, not ${file}`,
      ).toBe(true);
      if (text !== undefined) expect(problem!.text).toBe(text);
    };

    rows('lint:css:negative').skipIf(gate.skip)(
      'lint:css — fails on a stylelint rule violation [negative]',
      async () => {
        const result = await lintCssJsonOnCopy('css-neg', mutations.mutateWebsiteLintCss);
        expectOnlyProblem(result, 'src/styles/global.css', mutations.LINT_CSS_NEGATIVE_RULE);
      },
      10 * 60_000,
    );

    rows('lint:css:px-font-size-astro:negative').skipIf(gate.skip)(
      'lint:css — fails on a px font-size in an .astro <style> block [negative]',
      async () => {
        const result = await lintCssJsonOnCopy(
          'css-px-astro-neg',
          mutations.mutateWebsiteCssPxFontSizeAstro,
        );
        expectOnlyProblem(result, mutations.UNITS_PROBE_ASTRO, mutations.PX_FONT_SIZE_RULE);
      },
      10 * 60_000,
    );

    rows('lint:css:px-text-token:negative').skipIf(gate.skip)(
      'lint:css — fails on a px --text-* token in global.css @theme [negative]',
      async () => {
        const result = await lintCssJsonOnCopy(
          'css-px-token-neg',
          mutations.mutateWebsiteCssPxTextToken,
        );
        expectOnlyProblem(result, 'src/styles/global.css', mutations.PX_FONT_SIZE_RULE);
      },
      10 * 60_000,
    );

    rows('lint:css:descriptionless-disable:negative').skipIf(gate.skip)(
      'lint:css — fails on a px disable comment with no reason [negative]',
      async () => {
        const result = await lintCssJsonOnCopy(
          'css-descless-neg',
          mutations.mutateWebsiteCssDescriptionlessDisable,
        );
        expectOnlyProblem(
          result,
          mutations.UNITS_PROBE_ASTRO,
          '--report-descriptionless-disables',
          `Disable for "${mutations.PX_FONT_SIZE_RULE}" is missing a description`,
        );
      },
      10 * 60_000,
    );

    rows('lint:css:reasoned-px-token:positive').skipIf(gate.skip)(
      'lint:css — passes on a px --text-* token whose disable comment gives a reason [positive]',
      async () => {
        let css = '';
        const result = await withMutatedCopy(
          getScaffold().projectDir,
          async (copy) => {
            await mutations.mutateWebsiteCssReasonedPxToken(copy, name);
            const fe = path.join(copy, websiteDir(name));
            css = await readFile(path.join(fe, 'src/styles/global.css'), 'utf-8');
            return runCommand('pnpm', ['run', 'lint:css', '--formatter', 'json'], {
              cwd: fe,
              timeout: 6 * 60_000,
            });
          },
          { label: `fe-${name}-css-reasoned-px-pos` },
        );
        expect(css, 'the copy does not carry the reasoned px token').toContain(
          mutations.REASONED_PX_TOKEN,
        );
        expect(
          result.exitCode,
          `website ${name} lint:css refused a px token with a reasoned disable: ${lintCssDigest(result)}`,
        ).toBe(0);
        // No-op proof: global.css was graded, and with nothing to report. The
        // disable comment is also proof the rule fired on the token: under
        // `reportNeedlessDisables`, a comment that silenced nothing is an error.
        expect(stylelintWarnings(result)).toEqual([]);
        expect(
          countStylelintFiles(result),
          `website ${name} stylelint linted 0 files — no-op`,
        ).toBeGreaterThan(0);
        expect(result.output).toContain('/src/styles/global.css"');
      },
      10 * 60_000,
    );

    // ── lint:code ────────────────────────────────────────────────────────
    rows('lint:code:positive').skipIf(gate.skip)(
      'lint:code — passes; files-linted > 0 [positive]',
      async () => {
        const scaffold = getScaffold();
        const result = await runCommand(
          'pnpm',
          ['exec', 'eslint', '.', '--max-warnings', '0', '--format', 'json'],
          { cwd: feDir(scaffold), timeout: 6 * 60_000 },
        );
        expect(
          result.exitCode,
          `website ${name} eslint reported findings on a clean scaffold:\n` +
            result.output.slice(-1500),
        ).toBe(0);
        expect(
          countEslintFiles(result),
          `website ${name} eslint linted 0 files — no-op`,
        ).toBeGreaterThan(0);
      },
      8 * 60_000,
    );

    rows('lint:code:negative').skipIf(gate.skip)('lint:code — fails on a rule violation [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateWebsiteLintCode(copy, name);
          return runCommand('pnpm', ['run', 'lint:code'], {
            cwd: path.join(copy, websiteDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label: `fe-${name}-lint-neg` },
      );
      expect(
        result.exitCode,
        `website ${name} lint:code must FAIL on a no-debugger violation:\n` +
          result.output.slice(-2500),
      ).not.toBe(0);
    }, 10 * 60_000);

    // ── lint:astro ───────────────────────────────────────────────────────
    rows('lint:astro:positive').skipIf(gate.skip)('lint:astro — passes on a clean scaffold [positive]', async () => {
      const result = await feScript(getScaffold(), name, { script: 'lint:astro' });
      expect(
        result.exitCode,
        `website ${name} lint:astro failed:\n` + result.output.slice(-2000),
      ).toBe(0);
      // Proof of work: `astro check`'s summary, read from the website itself and
      // counting at least every `.astro` source. Pointed at no files (an empty
      // `--root`) it exits 0 the same, still counting the tsconfig's 208 files;
      // the root it names is what differs.
      const fe = feDir(getScaffold());
      const astroSources = (await readdir(path.join(fe, 'src'), { recursive: true })).filter((rel) =>
        rel.endsWith('.astro'),
      ).length;
      expect(astroSources, `website ${name} src/ holds no .astro file`).toBeGreaterThan(0);
      const summary = astroCheckSummary(result.output);
      expect(
        summary,
        `website ${name} lint:astro printed no \`Result (N files)\` summary:\n` +
          result.output.slice(-2000),
      ).toBeDefined();
      expect(
        summary!.root && (await realpath(summary!.root).catch(() => summary!.root)),
        `astro check read another root than website ${name}:\n` + result.output.slice(-2000),
      ).toBe(await realpath(fe));
      expect(
        summary!.files,
        `astro check read ${summary!.files} files; src/ alone holds ${astroSources} .astro files`,
      ).toBeGreaterThanOrEqual(astroSources);
      expect(summary!.errors).toBe(0);
    }, 8 * 60_000);

    rows('lint:astro:negative').skipIf(gate.skip)('lint:astro — fails on an astro type error [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateWebsiteLintAstro(copy, name);
          return runCommand('pnpm', ['run', 'lint:astro'], {
            cwd: path.join(copy, websiteDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label: `fe-${name}-astro-neg` },
      );
      expect(
        result.exitCode,
        `website ${name} lint:astro must FAIL on an astro type error:\n` +
          result.output.slice(-2500),
      ).not.toBe(0);
    }, 10 * 60_000);

    // ── lint:svelte (svelte-check on .svelte islands) ────────────────────
    // Positive proves there are authored `.svelte` inputs and that
    // svelte-check completed its diagnostics pass; negative injects a `.svelte`
    // TS error the type gate must catch. Both run on a copy carrying the probe
    // island: the template ships no `.svelte` file, so on the shared scaffold
    // svelte-check would pass over nothing.
    rows('lint:svelte:positive').skipIf(gate.skip)(
      'lint:svelte — passes on the probe island; sources exist and diagnostics complete [positive]',
      async () => {
        const { sources, result } = await withIslandCopy(
          `fe-${name}-svelte-lint-pos`,
          async (_copy, fe) => ({
            sources: await countSvelteSources(path.join(fe, 'src')),
            // Request the file count explicitly: recent svelte-check releases
            // can omit it from a successful human summary.
            result: await runCommand('pnpm', ['run', 'lint:svelte', '--output', 'machine'], {
              cwd: fe,
              timeout: 6 * 60_000,
            }),
          }),
        );
        expect(
          sources,
          `website ${name} contains 0 authored .svelte sources — no-op`,
        ).toBeGreaterThan(0);
        expect(
          result.exitCode,
          `website ${name} lint:svelte failed on a clean scaffold:\n` +
            result.output.slice(-2500),
        ).toBe(0);
        // The denominator comes from svelte-check's machine summary, not an
        // inferred count from the authored-source check above. The parser also
        // accepts the older human summary for other callers.
        expect(
          countSvelteCheckFiles(result),
          `website ${name} lint:svelte type-checked 0 files — no-op. ` +
            `Neither output shape carried a file count:\n` +
            result.output.slice(-1500),
        ).toBeGreaterThan(0);
      },
      8 * 60_000,
    );

    rows('lint:svelte:negative').skipIf(gate.skip)(
      'lint:svelte — fails on a .svelte type error [negative]',
      async () => {
        const result = await withIslandCopy(`fe-${name}-svelte-lint-neg`, async (copy, fe) => {
          await mutations.mutateWebsiteSvelteLint(copy, name);
          return runCommand('pnpm', ['run', 'lint:svelte'], {
            cwd: fe,
            timeout: 6 * 60_000,
          });
        });
        expect(
          result.exitCode,
          `website ${name} lint:svelte must FAIL on a .svelte type error:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);
        // Attribute the failure to the svelte-check type error, not an
        // incidental one. The mutator annotates `count: number` while
        // initializing it from `$state('...')` (a string) — a TS2322
        // "Type 'string' is not assignable to type 'number'" the type gate
        // must report. A wrong grep would false-FAIL this negative.
        expect(
          /TS2322|is not assignable/i.test(result.output),
          `the failure must be the svelte-check type error (number annotation ` +
            `initialized from a string):\n` + result.output.slice(-2000),
        ).toBe(true);
      },
      10 * 60_000,
    );

    /**
     * The website unit suite under the JSON reporter, in `fe`. Deliberately NOT
     * the `--coverage` run further down, even though `--coverage` is the only
     * argv difference: that flag is what makes the other run a coverage gate,
     * and folding a file-attribution positive onto it would report a
     * coverage-threshold regression as "the island test was not collected".
     */
    const unitSuiteJson = (fe: string): Promise<VitestJsonResult> =>
      runVitestJson(['run', '--config', 'vitest.unit.config.ts'], { cwd: fe, timeout: 8 * 60_000 });

    // ── test:unit — Svelte island file (file-attributed, NOT suite-wide) ──
    // The `.svelte` compile path of the existing Vitest check, on a copy
    // carrying the probe island. A suite-wide `numTotalTests > 0` stays true
    // even if the island's `.svelte` test is silently never collected — so this
    // positive attributes the reporter's per-file count to the island test
    // FILE. Its exit 0 is also the architecture fitness test green with a
    // domain module present, the state the fitness negative below breaks.
    rows('test:unit:svelte-island:positive').skipIf(gate.skip)(
      'test:unit — the probe .svelte island unit test is collected; file tests > 0 [positive]',
      async () => {
        const result = await withIslandCopy(`fe-${name}-svelte-test-pos`, (_copy, fe) =>
          unitSuiteJson(fe),
        );
        expect(
          result.exitCode,
          `website ${name} test:unit failed:\n` + result.output.slice(-2500),
        ).toBe(0);
        // No-op proof — the ISLAND test file itself must contribute > 0
        // tests. This is the non-vacuous `.svelte`-collection proof: a
        // suite-wide total cannot distinguish "island test ran" from "island
        // test silently dropped, other tests carried the total".
        expect(
          countTestsForFile(result, PROBE_ISLAND_TEST_SUFFIX),
          `website ${name} test:unit did not collect the .svelte island test ` +
            `(${PROBE_ISLAND_TEST_SUFFIX}) — @testing-library/svelte / the ` +
            `vitest svelte plugin is not picking up .svelte component tests:\n` +
            result.output.slice(-1500),
        ).toBeGreaterThan(0);
      },
      10 * 60_000,
    );

    rows('test:unit:svelte-island:negative').skipIf(gate.skip)(
      'test:unit — fails on a broken .svelte island assertion [negative]',
      async () => {
        const result = await withIslandCopy(`fe-${name}-svelte-test-neg`, async (copy, fe) => {
          await mutations.mutateWebsiteSvelteTest(copy, name);
          return runCommand('pnpm', ['run', 'test:unit'], {
            cwd: fe,
            timeout: 8 * 60_000,
          });
        });
        expect(
          result.exitCode,
          `website ${name} test:unit must FAIL when the .svelte island test's ` +
            `assertion is broken:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);
        // Attribute the failure to the flipped island assertion, not an
        // incidental one. The mutator flips the expected button text to
        // `Score: 999`, so the render assertion fails against the real
        // `Score: 0`; the injected value surfaces in the reporter's diff.
        // Matching the wrong string would false-FAIL this negative.
        expect(
          result.output.includes('Score: 999'),
          `the failure must be the broken island render assertion (expected ` +
            `button text "Score: 999"):\n` + result.output.slice(-2000),
        ).toBe(true);
      },
      12 * 60_000,
    );

    // ── test:unit — architecture fitness (scaffolded, always-on) ─────────
    // The fitness test (`src/architecture.unit.test.ts`) is the ONLY automated
    // gate for circular dependencies + shared→modules isolation (the ESLint
    // `local/module-boundary` rule does NO cycle detection). Its scanner covers
    // `.ts`/`.tsx`/`.svelte`. Positive: the file is collected and GREEN on the
    // shared scaffold (file-attributed, not suite-wide — a suite-wide total is
    // vacuous w.r.t. whether the fitness file ran). Green with a domain module
    // present is the probe-island copy's exit 0 above.
    rows('test:unit:arch-fitness:positive').skipIf(gate.skip)(
      'test:unit — the architecture fitness test is collected & green; file tests > 0 [positive]',
      async () => {
        const result = await unitSuiteJson(feDir(getScaffold()));
        expect(
          result.exitCode,
          `website ${name} test:unit failed:\n` + result.output.slice(-2500),
        ).toBe(0);
        // No-op proof — the ARCHITECTURE FITNESS file itself must
        // contribute > 0 tests. If it were silently not collected (renamed /
        // dropped from the scaffold) the scaffold would ship no cycle /
        // shared-isolation gate at all, yet a suite-wide total stays green.
        expect(
          countTestsForFile(result, ARCH_FITNESS_TEST_SUFFIX),
          `website ${name} test:unit did not collect the architecture fitness ` +
            `test (${ARCH_FITNESS_TEST_SUFFIX}) — the scaffold's always-on ` +
            `cycle / shared-isolation gate is missing:\n` +
            result.output.slice(-1500),
        ).toBeGreaterThan(0);
      },
      10 * 60_000,
    );

    rows('test:unit:arch-fitness:negative').skipIf(gate.skip)(
      'test:unit — fails on an architecture fitness violation (shared → modules .svelte import) [negative architecture-fitness]',
      async () => {
        // On a copy carrying the probe island: the violation imports its
        // module, and that module has to exist for the test run to be about
        // the fitness rule rather than about an unresolvable import.
        const result = await withIslandCopy(`fe-${name}-arch-fitness-neg`, async (copy, fe) => {
          await mutations.mutateWebsiteArchitectureFitness(copy, name);
          return runCommand('pnpm', ['run', 'test:unit'], {
            cwd: fe,
            timeout: 8 * 60_000,
          });
        });
        expect(
          result.exitCode,
          `website ${name} test:unit must FAIL when a src/shared/ .svelte ` +
            `file imports from @/modules/ (architecture fitness: shared ` +
            `isolation):\n` + result.output.slice(-2000),
        ).not.toBe(0);
        // Attribute the failure to the fitness test's shared-isolation
        // assertion, not an incidental one. Because the violation lives in a
        // `.svelte` file, this also pins the scanner's `.svelte` coverage: a
        // `.svelte`-blind scanner would leave `sharedFiles` empty and the gate
        // would pass vacuously.
        expect(
          /Shared infrastructure files must not depend on domain modules|architectural fitness: shared infrastructure isolation/i.test(
            result.output,
          ),
          `the failure must be the architecture fitness shared-isolation check ` +
            `firing on the .svelte file (not an unrelated error):\n` +
            result.output.slice(-2000),
        ).toBe(true);
      },
      12 * 60_000,
    );

    // ── lint:code — .svelte silent-hole negatives (existing gates) ────────
    // These prove EXISTING gates newly extended to `.svelte` are not vacuous.
    // Both run the real `lint:code` (`eslint .`) on a copy carrying the probe
    // island, first unmutated (the positive: the island lints clean, so the red
    // that follows is the mutation's), then mutated, and each asserts the
    // failure is attributable to the intended rule, not an incidental error.
    const lintIslandBeforeAndAfter = (
      label: string,
      mutate: (copy: string) => Promise<void>,
      args: readonly string[] = [],
    ): Promise<{ clean: CommandResult; mutated: CommandResult }> =>
      withIslandCopy(label, async (copy, fe) => {
        const lint = () =>
          runCommand('pnpm', ['run', 'lint:code', ...args], { cwd: fe, timeout: 6 * 60_000 });
        const clean = await lint();
        await mutate(copy);
        return { clean, mutated: await lint() };
      });
    rows('lint:code:svelte-boundary:negative').skipIf(gate.skip)(
      'lint:code — fails on a deep cross-module .svelte import [negative module-boundary]',
      async () => {
        const { clean, mutated: result } = await lintIslandBeforeAndAfter(
          `fe-${name}-svelte-boundary-neg`,
          (copy) => mutations.mutateWebsiteSvelteBoundary(copy, name),
        );
        expect(
          clean.exitCode,
          `website ${name} lint:code must pass on the unmutated probe island:\n` +
            clean.output.slice(-2000),
        ).toBe(0);
        expect(
          result.exitCode,
          `website ${name} lint:code must FAIL on a deep cross-module ` +
            `.svelte import (the highest-risk silent hole):\n` +
            result.output.slice(-2000),
        ).not.toBe(0);
        // Attribute the failure to `module-boundary`, not an incidental error.
        expect(
          /module-boundary|barrel import/i.test(result.output),
          `the failure must be the module-boundary rule firing on the .svelte ` +
            `file (not an unrelated error):\n` + result.output.slice(-2000),
        ).toBe(true);
      },
      10 * 60_000,
    );

    // MANDATORY: `svelte/valid-compile` is the ENTIRE static
    // a11y net for `.svelte` (no eslint-plugin-svelte a11y category; hand-rolled
    // a11y, no headless lib) — its repeatable proof must live here.
    rows('lint:code:svelte-a11y:negative').skipIf(gate.skip)(
      'lint:code — fails on a .svelte a11y violation [negative svelte/valid-compile]',
      async () => {
        // eslint's JSON report, so the finding is read by file and rule.
        const { clean, mutated: result } = await lintIslandBeforeAndAfter(
          `fe-${name}-svelte-a11y-neg`,
          (copy) => mutations.mutateWebsiteSvelteA11y(copy, name),
          ['--format', 'json'],
        );
        expect(
          clean.exitCode,
          `website ${name} lint:code must pass on the unmutated probe island:\n` +
            clean.output.slice(-2000),
        ).toBe(0);
        expect(
          result.exitCode,
          `website ${name} lint:code must FAIL on a .svelte a11y violation ` +
            `(svelte/valid-compile promotes compiler a11y_* warnings to errors):\n` +
            result.output.slice(-2000),
        ).not.toBe(0);
        // Attribute the failure to the compiler-a11y gate, from the report: every
        // error is `svelte/valid-compile` on the island, carrying the compiler's
        // `a11y_missing_attribute` code. A needle over the whole output cannot
        // do this — the copy's label puts `a11y` in every reported path.
        const errors = eslintMessages(result).filter((m) => m.severity === 2);
        const attributed = errors.filter(
          (m) =>
            m.filePath.endsWith(`/${mutations.SVELTE_ISLAND_FILE}`) &&
            m.ruleId === 'svelte/valid-compile' &&
            m.message.includes('(a11y_missing_attribute)'),
        );
        expect(
          attributed.length > 0 && attributed.length === errors.length,
          `the failure must be the svelte/valid-compile a11y gate firing on the ` +
            `island, and nothing else — errors in the report:\n` +
            JSON.stringify(errors, null, 2).slice(0, 2000) +
            `\n` + result.stderr.slice(-1000),
        ).toBe(true);
      },
      10 * 60_000,
    );

    // ── test:unit (+coverage) ────────────────────────────────────────────
    // Its own run, NOT `unitSuiteJson()`. `--coverage` is the sole argv
    // difference and it is exactly what this row gates: sharing a result with
    // the two file-attribution positives above would make a coverage-threshold
    // regression surface as "the island test was not collected". Keep it
    // separate — the duplicated run is the price of an attributable failure.
    rows('test:unit:positive').skipIf(gate.skip)(
      'test:unit — passes; numTotalTests > 0 [positive]',
      async () => {
        const scaffold = getScaffold();
        const result = await runVitestJson(
          ['run', '--coverage', '--config', 'vitest.unit.config.ts'],
          { cwd: feDir(scaffold), timeout: 8 * 60_000 },
        );
        expect(
          result.exitCode,
          `website ${name} test:unit failed:\n` + result.output.slice(-2500),
        ).toBe(0);
        expect(
          countTotalTests(result),
          `website ${name} test:unit ran 0 tests — no-op`,
        ).toBeGreaterThan(0);
      },
      10 * 60_000,
    );

    rows('test:unit:negative').skipIf(gate.skip)('test:unit — fails on a failing test [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateWebsiteTestUnit(copy, name);
          return runCommand('pnpm', ['run', 'test:unit'], {
            cwd: path.join(copy, websiteDir(name)),
            timeout: 8 * 60_000,
          });
        },
        { label: `fe-${name}-testunit-neg` },
      );
      expect(
        result.exitCode,
        `website ${name} test:unit must FAIL on a failing test:\n` +
          result.output.slice(-2500),
      ).not.toBe(0);
    }, 12 * 60_000);

    rows('test:unit:coverage-drop:negative').skipIf(gate.skip)(
      'test:unit — fails on a coverage-drop fixture [negative coverage-drop]',
      async () => {
        const scaffold = getScaffold();
        const { result, uncovered } = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateWebsiteCoverageDrop(copy, name);
            const fe = path.join(copy, websiteDir(name));
            const run = await runCommand('pnpm', ['run', 'test:unit'], {
              cwd: fe,
              timeout: 8 * 60_000,
            });
            // The copy is discarded on return: read istanbul's report inside it.
            return {
              result: run,
              uncovered: await readUnitCoverageFile(fe, mutations.UNCOVERED_TS_FILE),
            };
          },
          { label: `fe-${name}-cov-neg` },
        );
        expect(
          result.exitCode,
          `website ${name} test:unit must FAIL when an uncovered module ` +
            `drops coverage below the 90% gate:\n` + result.output.slice(-2000),
        ).not.toBe(0);
        // Attribute the failure to the threshold, on lines vitest prints only
        // after the suite passed and coverage was measured — never to
        // `/coverage/`, which pnpm's echo of `vitest run --coverage` carries on
        // every run, a broken test included.
        expect(
          vitestThresholdBreaches(result.output),
          `the failure must be vitest's 90% global-threshold gate refusing a ` +
            `metric:\n` + result.output.slice(-2000),
        ).toContainEqual(expect.objectContaining({ threshold: 90 }));
        // …and to the injected module: measured, and never run.
        expect(
          uncovered,
          `istanbul's report must hold the injected ${mutations.UNCOVERED_TS_FILE} ` +
            `with no statement run — it is what dropped coverage`,
        ).toMatchObject({ covered: 0 });
        expect(uncovered!.statements).toBeGreaterThan(0);
      },
      12 * 60_000,
    );

    // ── test:integration ─────────────────────────────────────────────────
    rows('test:integration:positive').skipIf(gate.skip)(
      'test:integration — passes; numTotalTests > 0 [positive]',
      async () => {
        const scaffold = getScaffold();
        const result = await runVitestJson(
          ['run', '--config', 'vitest.integration.config.ts'],
          { cwd: feDir(scaffold), timeout: 8 * 60_000 },
        );
        expect(
          result.exitCode,
          `website ${name} test:integration failed:\n` +
            result.output.slice(-2500),
        ).toBe(0);
        expect(
          countTotalTests(result),
          `website ${name} test:integration ran 0 tests — no-op`,
        ).toBeGreaterThan(0);
      },
      10 * 60_000,
    );

    rows('test:integration:negative').skipIf(gate.skip)(
      'test:integration — fails on a failing integration test [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateWebsiteTestIntegration(copy, name);
            return runCommand('pnpm', ['run', 'test:integration'], {
              cwd: path.join(copy, websiteDir(name)),
              timeout: 8 * 60_000,
            });
          },
          { label: `fe-${name}-testint-neg` },
        );
        expect(
          result.exitCode,
          `website ${name} test:integration must FAIL on a failing test:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);
      },
      12 * 60_000,
    );

    // ── a11y ─────────────────────────────────────────────────────────────
    rows('a11y:positive').skipIf(gate.skip)('a11y — passes against the built dist/ [positive]', async () => {
      const scaffold = getScaffold();
      await ensureBuilt();
      // Guard against a leaked preview server from a crashed prior run in this
      // directory. See `stopPreviews`.
      await stopPreviews(feDir(scaffold));
      const env = await a11yEnv();
      const result = await feScript(scaffold, name, { script: 'a11y', timeout: 10 * 60_000, env });
      // Read the leak BEFORE the safety net fires — `stopPreviews` below
      // would erase the evidence.
      const leaked = await previewPids(feDir(scaffold));
      await stopPreviews(feDir(scaffold));
      expect(
        result.exitCode,
        `website ${name} a11y failed:\n` + result.output.slice(-2500),
      ).toBe(0);
      // Against the ECHO-STRIPPED output. `pnpm run` prints `$ tsx
      // scripts/a11y/check-accessibility.ts` before running it, and that single
      // line satisfies TWO of the three alternatives below — so against the raw
      // output this No-op proof could not fail, however little the check
      // did. The how-to's "assert attribution on echo-stripped output" rule
      // exists for exactly this shape: a needle that appears in the command as
      // well as in its output.
      const emitted = withoutCommandEcho(result.output);
      expect(
        /accessib|axe|a11y/i.test(emitted),
        `website ${name} a11y produced no output — possible no-op:\n` +
          emitted.slice(-2000),
      ).toBe(true);

      // No-op proof, from the JSON report rather than the printed summary.
      // The string match above is inert against the failure this row exists to
      // catch: a run that never reaches a page still prints the word
      // "accessibility" a dozen times. What distinguishes a real check is that
      // axe ANALYZED something, and only the report says so.
      const report = await readNewestA11yReport(feDir(scaffold));
      expect(
        report.summary.totalPages,
        `a11y reported 0 scanned pages — it exited 0 without analyzing anything`,
      ).toBeGreaterThan(0);
      expect(
        report.scannedPages.map((p) => p.httpStatus),
        `every scanned page must have been served a 200 by the preview server`,
      ).toEqual(report.scannedPages.map(() => 200));
      // The free port reached Astro: every page came from the port this row
      // passed as PREVIEW_PORT, not the default 4321 another run may hold.
      expect(
        report.scannedPages.map((p) => new URL(p.url).port),
        `the a11y check must serve on the PREVIEW_PORT it was given (${env['PREVIEW_PORT']!})`,
      ).toEqual(report.scannedPages.map(() => env['PREVIEW_PORT']));

      // The check must not outlive itself. Astro 7 daemonizes `astro preview`
      // under an agentic environment, so a harness that does not stop the
      // daemon leaves a listener behind; the next run adopts it and scans the
      // PREVIOUS build. Exit 0 says nothing about this either way.
      expect(
        leaked,
        `a11y left a preview server running for ${feDir(scaffold)} ` +
          `(pids ${leaked.join(', ')}) — the next run would scan it instead of ` +
          `its own build`,
      ).toEqual([]);
    }, 14 * 60_000);

    rows('a11y:negative').skipIf(gate.skip)(
      'a11y — fails on an <img> without alt [negative]',
      async () => {
        const scaffold = getScaffold();
        await stopPreviews(feDir(scaffold));
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateWebsiteA11y(copy, name);
            const built = await runCommand('pnpm', ['run', 'build'], {
              cwd: path.join(copy, websiteDir(name)),
              timeout: 8 * 60_000,
            });
            if (built.exitCode !== 0) {
              throw new Error('a11y-neg build failed:\n' + built.output);
            }
            try {
              return await runCommand('pnpm', ['run', 'a11y'], {
                cwd: path.join(copy, websiteDir(name)),
                timeout: 10 * 60_000,
                env: await a11yEnv(),
              });
            } finally {
              await stopPreviews(path.join(copy, websiteDir(name)));
            }
          },
          { label: `fe-${name}-a11y-neg` },
        );
        expect(
          result.exitCode,
          `website ${name} a11y must FAIL on a missing-alt <img>:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);
        expect(
          /image-alt|alternative text|alt/i.test(result.output),
          `the failure must name the missing-alt violation:\n` +
            result.output.slice(-2500),
        ).toBe(true);
      },
      18 * 60_000,
    );

    rows('a11y:target-size:negative').skipIf(gate.skip)(
      'a11y — fails on stacked 40px buttons at the 44px floor [negative]',
      async () => {
        const scaffold = getScaffold();
        await stopPreviews(feDir(scaffold));
        const { result, violationIds } = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            const fe = path.join(copy, websiteDir(name));
            await mutations.mutateWebsiteA11yTargetSize(copy, name);
            // The copy carries the shared scaffold's reports; only a report
            // this run writes may answer the question below.
            await rm(path.join(fe, '.a11y'), { recursive: true, force: true });
            const built = await runCommand('pnpm', ['run', 'build'], {
              cwd: fe,
              timeout: 8 * 60_000,
            });
            if (built.exitCode !== 0) {
              throw new Error('a11y-target-size-neg build failed:\n' + built.output);
            }
            const run = await runCommand('pnpm', ['run', 'a11y'], {
              cwd: fe,
              timeout: 10 * 60_000,
              env: await a11yEnv(),
            }).finally(() => stopPreviews(fe));
            const report = await readNewestA11yReport(fe);
            return { result: run, violationIds: report.violations.map((v) => v.id) };
          },
          { label: `fe-${name}-a11y-target-size-neg` },
        );
        expect(
          result.exitCode,
          `website ${name} a11y must FAIL on stacked 40px buttons:\n` +
            result.output.slice(-2500),
        ).toBe(1);
        // Attributed from the REPORT, as the whole rule set: the unmutated page
        // has no violations, so `target-size` must be the only one. 40px clears
        // axe's own 24px minimum, so `target-size` here proves the `.axe.json`
        // `checks` block reached axe — and reached it BEFORE `withTags`: passed
        // after, `options` discards the tag set and `target-size` never runs.
        expect(
          violationIds,
          `the failure must be target-size at the 44px floor`,
        ).toEqual(['target-size']);
      },
      18 * 60_000,
    );

    // ── seo:check ────────────────────────────────────────────────────────
    rows('seo:check:positive').skipIf(gate.skip)('seo:check — passes against the built dist/ [positive]', async () => {
      const scaffold = getScaffold();
      await ensureBuilt();
      const fe = feDir(scaffold);
      const startedAt = new Date();
      const result = await feScript(scaffold, name, { script: 'seo:check' });
      expect(
        result.exitCode,
        `website ${name} seo:check failed:\n` + result.output.slice(-2500),
      ).toBe(0);
      // Proof of work: the report it saves only after validating pages, from
      // this run, counting every built page plus the sitemap result. With no
      // page to read the check warns and exits 0 without writing it.
      const pages = await builtHtmlPages(path.join(fe, 'dist'));
      expect(pages.length, `website ${name} dist/ holds no HTML page`).toBeGreaterThan(0);
      const report = await readSeoReport(fe);
      expect(
        report,
        `website ${name} seo:check wrote no .seo/seo-validation-latest.json — ` +
          `it validated nothing:\n` + result.output.slice(-2500),
      ).toBeDefined();
      expect(Date.parse(report!.timestamp)).toBeGreaterThanOrEqual(startedAt.getTime());
      expect(
        report!.totalFiles,
        `seo:check validated ${report!.totalFiles} results; dist/ holds ${pages.length} ` +
          `pages, and the sitemap is one more`,
      ).toBe(pages.length + 1);
    }, 10 * 60_000);

    rows('seo:check:negative').skipIf(gate.skip)('seo:check — fails on a broken <title> [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateWebsiteSeo(copy, name);
          const built = await runCommand('pnpm', ['run', 'build'], {
            cwd: path.join(copy, websiteDir(name)),
            timeout: 8 * 60_000,
          });
          if (built.exitCode !== 0) {
            throw new Error('seo-neg build failed:\n' + built.output);
          }
          return runCommand('pnpm', ['run', 'seo:check'], {
            cwd: path.join(copy, websiteDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label: `fe-${name}-seo-neg` },
      );
      expect(
        result.exitCode,
        `website ${name} seo:check must FAIL on a placeholder/broken title:\n` +
          result.output.slice(-2500),
      ).not.toBe(0);
    }, 16 * 60_000);

    // ── test:build (the built pages' own tests) ─────────────────────────
    // `tests/build/*.build.test.ts` read `dist/` and gate what only the output
    // shows: every head tag free of isolation marks (`head.build.test.ts`) and
    // the header's language picker markup (`language-picker.build.test.ts`).
    // The positive attributes tests to both files; each negative breaks the
    // source one of them guards, rebuilds a copy and runs the template's
    // `test:build`.
    const HEAD_TEST_SUFFIX = 'tests/build/head.build.test.ts';
    const PICKER_TEST_SUFFIX = 'tests/build/language-picker.build.test.ts';

    rows('test:build:positive').skipIf(gate.skip)(
      'test:build — passes against the built dist/; both build test files collected [positive]',
      async () => {
        const scaffold = getScaffold();
        await ensureBuilt();
        const result = await runVitestJson(
          ['run', '--config', 'vitest.build.config.ts'],
          { cwd: feDir(scaffold), timeout: 6 * 60_000 },
        );
        expect(
          result.exitCode,
          `website ${name} test:build failed:\n` + result.output.slice(-2500),
        ).toBe(0);
        for (const suffix of [HEAD_TEST_SUFFIX, PICKER_TEST_SUFFIX]) {
          expect(
            countTestsForFile(result, suffix),
            `website ${name} test:build did not collect ${suffix} — no-op`,
          ).toBeGreaterThan(0);
        }
      },
      12 * 60_000,
    );

    rows('test:build:head:negative').skipIf(gate.skip)(
      'test:build — fails when a head tag is written without stripIsolates [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            const fe = path.join(copy, websiteDir(name));
            await mutations.mutateWebsiteHeadIsolates(copy, name);
            await buildCopy(fe, 'head-isolates-neg');
            return runCommand('pnpm', ['run', 'test:build'], { cwd: fe, timeout: 6 * 60_000 });
          },
          { label: `fe-${name}-head-isolates-neg` },
        );
        expect(
          result.exitCode,
          `website ${name} test:build must FAIL on a head tag kept with its isolation marks:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);
        expect(
          withoutCommandEcho(result.output),
          'the failure must be the isolation-mark test of head.build.test.ts',
        ).toMatch(/carries no isolation mark/);
      },
      16 * 60_000,
    );

    rows('test:build:picker:negative').skipIf(gate.skip)(
      "test:build — fails when a picker row's own name has no lang [negative]",
      async () => {
        const scaffold = getScaffold();
        const tag = await mutations.projectDefaultLocale(scaffold.projectDir);
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            const fe = path.join(copy, websiteDir(name));
            await mutations.mutateWebsitePickerRowLang(copy, name, tag);
            await buildCopy(fe, 'picker-lang-neg');
            return runCommand('pnpm', ['run', 'test:build'], { cwd: fe, timeout: 6 * 60_000 });
          },
          { label: `fe-${name}-picker-lang-neg` },
        );
        expect(
          result.exitCode,
          `website ${name} test:build must FAIL when the ${tag} row's own name has no lang:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);
        // The markup check names the one row: its own-name element is gone.
        const output = withoutCommandEcho(result.output);
        expect(output).toMatch(/renders the complete picker markup/);
        expect(output).toContain(`row ${tag}'s link has no own-name element`);
      },
      16 * 60_000,
    );

    // ── performance:page-weight ────────────────────────────────────────
    // On a copy carrying the probe island: the template's own pages hydrate
    // nothing, so on the shared scaffold there is no island JS to measure.
    rows('performance:page-weight:positive').skipIf(gate.skip)(
      'performance:page-weight — passes and MEASURED island JS on the probe island page [positive]',
      async () => {
        const scaffold = getScaffold();
        const { result, report } = await withIslandCopy(
          `fe-${name}-page-weight-pos`,
          async (_copy, fe) => {
            await buildCopy(fe, 'page-weight-pos');
            const run = await runCommand('pnpm', ['run', 'performance:page-weight'], {
              cwd: fe,
              timeout: 6 * 60_000,
            });
            // Read the report HERE: `withMutatedCopy` deletes the copy.
            return { result: run, report: await readNewestPageWeightReport(fe) };
          },
        );
        expect(
          result.exitCode,
          `website ${name} performance:page-weight failed:\n` +
            result.output.slice(-2500),
        ).toBe(0);

        // No-op proof, from the JSON report rather than the printed table.
        // Exit 0 alone is what this check looked like for its whole life while
        // reporting `javascript: 0 B` on every hydrated page — the blind spot
        // the plan exists to close. So assert what it MEASURED.
        expect(
          report.units.budgets,
          'the report must state that budgets gate on transferSize',
        ).toBe('transferSize');

        const pagePath = probeIslandPagePath(
          name,
          await mutations.projectDefaultLocale(scaffold.projectDir),
        );
        const page = pageWeightPage(report, pagePath);
        expect(
          page,
          `no ${pagePath} page in the report — pages: ` +
            report.pages.map((p) => p.pagePath).join(', '),
        ).toBeDefined();

        // (1) Island JS is MEASURED. It once read 0 B: island entries
        // load via a runtime import() off `<astro-island>` attributes, which the
        // markup-only discovery never parsed.
        const javascript = page!.assets.external['javascript'];
        expect(
          javascript?.transferSize ?? 0,
          `javascript transferSize is 0 on a page carrying a hydrated island — ` +
            `island discovery has regressed: it no longer follows the island's runtime import`,
        ).toBeGreaterThan(0);

        // (2) …and ATTRIBUTED to the island that pulls it in. Chunk FILENAMES
        // are deliberately not asserted: the island's entry chunk is emitted as
        // `index.<hash>.js` (the island is re-exported through the module
        // barrel), so a `Counter.*.js` filename match would never hold. The
        // island's identity in the report is its `component-export`.
        const counter = page!.hydration.islands.find(
          (island) => island.componentExport === 'Counter',
        );
        expect(
          counter,
          `no island attributed to the Counter export — islands: ` +
            JSON.stringify(page!.hydration.islands.map((i) => i.componentExport)),
        ).toBeDefined();
        expect(
          counter!.entries.length,
          'the Counter island resolved no entry chunk',
        ).toBeGreaterThan(0);
        expect(
          counter!.transferSize,
          'the Counter island was found but sized at 0 B',
        ).toBeGreaterThan(0);

        // (3) Every `.js` file charged to the island is charged to `javascript`
        // too — the link between "island payload was found" and "island payload
        // is GATED". Without it the breakdown could be reported beside a budget
        // it never enters.
        //
        // Scoped to `.js` deliberately. An island chunk may pull in a non-JS
        // target — a stylesheet, say — which the checker correctly charges to
        // `css`; demanding EVERY island file be `javascript` would fail on a
        // correct build the day that happens, and the pressure would then be to
        // relax the assertion rather than fix anything. The count guard below
        // keeps the narrowing from making it vacuous.
        const islandJs = counter!.files.filter((f) => f.file.endsWith('.js'));
        expect(
          islandJs.length,
          `the Counter island charges no .js file at all — the budget-category ` +
            `check below would be vacuous`,
        ).toBeGreaterThan(0);
        const jsFiles = new Set(javascript!.files.map((f) => f.file));
        const unbudgeted = islandJs
          .map((f) => f.file)
          .filter((file) => !jsFiles.has(file));
        expect(
          unbudgeted,
          `island .js files absent from the javascript budget category: ` +
            unbudgeted.join(', '),
        ).toEqual([]);

        // (4) The static import walk contributed. The island's entry attributes
        // name two chunks; the shared framework runtime is reached only by
        // lexing one of them, so a walk that silently stopped working would
        // leave every file above marked `island` and this empty.
        const walked = javascript!.files.filter((f) =>
          f.discoveredVia.startsWith('import-'),
        );
        expect(
          walked.length,
          `no javascript file was reached through the import graph ` +
            `(discoveredVia: ${javascript!.files.map((f) => f.discoveredVia).join(', ')}) — ` +
            `the island entries resolved but their transitive imports did not`,
        ).toBeGreaterThan(0);
      },
      10 * 60_000,
    );

    rows('performance:page-weight:document:negative').skipIf(gate.skip)(
      'performance:page-weight — fails on a bloated document [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateWebsitePerfBudget(copy, name);
            const built = await runCommand('pnpm', ['run', 'build'], {
              cwd: path.join(copy, websiteDir(name)),
              timeout: 8 * 60_000,
            });
            if (built.exitCode !== 0) {
              throw new Error('perf-neg build failed:\n' + built.output);
            }
            return runCommand('pnpm', ['run', 'performance:page-weight'], {
              cwd: path.join(copy, websiteDir(name)),
              timeout: 6 * 60_000,
            });
          },
          { label: `fe-${name}-perf-neg` },
        );
        expect(
          result.exitCode,
          `website ${name} performance:page-weight must FAIL on a bundle ` +
            `bloated past budget:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);
      },
      16 * 60_000,
    );

    // The document negative above breaches through markup the checker has
    // measured since long before it walked any graph. This one breaches through
    // payload reachable ONLY via `<astro-island component-url>` → emitted chunk
    // → that chunk's imports: nothing in the HTML references it and the document
    // does not grow. It is the only negative that fails if island discovery or
    // the import walk regresses — i.e. the one that proves island payload is
    // GATED rather than merely reported.
    rows('performance:page-weight:island-graph:negative').skipIf(gate.skip)(
      'performance:page-weight — fails on a bloated island import graph [negative]',
      async () => {
        const scaffold = getScaffold();
        const { result, report } = await withIslandCopy(
          `fe-${name}-island-neg`,
          async (copy, copyFe) => {
            await mutations.mutateWebsiteIslandPayload(copy, name);
            await buildCopy(copyFe, 'island-neg');
            const run = await runCommand(
              'pnpm',
              ['run', 'performance:page-weight'],
              { cwd: copyFe, timeout: 6 * 60_000 },
            );
            // Read the report HERE: `withMutatedCopy` deletes the copy in its
            // `finally`, so nothing outside this callback can reach it.
            return { result: run, report: await readNewestPageWeightReport(copyFe) };
          },
        );
        expect(
          result.exitCode,
          `website ${name} performance:page-weight must FAIL when the ` +
            `Counter island's import graph is bloated past the script budget:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);

        const pagePath = probeIslandPagePath(
          name,
          await mutations.projectDefaultLocale(scaffold.projectDir),
        );
        const page = pageWeightPage(report, pagePath);
        expect(
          page,
          `no ${pagePath} page in the report — pages: ` +
            report.pages.map((p) => p.pagePath).join(', '),
        ).toBeDefined();

        // FAILS FOR THE STATED REASON. A bare non-zero exit also covers a build
        // error, a missing script, or a document breach — none of which would
        // prove island JS is gated. Read from THIS page's `violations`, not from
        // whole-process stdout: stdout carries every page's table, so a
        // multi-page website could satisfy a stdout match on a different page.
        const violations = page!.violations.join('\n');
        expect(
          violations,
          `the failure must be a \`javascript\` budget violation on ${pagePath} — ` +
            `island payload gated as JS — not some other category or page:\n` +
            result.output.slice(-2500),
        ).toMatch(/javascript transfer size:/);
        // …and the document did NOT grow. The fixture adds a TS module and one
        // dynamic import; if it ever starts inflating markup instead, the breach
        // would survive while the property this test exists for would not.
        expect(
          violations,
          `the island fixture must not breach the document budget — it is ` +
            `supposed to add JS payload, not markup`,
        ).not.toMatch(/html transfer size:/);

        // PIN THE ROUTE, not just the breach. The property under test is that
        // the payload is reachable ONLY by following `<astro-island
        // component-url>` into a chunk and lexing that chunk's imports. Without
        // this, a future Astro/Vite that emits a `modulepreload` hint or a
        // `<script src>` for the chunk — or a Rollup that inlines it, which is
        // exactly what a STATIC import already does — would leave this negative
        // exiting non-zero and naming `javascript` while exercising no walk at
        // all. This is the only proof in the suite covering the walk.
        const jsFiles = page!.assets.external['javascript']?.files ?? [];
        const largest = [...jsFiles].sort(
          (a, b) => b.transferSize - a.transferSize,
        )[0];
        expect(
          largest?.discoveredVia,
          `the bloat must reach the page through the import graph. Largest ` +
            `javascript file is ${largest?.file} discovered via ` +
            `${largest?.discoveredVia} — if that is \`island\` or \`html\` the ` +
            `payload was inlined into an entry chunk or referenced from markup, ` +
            `and the walk is no longer under test`,
        ).toBe('import-dynamic');
        const counter = page!.hydration.islands.find(
          (island) => island.componentExport === 'Counter',
        );
        expect(
          counter?.dynamicTransferSize ?? 0,
          `the bloat must be ATTRIBUTED to the Counter island's deferred ` +
            `payload — otherwise it reached the budget by some route other ` +
            `than this island's graph`,
        ).toBeGreaterThan(0);
      },
      16 * 60_000,
    );

    // ── the sanctioned React fallback island ───────────────────────────────
    // Island JS lands in `javascript` against a SVELTE-sized `script` budget, so
    // a React island page fails until someone adds an explicit per-page entry.
    // That is the entire policy: the exception stays legitimate but becomes
    // visible in a diff. This is its only automated evidence.
    //
    // Three legs on ONE build, so every leg sees byte-identical output and the
    // only variable is the budget entry:
    //   (a) no entry            → FAILS
    //   (b) entry `/react-probe`→ FAILS — that key matches nothing and falls
    //                              through to `/*`; the page path is
    //                              `/<componentName>/<defaultLocale>/react-probe`
    //                              because Astro is configured with `base` and
    //                              locale-prefixed pages. An
    //                              override that "worked" here would be passing
    //                              for the wrong reason.
    //   (c) an entry on the real path of EVERY built probe page → PASSES.
    //       The probe sits in the static `src/pages/<defaultLocale>/`
    //       directory, so the build emits it once; the pages are still
    //       enumerated from `dist/`, not assumed, so a probe that came to build
    //       per language would have every copy keyed (gco-devkit#529).
    // Each (c) budget is derived from what that page MEASURED in (a), so it
    // never hard-codes a compressed byte count and survives a React-runtime
    // version bump.
    rows('performance:page-weight:react-island').skipIf(gate.skip)(
      'performance:page-weight — a React island page fails, and passes only ' +
        'with a correctly-keyed per-page budget',
      async () => {
        const scaffold = getScaffold();
        await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            const copyFe = path.join(copy, websiteDir(name));
            const runCheck = () =>
              runCommand('pnpm', ['run', 'performance:page-weight'], {
                cwd: copyFe,
                timeout: 6 * 60_000,
              });

            await mutations.mutateWebsiteReactIsland(copy, name);
            const built = await runCommand('pnpm', ['run', 'build'], {
              cwd: copyFe,
              timeout: 8 * 60_000,
            });
            if (built.exitCode !== 0) {
              throw new Error('react-island build failed:\n' + built.output);
            }

            const locale = await mutations.projectDefaultLocale(copy);
            const pagePath = mutations.reactProbePagePath(name, locale);
            // Every locale variant the build emitted, the default one among
            // them. Pinning `pagePath` keeps the list from passing empty.
            const probePagePaths = await builtPagePaths(
              copyFe,
              mutations.REACT_PROBE_ROUTE,
            );
            expect(
              probePagePaths,
              `the build emitted no ${pagePath} — built probe pages: ` +
                probePagePaths.join(', '),
            ).toContain(pagePath);

            // (a) No per-page entry — the Svelte-sized budget must reject it.
            const noEntry = await runCheck();
            expect(
              noEntry.exitCode,
              `a React island page must FAIL the Svelte-sized script budget ` +
                `(the per-page entry is the sanctioned fallback):\n` + noEntry.output.slice(-2500),
            ).not.toBe(0);

            const report = await readNewestPageWeightReport(copyFe);
            const probe = pageWeightPage(report, pagePath);
            expect(
              probe,
              `no ${pagePath} page in the report — pages: ` +
                report.pages.map((p) => p.pagePath).join(', '),
            ).toBeDefined();
            expect(
              probe!.violations.join('\n'),
              `the React page must fail on \`javascript\`, not on some other ` +
                `category — otherwise the policy is unproven`,
            ).toMatch(/javascript transfer size:/);
            // Kept for leg (b): the violation carries BOTH the measured size
            // and the budget it was measured against ("javascript transfer
            // size: X > Y"), so re-reading it after the wrongly-keyed override
            // shows whether that override changed the effective budget. It is a
            // string produced by this run, never a constant this file knows.
            const defaultJsViolation = probe!.violations.find((v) =>
              v.startsWith('javascript transfer size:'),
            );
            // The React island must be the thing carrying the payload.
            expect(
              probe!.hydration.islands.some(
                (island) => island.componentExport === 'ReactProbe',
              ),
              'the probe page reported no ReactProbe island',
            ).toBe(true);

            const measuredJs =
              probe!.assets.external['javascript']?.transferSize ?? 0;
            expect(measuredJs, 'React page measured 0 B of JS').toBeGreaterThan(
              0,
            );
            // Both budgets the page genuinely exceeds, each rounded UP to whole
            // KB with 50% headroom and DERIVED from this run's measurement — not
            // a hard-coded compressed byte count. `total` is not optional: React
            // measures ~59 KB of JS on a website-only scaffold but ~115 KB on
            // full-multi-stack, where a script-only entry still leaves `total`
            // breached. A real project sanctioning the page has to lift both.
            const budgetsFor = (page: NonNullable<typeof probe>) => ({
              script: Math.ceil(
                ((page.assets.external['javascript']?.transferSize ?? 0) * 1.5) /
                  1024,
              ),
              total: Math.ceil((page.totals.transferSize * 1.5) / 1024),
            });
            const budgetsKb = budgetsFor(probe!);
            // One budget per built locale page, each from that page's own
            // measurement in (a). A page the checker did not analyze would
            // leave (c) passing without having measured it.
            const budgetsByPage = probePagePaths.map((builtPath) => {
              const page = pageWeightPage(report, builtPath);
              expect(
                page,
                `built page ${builtPath} is missing from the report — pages: ` +
                  report.pages.map((p) => p.pagePath).join(', '),
              ).toBeDefined();
              return { pagePath: builtPath, budgetsKb: budgetsFor(page!) };
            });

            // (b) The plausible-looking WRONG key. It falls through to `/*`.
            await mutations.setPageWeightBudgetOverride(copy, name, {
              pagePath: '/react-probe',
              budgetsKb,
            });
            const wrongKey = await runCheck();
            expect(
              wrongKey.exitCode,
              `a per-page budget keyed \`/react-probe\` must NOT rescue the ` +
                `page — the real path is \`${pagePath}\`, so this entry matches ` +
                `nothing and the page falls through to \`/*\`:\n` +
                wrongKey.output.slice(-2500),
            ).not.toBe(0);
            // Leg (b) stands on its own rather than on the reader tracing the
            // (a)→(c) chain: a non-zero exit alone would also be produced by
            // the entry APPLYING and the page breaching some other category.
            // The page must still be measured against the SAME `javascript`
            // budget as in (a) — same build, same bytes, so an identical
            // violation string is exactly "the override matched nothing".
            // Reads the report `wrongKey` just wrote: the helper picks newest
            // by mtime, and this run is the most recent to have written one.
            const wrongKeyReport = await readNewestPageWeightReport(copyFe);
            const wrongKeyProbe = pageWeightPage(wrongKeyReport, pagePath);
            expect(
              wrongKeyProbe,
              `no ${pagePath} page in the report after the wrongly-keyed ` +
                `override — pages: ` +
                wrongKeyReport.pages.map((p) => p.pagePath).join(', '),
            ).toBeDefined();
            expect(
              wrongKeyProbe!.violations.find((v) =>
                v.startsWith('javascript transfer size:'),
              ),
              `the wrongly-keyed entry must leave the page on the DEFAULT ` +
                `\`javascript\` budget — a different violation here means ` +
                `\`/react-probe\` matched something and the page failed for ` +
                `another reason`,
            ).toBe(defaultJsViolation);

            // (c) The real path of every built locale page — the sanctioned,
            // reviewable exception. (b)'s wrongly-keyed entry is deliberately
            // left in the file: the correctly-keyed ones have to win with it
            // still present, which is the state a real project would be in
            // after fixing a bad key.
            for (const entry of budgetsByPage) {
              await mutations.setPageWeightBudgetOverride(copy, name, entry);
            }
            // Delete the earlier legs' reports first, so any report read below
            // was written by this run. A checker that throws before saving
            // (a refused budget entry) must not be diagnosed from (b)'s report.
            const reportDir = path.join(copyFe, '.performance');
            for (const file of await readdir(reportDir)) {
              if (file.startsWith('page-weight-') && file.endsWith('.json')) {
                await rm(path.join(reportDir, file));
              }
            }
            const rightKey = await runCheck();
            // Name the failing pages from the report: the output's tail can
            // end on a page that passed.
            let rightKeyFailures: string;
            try {
              rightKeyFailures = (await readNewestPageWeightReport(copyFe))
                .pages.filter((p) => p.violations.length > 0)
                .map((p) => `${p.pagePath}: ${p.violations.join('; ')}`)
                .join('\n');
            } catch {
              rightKeyFailures = '(no report written by this run)';
            }
            expect(
              rightKey.exitCode,
              `per-page budgets keyed on every built probe page ` +
                `(${JSON.stringify(budgetsByPage)} KB) must let the React ` +
                `island pages pass. Pages over budget:\n` +
                rightKeyFailures +
                '\n' +
                rightKey.output.slice(-2500),
            ).toBe(0);
          },
          { label: `fe-${name}-react-island` },
        );
      },
      20 * 60_000,
    );

    // ── performance:lighthouse — POSITIVE + NO-OP ONLY ────────────────────
    rows('performance:lighthouse:positive').skipIf(gate.skip)(
      'performance:lighthouse — runs [positive, no-op only — no clean negative]',
      async () => {
        const scaffold = getScaffold();
        await ensureBuilt();
        const startedAt = Date.now();
        const result = await feScript(scaffold, name, {
          script: 'performance:lighthouse',
          args: lighthouseArgs,
          timeout: 12 * 60_000,
          env: lighthouseEnv,
        });
        // performance:lighthouse is threshold/environment sensitive
        // with NO clean deterministic negative; the positive still asserts the
        // exit code and that Lighthouse did the work. Never a word in the
        // output: pnpm echoes the script name and `lhci` with it, so a deleted
        // script or a failed healthcheck matched `/lighthouse|lhci/`.
        expect(
          result.exitCode,
          `website ${name} performance:lighthouse failed:\n` + result.output.slice(-3000),
        ).toBe(0);
        // The results `lhci collect` saved in THIS run: `ci.collect.numberOfRuns`
        // per URL in `ci.collect.url` (the website's `.lighthouserc.cjs`), the
        // website's own page — its base plus its default locale — among them,
        // and each result with every category scored.
        const lhrc = createRequire(import.meta.url)(
          path.join(feDir(scaffold), '.lighthouserc.cjs'),
        ) as { ci?: { collect?: { numberOfRuns?: unknown; url?: unknown } } };
        const numberOfRuns = lhrc.ci?.collect?.numberOfRuns;
        expect(numberOfRuns, `.lighthouserc.cjs sets no ci.collect.numberOfRuns`).toEqual(
          expect.any(Number),
        );
        expect(numberOfRuns as number).toBeGreaterThan(0);
        const urls = lhrc.ci?.collect?.url;
        expect(urls, `.lighthouserc.cjs sets no ci.collect.url list`).toEqual(
          expect.arrayContaining([expect.any(String)]),
        );
        const pages = (urls as string[]).map((u) => new URL(u).pathname);
        // `.lighthouserc.cjs.eta`: a sole website serves at `/`, one of several at `/<name>/`.
        const websites = scaffold.scenario.components.filter((c) => c.type === 'website');
        expect(pages).toContain(websites.length === 1 ? '/en/' : `/${name}/en/`);
        const runs = await readLighthouseRuns(feDir(scaffold), startedAt);
        const expected = (numberOfRuns as number) * pages.length;
        expect(
          runs.length,
          `website ${name} performance:lighthouse saved ${runs.length} Lighthouse ` +
            `results this run; expected ${numberOfRuns as number} runs × ${pages.length} ` +
            `configured URLs = ${expected} (${pages.join(', ')}):\n` + result.output.slice(-3000),
        ).toBe(expected);
        // The total alone passes when one page took another's share.
        for (const page of new Set(pages)) {
          const listed = pages.filter((p) => p === page).length;
          const measured = runs.filter((r) => new URL(r.requestedUrl).pathname === page).length;
          expect(
            measured,
            `website ${name} performance:lighthouse saved ${measured} results of ${page}; ` +
              `expected ${numberOfRuns as number} runs × ${listed} = ${(numberOfRuns as number) * listed}`,
          ).toBe((numberOfRuns as number) * listed);
        }
        // TBT: lhci does not assert it here (see the header). Each URL's best
        // run must stay within the fleet ceiling; every run's value is printed.
        const tbt = fleetTbtVerdict(runs);
        console.log(`website ${name} ${tbt.report}`);
        expect(tbt.ok, `website ${name} ${tbt.report}`).toBe(true);
        for (const run of runs) {
          expect(pages, run.file).toContain(new URL(run.requestedUrl).pathname);
          expect(Object.keys(run.scores), run.file).toEqual(
            expect.arrayContaining(['performance', 'accessibility', 'best-practices', 'seo']),
          );
          for (const [id, score] of Object.entries(run.scores)) {
            expect(score, `${run.file}: ${id} was not scored`).toEqual(expect.any(Number));
          }
        }
      },
      16 * 60_000,
    );

    // Every row `RUN_ROWS.website` declares outside `VISUAL_ROW_KEYS` has now
    // been registered or gated by key. Throws here — at collection — if the table names a row this file
    // does not, because the scenario→check matrix derives website's checks
    // from that table and a stale entry would declare coverage nothing runs.
    rows.assertComplete();
  });
}

describe('run — website checks per-instance (full-multi-stack) [run]', () => {
  let scaffold: GeneratedScaffold;
  beforeAll(async () => {
    if (gate.skip) return;
    const shared = await loadSharedScaffolds();
    scaffold = shared.fullMultiStack;
    // Playwright browsers land in a HOST-WIDE cache
    // (`~/Library/Caches/ms-playwright`, or `PLAYWRIGHT_BROWSERS_PATH`), NOT in
    // the scaffold's pnpm store — see `installBrowsers` above. So one install
    // covers both `main` and `admin`, and — the part that matters for the
    // negative copies — no browser binary is ever inside the tree
    // `copyScaffold` duplicates.
    await installBrowsers(scaffold, 'main');
    if (!process.env['CHROME_PATH']) {
      lighthouseEnv = { CHROME_PATH: await playwrightChromium(scaffold, 'main') };
    }
  }, 15 * 60_000);
  // Both websites in full-multi-stack are asserted, the second through
  // the reduced per-instance battery (see the header).
  websiteChecks(() => scaffold, 'main', 'full');
  websiteChecks(() => scaffold, 'admin', 'per-instance');
});
