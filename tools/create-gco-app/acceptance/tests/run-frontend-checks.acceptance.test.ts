/**
 * run — frontend checks (execution plan §6.2, §6.3 frontend rows, §6.4).
 *
 * Covers every §6.3 frontend row, three-phase, against an installed scaffold:
 *
 *  | check                     | positive + no-op proof       | negative          |
 *  |---------------------------|------------------------------|-------------------|
 *  | build (astro)             | `dist/` non-empty;           | breaking import;  |
 *  |                           | assert-build's summary:      | an emptied        |
 *  |                           | catalogs > 0, messages > 0   | `public/_i18n/`   |
 *  |                           |                              | catalog, named    |
 *  | format:check              | runs                         | mis-indented file |
 *  | lint:css                  | runs; files-linted > 0       | stylelint rule    |
 *  | lint:code                 | runs; files-linted > 0       | no-debugger rule; |
 *  |                           |                              | deep `.svelte`    |
 *  |                           |                              | boundary import;  |
 *  |                           |                              | `.svelte` a11y    |
 *  | lint:astro                | astro check's summary: root  | astro type error  |
 *  |                           | is this frontend, files >=   |                   |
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
 *  | test:build                | both build test FILES        | head title kept   |
 *  |                           | collected (file-attributed)  | with its isolation|
 *  |                           |                              | marks; a          |
 *  |                           |                              | /languages/ entry |
 *  |                           |                              | with another lang |
 *  | performance:page-weight   | REPORT: island JS measured,  | bloat the HTML    |
 *  |                           | attributed, and walked       | document;         |
 *  |                           | (not a table parse)          | bloat the island  |
 *  |                           |                              | import graph;     |
 *  |                           |                              | a React island    |
 *  |                           |                              | page (decisions   |
 *  |                           |                              | §4)               |
 *  | performance:lighthouse    | exit 0; this run saved one   | (no clean neg)    |
 *  |                           | scored lhr per configured    |                   |
 *  |                           | run × configured URL, each   |                   |
 *  |                           | of a configured page, the    |                   |
 *  |                           | frontend's own among them    |                   |
 *
 * PAGE WEIGHT (island hydration JS). `performance:page-weight` reported
 * `javascript: 0 B` on every hydrated page for its whole life before this plan:
 * island entries load through a runtime `import()` off `<astro-island>`
 * attributes, which markup-only discovery never parsed. Its positive therefore
 * parses the tool's own JSON report — never the printed table, whose columns are
 * presentation — and asserts island JS was measured, attributed to the island
 * that pulls it in, charged to the `javascript` budget, and reached through the
 * import graph. Two negatives split the mechanism: one breaches through the HTML
 * document (measurable long before any graph walk), one breaches through the
 * island's own import graph and grows the document by nothing. A third asserts
 * decisions §4 end to end — a React fallback island page fails the Svelte-sized
 * `script` budget and passes ONLY with a per-page entry keyed on the real page
 * path (`/<componentName>/…`).
 *
 * THE PROBE ISLAND. The frontend template ships no island, so every row whose
 * subject is one (`lint:svelte`, the island unit test, the two `.svelte`
 * `lint:code` negatives, the fitness negative and the island page-weight rows)
 * installs `acceptance/fixtures/probe-island/` (a `counter` module and an
 * `island-probe` page under `src/pages/<defaultLocale>/`) into its
 * `withMutatedCopy` copy and runs its positive there as well as its negative.
 *
 * SVELTE ISLANDS (Phase 4). The `lint:svelte` gate + the `.svelte` compile
 * path of the existing checks are proved non-vacuously here:
 *  - `lint:svelte` positive proves the frontend contains `.svelte` sources and
 *    svelte-check reports a completed diagnostics run; its negative injects a
 *    `.svelte` TS error → non-zero exit. Current svelte-check prints no checked-
 *    file count, so claiming one from stdout would be fabricated evidence.
 *  - the Svelte unit-test positive attributes the reporter count to the island
 *    test FILE (a suite-wide `numTotalTests > 0` is VACUOUS w.r.t. `.svelte`
 *    collection); its negative breaks the island assertion.
 *  - two `lint:code` negatives prove existing gates are NOT vacuous on
 *    `.svelte`: a deep cross-module import fires `local/module-boundary` (the
 *    mandatory silent-hole guard), and an `<img>` without `alt` fires
 *    `svelte/valid-compile` — the ENTIRE static a11y net for `.svelte` per
 *    decisions §2/§8, so its repeatable proof is MANDATORY (a11y keep-or-drop:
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
 * §6.3 flags `performance:lighthouse` as positive+no-op only (threshold /
 * environment sensitive) — no negative mutation. Its positive still gates on
 * exit 0, so lhci's `error`-level assertions (category scores >= 0.95 on
 * mobile, LCP, TBT, unused and unminified JS/CSS, font-display) fail the row.
 * That is safe on a fresh scaffold: its static `dist/` scored 1.0 in every
 * category on recorded run-tier runs, against 0.95 thresholds, and a template
 * change that breaches one is what the row should report. `vrt:check` runs in the pinned
 * Playwright Docker image and needs baseline snapshots a fresh scaffold lacks;
 * it is covered as a positive-only "the pinned container runs" probe.
 *
 * §6.4 NO-OP RULES:
 *  - lint:css / lint:code run with a JSON formatter → files-linted > 0.
 *  - test:unit / test:integration parse the vitest JSON reporter → tests > 0.
 *  - test:build attributes tests to each of its two files.
 *  - build asserts `dist/` is non-empty and parses assert-build's summary.
 *
 * §6.7 — `multi-frontend` asserts PER-INSTANCE: both `main` and `admin`
 * frontends are asserted. The FIRST (`main`) runs every row above; the SECOND
 * (`admin`) runs three, chosen by which property is per-instance:
 *
 *  | kept on a later frontend | why it is per-instance                         |
 *  |--------------------------|------------------------------------------------|
 *  | `build` [positive]             | `astro.config.ts` carries the per-instance      |
 *  |                          | `base: '/<name>'` + `outDir: 'dist/<name>/'`    |
 *  |                          | pair, and the no-op proof reads this instance's |
 *  |                          | own `dist/`. (It is not the only interpolated   |
 *  |                          | frontend config — `.axe.json`, `.lighthouserc`, |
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
 *  | [decisions §4]           | (`/<name>/<defaultLocale>/react-probe`), and    |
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
  frontendDir,
  loadSharedScaffolds,
  mutations,
  pageWeightPage,
  readLighthouseRuns,
  readNewestA11yReport,
  readNewestPageWeightReport,
  readSeoReport,
  readUnitCoverageFile,
  requireCapabilities,
  requireTier,
  rowGate,
  runCommand,
  Tier,
  vitestThresholdBreaches,
  withMutatedCopy,
  type CommandResult,
  type GeneratedScaffold,
  type InstanceBattery,
  withoutCommandEcho,
} from '../harness/index.js';
import {
  installProbeIsland,
  PROBE_ISLAND_TEST_SUFFIX,
  probeIslandPagePath,
} from '../harness/probe-island.js';
import { vrtDockerExtraArgs } from '../harness/vrt-mount.js';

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

/** Run a frontend `package.json` script; never throws. */
function feScript(
  scaffold: GeneratedScaffold,
  name: string,
  script: string,
  args: string[] = [],
  timeout = 8 * 60_000,
  env: Record<string, string> = {},
) {
  return runCommand(
    'pnpm',
    ['run', script, ...args],
    {
      cwd: path.join(scaffold.projectDir, frontendDir(name)),
      timeout,
      env,
    },
  );
}

/**
 * Install the Playwright Chromium browser for a frontend instance (§6.8
 * "browsers" capability). The frontend `a11y` check runs axe in a REAL host
 * Chromium via `@axe-core/playwright` — unlike `vrt:check`, which uses the
 * pinned Playwright Docker image.
 *
 * Run from the FRONTEND directory: the `playwright` bin is provided by the
 * frontend's `@playwright/test` devDependency (the scaffold ROOT only carries
 * `@playwright/cli`, a different bin). `playwright install` is idempotent (a
 * host-wide browser cache); a failure is surfaced so an a11y test failure is
 * never mistaken for a missing-browser gap.
 */
async function installBrowsers(
  scaffold: GeneratedScaffold,
  frontendName: string,
): Promise<void> {
  const result = await runCommand(
    'pnpm',
    ['exec', 'playwright', 'install', 'chromium'],
    {
      cwd: path.join(scaffold.projectDir, frontendDir(frontendName)),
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

/** `s` as a literal inside a regular expression. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The pids of the `astro preview` servers the a11y check left for ONE frontend
 * directory, found by process, never by port.
 *
 * The port says nothing about whose server it is: Astro moves past a taken
 * port, so two checkouts or lanes running at once each get their own, and a
 * port-based sweep would kill the other run's server. A server belongs to this
 * directory when its command line carries `--root <dir>` (the scaffolded
 * script starts Astro that way) or when this directory's `.astro/preview.json`
 * names it (the daemon Astro forks under an agent records itself there).
 * `ps` rather than a `pkill -f "astro preview"` pattern: the daemon's command
 * line is `node …/astro.mjs preview`, which that pattern never matched.
 */
async function previewPids(frontendDir: string): Promise<string[]> {
  const roots = [...new Set([frontendDir, await realpath(frontendDir).catch(() => frontendDir)])];
  const listing = await runCommand('ps', ['-axww', '-o', 'pid=,command='], { cwd: '/tmp', timeout: 10_000 });
  const previews = new Map<string, string>();
  for (const line of listing.stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (match && /\bastro\b/.test(match[2]!) && /\spreview(\s|$)/.test(match[2]!)) {
      previews.set(match[1]!, match[2]!);
    }
  }
  const owned = new Set<string>();
  for (const [pid, command] of previews) {
    if (roots.some((root) => new RegExp(`--root[ =]${escapeRegExp(root)}/?(\\s|$)`).test(command))) owned.add(pid);
  }
  for (const root of roots) {
    try {
      const lock = JSON.parse(await readFile(path.join(root, '.astro', 'preview.json'), 'utf-8')) as { pid?: unknown };
      // Only while that pid is still an astro preview: a stale lock can name a reused pid.
      if (typeof lock.pid === 'number' && previews.has(String(lock.pid))) owned.add(String(lock.pid));
    } catch {
      // No lock: this Astro wrote none, or no server ran here.
    }
  }
  return [...owned];
}

/**
 * Stop every preview server {@link previewPids} finds for `frontendDir` — a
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
 * surviving server still served the unmutated original (a §6.4 false-positive).
 * A copy carries its source's lock, so the shared directory's servers are
 * stopped before each copy is made.
 */
async function stopPreviews(frontendDir: string): Promise<void> {
  for (const pid of await previewPids(frontendDir)) {
    try {
      process.kill(Number(pid), 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
}

/**
 * Run the frontend check matrix against ONE frontend instance.
 * `full-multi-stack` registers this twice (§6.7 per-instance assertion).
 *
 * The FIRST frontend runs every row; every LATER one runs only the rows NOT
 * registered through `firstInstanceOnly` — see the header's per-instance table.
 */
function frontendChecks(
  getScaffold: () => GeneratedScaffold,
  name: string,
  battery: InstanceBattery,
): void {
  describe(`frontend "${name}"`, () => {
    /**
     * Registration gate for this instance's battery. Every row below names its
     * key; `rows(key)` yields `it` when this battery runs the row and a
     * registrar that registers NOTHING when it does not — never `it.skip`,
     * which would report a skip for a row that does not exist here.
     *
     * The rows a LATER frontend does not run all invoke the same tool over the
     * same rendered sources with the same non-interpolated config as the first
     * instance — `eslint.config.js`, `prettier.config.cjs`, the two vitest
     * configs and `tsconfig.json` ship verbatim — so a second execution repeats
     * work rather than covering a second thing.
     */
    const rows = rowGate('frontend', battery, it);

    const feDir = (scaffold: GeneratedScaffold) =>
      path.join(scaffold.projectDir, frontendDir(name));

    /** Memo for {@link ensureBuilt}. Per instance — this `describe` runs twice. */
    let buildOnce: Promise<void> | undefined;

    /**
     * Build the frontend once — many checks (a11y, seo, test:build) need dist/.
     *
     * **Six call sites** on the FULL battery, on a Docker-capable host: the
     * Tailwind positive, `a11y`, `seo:check`, `test:build` and
     * `performance:lighthouse` directly, plus `ensureVrtBaselines`. The
     * page-weight positive builds its own probe-island copy instead: the shared
     * scaffold has no island to measure. The Astro build is deterministic against an unmutated
     * shared scaffold, so every build after the first is duplicated work, not
     * coverage. The `build` positive above deliberately does NOT route
     * through here: it is an assertion about the build, not a prerequisite for
     * one.
     *
     * On the PER-INSTANCE battery all six call sites are unregistered, so this
     * memo has ZERO callers there. Being lazily initialised is what makes that
     * free: a later frontend never builds through it, and the retained `build`
     * row does its own. It stays defined rather than being conditionally
     * declared because the rows that use it are still in this file — for the
     * first instance.
     *
     * Not a `beforeAll`. A `beforeAll` runs even when every `it` in the
     * `describe` is skipped, so a gate-skipped host would pay a full Astro build
     * — measured at 13.7 s cold and 4.2 s warm — to produce nothing.
     *
     * The memo caches the REJECTION as well, deliberately diverging from the
     * house pattern at `harness/workspace.ts:229-237`, which clears its memo on
     * failure. That pattern guards a transient `$TMPDIR` operation, where a
     * retry can legitimately succeed. This is deterministic in-process work: a
     * broken build fails identically every time, so a cleared memo would buy
     * six identical failures instead of one. A build that HANGS rather than
     * failing fast pays the 8-minute timeout on each of them — that is the case
     * this guards, in the phase whose whole purpose is runtime.
     */
    const ensureBuilt = (): Promise<void> => {
      buildOnce ??= (async () => {
        const result = await feScript(
          getScaffold(),
          name,
          'build',
          [],
          8 * 60_000,
        );
        if (result.exitCode !== 0) {
          throw new Error(
            `frontend ${name} build (prerequisite) failed:\n` +
              result.output.slice(-2500),
          );
        }
      })();
      return buildOnce;
    };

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
          return body(copy, path.join(copy, frontendDir(name)));
        },
        { label, excludeNodeModules: false },
      );

    /** Build a copy's frontend; throws with the build's tail when it fails. */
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
        const result = await feScript(scaffold, name, 'build');
        expect(
          result.exitCode,
          `frontend ${name} build failed:\n` + result.output.slice(-2500),
        ).toBe(0);
        // §6.4 no-op proof — Astro must have emitted dist/.
        const distCount = await countFilesRecursive(
          path.join(feDir(scaffold), 'dist'),
        );
        expect(
          distCount,
          `frontend ${name} build emitted no dist/ output`,
        ).toBeGreaterThan(0);
        // The chain's last step, `scripts/i18n/assert-build.ts`, read real
        // catalogs: its own summary, parsed, not exit 0 alone.
        const asserted = /Build asserts passed: (\d+) catalogs of (\d+) messages/.exec(
          result.output,
        );
        expect(
          asserted,
          `frontend ${name} build printed no assert-build summary:\n` +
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
          await mutations.mutateFrontendBuild(copy, name);
          return runCommand('pnpm', ['run', 'build'], {
            cwd: path.join(copy, frontendDir(name)),
            timeout: 8 * 60_000,
          });
        },
        { label: `fe-${name}-build-neg`, excludeNodeModules: false },
      );
      expect(
        result.exitCode,
        `frontend ${name} build must FAIL on a build-breaking import`,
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
            const fe = path.join(copy, frontendDir(name));
            await buildCopy(fe, 'assert-build-neg');
            const emptied = await mutations.mutateFrontendEmptyCatalog(copy, name);
            const run = await runCommand('pnpm', ['exec', 'tsx', 'scripts/i18n/assert-build.ts'], {
              cwd: fe,
              timeout: 4 * 60_000,
            });
            return { tag: emptied, result: run };
          },
          { label: `fe-${name}-assert-build-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `frontend ${name} assert-build must FAIL on an emptied ${tag} catalog:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);
        expect(result.output).toContain(`public/_i18n/${tag}.json holds 0 of en.json's`);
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

        // §6.4 no-op proof: a stylesheet that emitted nothing would satisfy
        // every absence claim in the negative row below, so the positive row
        // is what establishes that this build emits utilities at all.
        expect(
          css.length,
          `frontend ${name} emitted no CSS at all under dist/`,
        ).toBeGreaterThan(0);
        // `max-w-4xl` is on the `<main>` of every page the template ships.
        expect(
          css.includes('.max-w-4xl'),
          `frontend ${name} stylesheet lost .max-w-4xl — the scan is bounded to nothing`,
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
            await mutations.mutateFrontendTailwindScanProbes(copy, name);
            const feRoot = path.join(copy, frontendDir(name));
            const result = await runCommand('pnpm', ['run', 'build'], {
              cwd: feRoot,
              timeout: 8 * 60_000,
            });
            expect(
              result.exitCode,
              `frontend ${name} build failed with the scan probes planted:\n` +
                result.output.slice(-2500),
            ).toBe(0);
            return emittedCss(path.join(feRoot, 'dist'));
          },
          { label: `fe-${name}-tailwind-scan-neg`, excludeNodeModules: false },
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
            `frontend ${name} stylesheet is missing ${selector}, planted in ${probeFile} — ` +
              "the Tailwind @source glob does not scan that file's extension, so a " +
              'utility named only there is dropped from the shipped stylesheet',
          ).toBe(true);
        }

        expect(
          css.includes(inTooling),
          `frontend ${name} stylesheet contains ${inTooling}, planted under scripts/ — ` +
            'the Tailwind scan still reaches build tooling',
        ).toBe(false);
      },
      14 * 60_000,
    );

    // ── format:check ─────────────────────────────────────────────────────
    rows('format:check:positive').skipIf(gate.skip)('format:check — passes on a clean scaffold [positive]', async () => {
      const result = await feScript(getScaffold(), name, 'format:check');
      expect(
        result.exitCode,
        `frontend ${name} format:check failed:\n` + result.output.slice(-2000),
      ).toBe(0);
    }, 8 * 60_000);

    rows('format:check:negative').skipIf(gate.skip)('format:check — fails on a mis-indented file [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateFrontendFormat(copy, name);
          return runCommand('pnpm', ['run', 'format:check'], {
            cwd: path.join(copy, frontendDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label: `fe-${name}-format-neg`, excludeNodeModules: false },
      );
      expect(result.exitCode).not.toBe(0);
    }, 10 * 60_000);

    // ── lint:css ─────────────────────────────────────────────────────────
    rows('lint:css:positive').skipIf(gate.skip)(
      'lint:css — passes; files-linted > 0 [positive]',
      async () => {
        const scaffold = getScaffold();
        // The scaffold's `lint:css` is stylelint; run it with the JSON
        // formatter for the §6.4 files-linted proof.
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
          `frontend ${name} stylelint reported issues on a clean scaffold:\n` +
            result.output.slice(-1500),
        ).toBe(0);
        expect(
          countStylelintFiles(result),
          `frontend ${name} stylelint linted 0 files — no-op (§6.4)`,
        ).toBeGreaterThan(0);
      },
      8 * 60_000,
    );

    rows('lint:css:negative').skipIf(gate.skip)('lint:css — fails on a stylelint rule violation [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateFrontendLintCss(copy, name);
          return runCommand('pnpm', ['run', 'lint:css'], {
            cwd: path.join(copy, frontendDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label: `fe-${name}-css-neg`, excludeNodeModules: false },
      );
      expect(
        result.exitCode,
        `frontend ${name} lint:css must FAIL on a stylelint rule violation`,
      ).not.toBe(0);
    }, 10 * 60_000);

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
          `frontend ${name} eslint reported findings on a clean scaffold:\n` +
            result.output.slice(-1500),
        ).toBe(0);
        expect(
          countEslintFiles(result),
          `frontend ${name} eslint linted 0 files — no-op (§6.4)`,
        ).toBeGreaterThan(0);
      },
      8 * 60_000,
    );

    rows('lint:code:negative').skipIf(gate.skip)('lint:code — fails on a rule violation [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateFrontendLintCode(copy, name);
          return runCommand('pnpm', ['run', 'lint:code'], {
            cwd: path.join(copy, frontendDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label: `fe-${name}-lint-neg`, excludeNodeModules: false },
      );
      expect(
        result.exitCode,
        `frontend ${name} lint:code must FAIL on a no-debugger violation`,
      ).not.toBe(0);
    }, 10 * 60_000);

    // ── lint:astro ───────────────────────────────────────────────────────
    rows('lint:astro:positive').skipIf(gate.skip)('lint:astro — passes on a clean scaffold [positive]', async () => {
      const result = await feScript(getScaffold(), name, 'lint:astro');
      expect(
        result.exitCode,
        `frontend ${name} lint:astro failed:\n` + result.output.slice(-2000),
      ).toBe(0);
      // Proof of work: `astro check`'s summary, read from the frontend itself and
      // counting at least every `.astro` source. Pointed at no files (an empty
      // `--root`) it exits 0 the same, still counting the tsconfig's 208 files;
      // the root it names is what differs.
      const fe = feDir(getScaffold());
      const astroSources = (await readdir(path.join(fe, 'src'), { recursive: true })).filter((rel) =>
        rel.endsWith('.astro'),
      ).length;
      expect(astroSources, `frontend ${name} src/ holds no .astro file`).toBeGreaterThan(0);
      const summary = astroCheckSummary(result.output);
      expect(
        summary,
        `frontend ${name} lint:astro printed no \`Result (N files)\` summary:\n` +
          result.output.slice(-2000),
      ).toBeDefined();
      expect(
        summary!.root && (await realpath(summary!.root).catch(() => summary!.root)),
        `astro check read another root than frontend ${name}:\n` + result.output.slice(-2000),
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
          await mutations.mutateFrontendLintAstro(copy, name);
          return runCommand('pnpm', ['run', 'lint:astro'], {
            cwd: path.join(copy, frontendDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label: `fe-${name}-astro-neg`, excludeNodeModules: false },
      );
      expect(result.exitCode).not.toBe(0);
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
          `frontend ${name} contains 0 authored .svelte sources — no-op (§6.4)`,
        ).toBeGreaterThan(0);
        expect(
          result.exitCode,
          `frontend ${name} lint:svelte failed on a clean scaffold:\n` +
            result.output.slice(-2500),
        ).toBe(0);
        // The denominator comes from svelte-check's machine summary, not an
        // inferred count from the authored-source check above. The parser also
        // accepts the older human summary for other callers.
        expect(
          countSvelteCheckFiles(result),
          `frontend ${name} lint:svelte type-checked 0 files — no-op (§6.4). ` +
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
          await mutations.mutateFrontendSvelteLint(copy, name);
          return runCommand('pnpm', ['run', 'lint:svelte'], {
            cwd: fe,
            timeout: 6 * 60_000,
          });
        });
        expect(
          result.exitCode,
          `frontend ${name} lint:svelte must FAIL on a .svelte type error`,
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
     * The frontend unit suite under the JSON reporter, in `fe`. Deliberately NOT
     * the `--coverage` run further down, even though `--coverage` is the only
     * argv difference: that flag is what makes the other run a coverage gate,
     * and folding a file-attribution positive onto it would report a
     * coverage-threshold regression as "the island test was not collected".
     */
    const unitSuiteJson = (fe: string): Promise<CommandResult> =>
      runCommand(
        'pnpm',
        ['exec', 'vitest', 'run', '--config', 'vitest.unit.config.ts', '--reporter=json'],
        { cwd: fe, timeout: 8 * 60_000 },
      );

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
          `frontend ${name} test:unit failed:\n` + result.output.slice(-2500),
        ).toBe(0);
        // §6.4 no-op proof — the ISLAND test file itself must contribute > 0
        // tests. This is the non-vacuous `.svelte`-collection proof: a
        // suite-wide total cannot distinguish "island test ran" from "island
        // test silently dropped, other tests carried the total".
        expect(
          countTestsForFile(result, PROBE_ISLAND_TEST_SUFFIX),
          `frontend ${name} test:unit did not collect the .svelte island test ` +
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
          await mutations.mutateFrontendSvelteTest(copy, name);
          return runCommand('pnpm', ['run', 'test:unit'], {
            cwd: fe,
            timeout: 8 * 60_000,
          });
        });
        expect(
          result.exitCode,
          `frontend ${name} test:unit must FAIL when the .svelte island test's ` +
            `assertion is broken`,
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
          `frontend ${name} test:unit failed:\n` + result.output.slice(-2500),
        ).toBe(0);
        // §6.4 no-op proof — the ARCHITECTURE FITNESS file itself must
        // contribute > 0 tests. If it were silently not collected (renamed /
        // dropped from the scaffold) the scaffold would ship no cycle /
        // shared-isolation gate at all, yet a suite-wide total stays green.
        expect(
          countTestsForFile(result, ARCH_FITNESS_TEST_SUFFIX),
          `frontend ${name} test:unit did not collect the architecture fitness ` +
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
          await mutations.mutateFrontendArchitectureFitness(copy, name);
          return runCommand('pnpm', ['run', 'test:unit'], {
            cwd: fe,
            timeout: 8 * 60_000,
          });
        });
        expect(
          result.exitCode,
          `frontend ${name} test:unit must FAIL when a src/shared/ .svelte ` +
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
          (copy) => mutations.mutateFrontendSvelteBoundary(copy, name),
        );
        expect(
          clean.exitCode,
          `frontend ${name} lint:code must pass on the unmutated probe island:\n` +
            clean.output.slice(-2000),
        ).toBe(0);
        expect(
          result.exitCode,
          `frontend ${name} lint:code must FAIL on a deep cross-module ` +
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

    // MANDATORY (decisions §2/§8): `svelte/valid-compile` is the ENTIRE static
    // a11y net for `.svelte` (no eslint-plugin-svelte a11y category; hand-rolled
    // a11y, no headless lib) — its repeatable proof must live here.
    rows('lint:code:svelte-a11y:negative').skipIf(gate.skip)(
      'lint:code — fails on a .svelte a11y violation [negative svelte/valid-compile]',
      async () => {
        // eslint's JSON report, so the finding is read by file and rule.
        const { clean, mutated: result } = await lintIslandBeforeAndAfter(
          `fe-${name}-svelte-a11y-neg`,
          (copy) => mutations.mutateFrontendSvelteA11y(copy, name),
          ['--format', 'json'],
        );
        expect(
          clean.exitCode,
          `frontend ${name} lint:code must pass on the unmutated probe island:\n` +
            clean.output.slice(-2000),
        ).toBe(0);
        expect(
          result.exitCode,
          `frontend ${name} lint:code must FAIL on a .svelte a11y violation ` +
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
        const result = await runCommand(
          'pnpm',
          [
            'exec',
            'vitest',
            'run',
            '--coverage',
            '--config',
            'vitest.unit.config.ts',
            '--reporter=json',
          ],
          { cwd: feDir(scaffold), timeout: 8 * 60_000 },
        );
        expect(
          result.exitCode,
          `frontend ${name} test:unit failed:\n` + result.output.slice(-2500),
        ).toBe(0);
        expect(
          countTotalTests(result),
          `frontend ${name} test:unit ran 0 tests — no-op (§6.4)`,
        ).toBeGreaterThan(0);
      },
      10 * 60_000,
    );

    rows('test:unit:negative').skipIf(gate.skip)('test:unit — fails on a failing test [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateFrontendTestUnit(copy, name);
          return runCommand('pnpm', ['run', 'test:unit'], {
            cwd: path.join(copy, frontendDir(name)),
            timeout: 8 * 60_000,
          });
        },
        { label: `fe-${name}-testunit-neg`, excludeNodeModules: false },
      );
      expect(result.exitCode).not.toBe(0);
    }, 12 * 60_000);

    rows('test:unit:coverage-drop:negative').skipIf(gate.skip)(
      'test:unit — fails on a coverage-drop fixture [negative coverage-drop]',
      async () => {
        const scaffold = getScaffold();
        const { result, uncovered } = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateFrontendCoverageDrop(copy, name);
            const fe = path.join(copy, frontendDir(name));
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
          { label: `fe-${name}-cov-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `frontend ${name} test:unit must FAIL when an uncovered module ` +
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
        const result = await runCommand(
          'pnpm',
          [
            'exec',
            'vitest',
            'run',
            '--config',
            'vitest.integration.config.ts',
            '--reporter=json',
          ],
          { cwd: feDir(scaffold), timeout: 8 * 60_000 },
        );
        expect(
          result.exitCode,
          `frontend ${name} test:integration failed:\n` +
            result.output.slice(-2500),
        ).toBe(0);
        expect(
          countTotalTests(result),
          `frontend ${name} test:integration ran 0 tests — no-op (§6.4)`,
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
            await mutations.mutateFrontendTestIntegration(copy, name);
            return runCommand('pnpm', ['run', 'test:integration'], {
              cwd: path.join(copy, frontendDir(name)),
              timeout: 8 * 60_000,
            });
          },
          { label: `fe-${name}-testint-neg`, excludeNodeModules: false },
        );
        expect(result.exitCode).not.toBe(0);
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
      const result = await feScript(scaffold, name, 'a11y', [], 10 * 60_000);
      // Read the leak BEFORE the safety net fires — `stopPreviews` below
      // would erase the evidence.
      const leaked = await previewPids(feDir(scaffold));
      await stopPreviews(feDir(scaffold));
      expect(
        result.exitCode,
        `frontend ${name} a11y failed:\n` + result.output.slice(-2500),
      ).toBe(0);
      // Against the ECHO-STRIPPED output. `pnpm run` prints `$ tsx
      // scripts/a11y/check-accessibility.ts` before running it, and that single
      // line satisfies TWO of the three alternatives below — so against the raw
      // output this §6.4 no-op proof could not fail, however little the check
      // did. The how-to's "assert attribution on echo-stripped output" rule
      // exists for exactly this shape: a needle that appears in the command as
      // well as in its output.
      const emitted = withoutCommandEcho(result.output);
      expect(
        /accessib|axe|a11y/i.test(emitted),
        `frontend ${name} a11y produced no output — possible no-op:\n` +
          emitted.slice(-2000),
      ).toBe(true);

      // §6.4 no-op proof, from the JSON report rather than the printed summary.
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
            await mutations.mutateFrontendA11y(copy, name);
            const built = await runCommand('pnpm', ['run', 'build'], {
              cwd: path.join(copy, frontendDir(name)),
              timeout: 8 * 60_000,
            });
            if (built.exitCode !== 0) {
              throw new Error('a11y-neg build failed:\n' + built.output);
            }
            try {
              return await runCommand('pnpm', ['run', 'a11y'], {
                cwd: path.join(copy, frontendDir(name)),
                timeout: 10 * 60_000,
              });
            } finally {
              await stopPreviews(path.join(copy, frontendDir(name)));
            }
          },
          { label: `fe-${name}-a11y-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `frontend ${name} a11y must FAIL on a missing-alt <img>:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);
        expect(
          /image-alt|alternative text|alt/i.test(result.output),
          `the failure must name the missing-alt violation`,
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
            const fe = path.join(copy, frontendDir(name));
            await mutations.mutateFrontendA11yTargetSize(copy, name);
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
            }).finally(() => stopPreviews(fe));
            const report = await readNewestA11yReport(fe);
            return { result: run, violationIds: report.violations.map((v) => v.id) };
          },
          { label: `fe-${name}-a11y-target-size-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `frontend ${name} a11y must FAIL on stacked 40px buttons:\n` +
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
      const result = await feScript(scaffold, name, 'seo:check');
      expect(
        result.exitCode,
        `frontend ${name} seo:check failed:\n` + result.output.slice(-2500),
      ).toBe(0);
      // Proof of work: the report it saves only after validating pages, from
      // this run, counting every built page plus the sitemap result. With no
      // page to read the check warns and exits 0 without writing it.
      const pages = await builtHtmlPages(path.join(fe, 'dist'));
      expect(pages.length, `frontend ${name} dist/ holds no HTML page`).toBeGreaterThan(0);
      const report = await readSeoReport(fe);
      expect(
        report,
        `frontend ${name} seo:check wrote no .seo/seo-validation-latest.json — ` +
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
          await mutations.mutateFrontendSeo(copy, name);
          const built = await runCommand('pnpm', ['run', 'build'], {
            cwd: path.join(copy, frontendDir(name)),
            timeout: 8 * 60_000,
          });
          if (built.exitCode !== 0) {
            throw new Error('seo-neg build failed:\n' + built.output);
          }
          return runCommand('pnpm', ['run', 'seo:check'], {
            cwd: path.join(copy, frontendDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label: `fe-${name}-seo-neg`, excludeNodeModules: false },
      );
      expect(
        result.exitCode,
        `frontend ${name} seo:check must FAIL on a placeholder/broken title`,
      ).not.toBe(0);
    }, 16 * 60_000);

    // ── test:build (the built pages' own tests) ─────────────────────────
    // `tests/build/*.build.test.ts` read `dist/` and gate what only the output
    // shows: every head tag free of isolation marks (`head.build.test.ts`) and
    // the `/languages/` page's entries (`languages-page.build.test.ts`). The
    // positive attributes tests to both files; each negative breaks the source
    // one of them guards, rebuilds a copy and runs the template's `test:build`.
    const HEAD_TEST_SUFFIX = 'tests/build/head.build.test.ts';
    const LANGUAGES_TEST_SUFFIX = 'tests/build/languages-page.build.test.ts';

    rows('test:build:positive').skipIf(gate.skip)(
      'test:build — passes against the built dist/; both build test files collected [positive]',
      async () => {
        const scaffold = getScaffold();
        await ensureBuilt();
        const result = await runCommand(
          'pnpm',
          ['exec', 'vitest', 'run', '--config', 'vitest.build.config.ts', '--reporter=json'],
          { cwd: feDir(scaffold), timeout: 6 * 60_000 },
        );
        expect(
          result.exitCode,
          `frontend ${name} test:build failed:\n` + result.output.slice(-2500),
        ).toBe(0);
        for (const suffix of [HEAD_TEST_SUFFIX, LANGUAGES_TEST_SUFFIX]) {
          expect(
            countTestsForFile(result, suffix),
            `frontend ${name} test:build did not collect ${suffix} — no-op (§6.4)`,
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
            const fe = path.join(copy, frontendDir(name));
            await mutations.mutateFrontendHeadIsolates(copy, name);
            await buildCopy(fe, 'head-isolates-neg');
            return runCommand('pnpm', ['run', 'test:build'], { cwd: fe, timeout: 6 * 60_000 });
          },
          { label: `fe-${name}-head-isolates-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `frontend ${name} test:build must FAIL on a head title kept with its isolation marks:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);
        expect(
          withoutCommandEcho(result.output),
          'the failure must be the isolation-mark test of head.build.test.ts',
        ).toMatch(/carries no isolation mark/);
      },
      16 * 60_000,
    );

    rows('test:build:languages:negative').skipIf(gate.skip)(
      "test:build — fails when a /languages/ entry carries another language's lang [negative]",
      async () => {
        const scaffold = getScaffold();
        const tag = await mutations.projectDefaultLocale(scaffold.projectDir);
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            const fe = path.join(copy, frontendDir(name));
            await mutations.mutateFrontendLanguageEntryLang(copy, name, tag);
            await buildCopy(fe, 'languages-lang-neg');
            return runCommand('pnpm', ['run', 'test:build'], { cwd: fe, timeout: 6 * 60_000 });
          },
          { label: `fe-${name}-languages-lang-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `frontend ${name} test:build must FAIL when the ${tag} entry's lang is changed:\n` +
            result.output.slice(-2500),
        ).not.toBe(0);
        // The diff names the one wrong entry: its own `data-locale` beside the
        // `lang` the mutation gave it.
        const output = withoutCommandEcho(result.output);
        expect(output).toMatch(/gives each entry its own language's lang and dir/);
        expect(output).toContain('x-t3-probe');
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
          `frontend ${name} performance:page-weight failed:\n` +
            result.output.slice(-2500),
        ).toBe(0);

        // §6.4 no-op proof, from the JSON report rather than the printed table.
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

        // (1) Island JS is MEASURED. Pre-Phase-3 this was 0 B: island entries
        // load via a runtime import() off `<astro-island>` attributes, which the
        // markup-only discovery never parsed.
        const javascript = page!.assets.external['javascript'];
        expect(
          javascript?.transferSize ?? 0,
          `javascript transferSize is 0 on a page carrying a hydrated island — ` +
            `island discovery has regressed to the pre-Phase-3 blind spot`,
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
            await mutations.mutateFrontendPerfBudget(copy, name);
            const built = await runCommand('pnpm', ['run', 'build'], {
              cwd: path.join(copy, frontendDir(name)),
              timeout: 8 * 60_000,
            });
            if (built.exitCode !== 0) {
              throw new Error('perf-neg build failed:\n' + built.output);
            }
            return runCommand('pnpm', ['run', 'performance:page-weight'], {
              cwd: path.join(copy, frontendDir(name)),
              timeout: 6 * 60_000,
            });
          },
          { label: `fe-${name}-perf-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `frontend ${name} performance:page-weight must FAIL on a bundle ` +
            `bloated past budget`,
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
            await mutations.mutateFrontendIslandPayload(copy, name);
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
          `frontend ${name} performance:page-weight must FAIL when the ` +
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
        // multi-page frontend could satisfy a stdout match on a different page.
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
        // all. That silent decay is the failure class this plan exists to fix,
        // and this is the only proof in the suite covering the walk.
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

    // ── decisions §4 — the sanctioned React fallback island ────────────────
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
        'with a correctly-keyed per-page budget [decisions §4]',
      async () => {
        const scaffold = getScaffold();
        await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            const copyFe = path.join(copy, frontendDir(name));
            const runCheck = () =>
              runCommand('pnpm', ['run', 'performance:page-weight'], {
                cwd: copyFe,
                timeout: 6 * 60_000,
              });

            await mutations.mutateFrontendReactIsland(copy, name);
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
                `(decisions §4 option (a)):\n` + noEntry.output.slice(-2500),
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
            // measures ~59 KB of JS on a frontend-only scaffold but ~115 KB on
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
          { label: `fe-${name}-react-island`, excludeNodeModules: false },
        );
      },
      20 * 60_000,
    );

    // ── vrt:check ────────────────────────────────────────────────────────
    // §6.3 row: positive (runs in pinned PW image via
    // `ghcr.io/galanov-and-co/vrt-runner`) + negative (change a
    // styled component). Gated on Capability.Docker.
    //
    // Both keys are queried FIRST and unconditionally — `rows.runs` is what
    // records a row as registered-or-not, and `assertComplete()` below requires
    // every declared row to have been asked about. The whole block then hangs
    // off the answer, because `requireCapabilities` THROWS at collection when a
    // DECLARED capability is missing: evaluating it for an instance that
    // registers no vrt row would fail the file over a check that instance does
    // not run. `ensureVrtBaselines` — whose only callers are these two rows —
    // lives in here for the same reason.
    const runsVrtPositive = rows.runs('vrt:check:positive');
    const runsVrtNegative = rows.runs('vrt:check:negative');
    if (runsVrtPositive || runsVrtNegative) {
      const vrtDocker = requireCapabilities('docker');
      const vrtSkip = gate.skip || vrtDocker.skip;
      const vrtReason = gate.skip ? gate.reason : vrtDocker.reason;

      /**
       * The vrt-runner's devkit mounts, read off the shared scaffold's `link:` to the
       * Playwright config package (`harness/vrt-mount.ts`): the relative link lands on
       * the devkit path only when the scaffold and the devkit share no ancestor below `/`.
       */
      let vrtEnvOnce: Promise<Record<string, string>> | undefined;
      const vrtEnv = (): Promise<Record<string, string>> =>
        (vrtEnvOnce ??= vrtDockerExtraArgs(getScaffold().projectDir, frontendDir(name)).then(
          (args) => {
            console.log(`[vrt] frontend ${name} VRT_DOCKER_EXTRA_ARGS=${args}`);
            return { VRT_DOCKER_EXTRA_ARGS: args };
          },
        ));

      /** Memo for {@link ensureVrtBaselines}. Per instance, like `buildOnce`. */
      let vrtBaselinesOnce: Promise<void> | undefined;

      /**
       * Bootstrap baselines via the scaffold's own `vrt:update` script (which
       * shells out to the published `ghcr.io/galanov-and-co/vrt-runner:v2`
       * image). Idempotent — a second `--update-snapshots` on already-matching
       * baselines is a no-op. Positive and negative both call this so the order
       * they run in does not matter.
       *
       * Memoized rather than dropped from the negative caller. Dropping it would
       * not merely make that negative order-dependent — it would make it VACUOUS.
       * The negative asserts only `exitCode !== 0`, and with no baselines in the
       * copy `vrt:check` exits non-zero for "no snapshot to compare against";
       * that satisfies the assertion whether or not the styled-component change
       * is ever detected. The negative would pass while testing nothing.
       *
       * Caches the rejection, for the reason spelled out on `ensureBuilt`.
       */
      const ensureVrtBaselines = (): Promise<void> => {
        vrtBaselinesOnce ??= (async () => {
          await ensureBuilt();
          const result = await feScript(
            getScaffold(),
            name,
            'vrt:update',
            [],
            16 * 60_000,
            await vrtEnv(),
          );
          if (result.exitCode !== 0) {
            throw new Error(
              `vrt:update bootstrap failed:\n` + result.output.slice(-2500),
            );
          }
        })();
        return vrtBaselinesOnce;
      };

      if (runsVrtPositive) it.skipIf(vrtSkip)(
        `vrt:check — passes against baseline-matching dist/ [positive] (${vrtReason})`,
        async () => {
          const scaffold = getScaffold();
          await ensureVrtBaselines();
          const result = await feScript(
            scaffold,
            name,
            'vrt:check',
            [],
            16 * 60_000,
            await vrtEnv(),
          );
          expect(
            result.exitCode,
            `frontend ${name} vrt:check failed on baseline-matching dist/:\n` +
              result.output.slice(-2500),
          ).toBe(0);
        },
        24 * 60_000,
      );

      if (runsVrtNegative) it.skipIf(vrtSkip)(
        'vrt:check — fails on a styled-component change [negative]',
        async () => {
          const scaffold = getScaffold();
          await ensureVrtBaselines();
          const result = await withMutatedCopy(
            scaffold.projectDir,
            async (copy) => {
              await mutations.mutateFrontendVrtStyle(copy, name);
              const built = await runCommand('pnpm', ['run', 'build'], {
                cwd: path.join(copy, frontendDir(name)),
                timeout: 8 * 60_000,
              });
              if (built.exitCode !== 0) {
                throw new Error('vrt-neg build failed:\n' + built.output);
              }
              return runCommand('pnpm', ['run', 'vrt:check'], {
                cwd: path.join(copy, frontendDir(name)),
                timeout: 16 * 60_000,
                env: await vrtEnv(),
              });
            },
            { label: `fe-${name}-vrt-neg`, excludeNodeModules: false },
          );
          expect(
            result.exitCode,
            `frontend ${name} vrt:check must FAIL when a styled component ` +
              `changes:\n` + result.output.slice(-2500),
          ).not.toBe(0);
        },
        32 * 60_000,
      );
    }

    // ── performance:lighthouse — POSITIVE + NO-OP ONLY (§6.3) ─────────────
    rows('performance:lighthouse:positive').skipIf(gate.skip)(
      'performance:lighthouse — runs [positive, no-op only — §6.3 no clean negative]',
      async () => {
        const scaffold = getScaffold();
        await ensureBuilt();
        const startedAt = Date.now();
        const result = await feScript(
          scaffold,
          name,
          'performance:lighthouse',
          [],
          12 * 60_000,
        );
        // §6.3 flags performance:lighthouse as threshold/environment sensitive
        // with NO clean deterministic negative; the positive still asserts the
        // exit code and that Lighthouse did the work. Never a word in the
        // output: pnpm echoes the script name and `lhci` with it, so a deleted
        // script or a failed healthcheck matched `/lighthouse|lhci/`.
        expect(
          result.exitCode,
          `frontend ${name} performance:lighthouse failed:\n` + result.output.slice(-3000),
        ).toBe(0);
        // The results `lhci collect` saved in THIS run: `ci.collect.numberOfRuns`
        // per URL in `ci.collect.url` (the frontend's `.lighthouserc.cjs`), the
        // frontend's own page — its base plus its default locale — among them,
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
        // `.lighthouserc.cjs.eta`: a sole frontend serves at `/`, one of several at `/<name>/`.
        const frontends = scaffold.scenario.components.filter((c) => c.type === 'frontend');
        expect(pages).toContain(frontends.length === 1 ? '/en/' : `/${name}/en/`);
        const runs = await readLighthouseRuns(feDir(scaffold), startedAt);
        const expected = (numberOfRuns as number) * pages.length;
        expect(
          runs.length,
          `frontend ${name} performance:lighthouse saved ${runs.length} Lighthouse ` +
            `results this run; expected ${numberOfRuns as number} runs × ${pages.length} ` +
            `configured URLs = ${expected} (${pages.join(', ')}):\n` + result.output.slice(-3000),
        ).toBe(expected);
        // The total alone passes when one page took another's share.
        for (const page of new Set(pages)) {
          const listed = pages.filter((p) => p === page).length;
          const measured = runs.filter((r) => new URL(r.requestedUrl).pathname === page).length;
          expect(
            measured,
            `frontend ${name} performance:lighthouse saved ${measured} results of ${page}; ` +
              `expected ${numberOfRuns as number} runs × ${listed} = ${(numberOfRuns as number) * listed}`,
          ).toBe((numberOfRuns as number) * listed);
        }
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

    // Every row `RUN_ROWS.frontend` declares has now been registered or gated by
    // key. Throws here — at collection — if the table names a row this file
    // does not, because the scenario→check matrix derives frontend's checks
    // from that table and a stale entry would declare coverage nothing runs.
    rows.assertComplete();
  });
}

describe('run — frontend checks per-instance (full-multi-stack, §6.7) [run]', () => {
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
  }, 15 * 60_000);
  // §6.7 — both frontends in full-multi-stack are asserted, the second through
  // the reduced per-instance battery (see the header).
  frontendChecks(() => scaffold, 'main', 'full');
  frontendChecks(() => scaffold, 'admin', 'per-instance');
});
