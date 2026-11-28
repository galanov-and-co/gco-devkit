/**
 * run — worker checks (execution plan §6.2, §6.3 worker rows, §6.4).
 *
 * Covers every §6.3 worker row, three-phase, against an installed scaffold:
 *
 *  | check                  | positive + no-op proof          | negative          |
 *  |------------------------|---------------------------------|-------------------|
 *  | build (wrangler)       | `dist/index.js` exists; the     | breaking import;  |
 *  |                        | metafile holds the four FormatJS| catalog import;   |
 *  |                        | classes the synced module's     | lean entry import;|
 *  |                        | entry brings                    | untranslated key  |
 *  | format:check           | runs                            | mis-indented file |
 *  | lint:code              | runs; files-linted > 0          | no-debugger rule; |
 *  |                        |                                 | `ml-4` class      |
 *  | openapi:codegen:check  | generated dir non-empty         | edit generated    |
 *  | test:unit (+coverage)  | tests > 0                       | failing test;     |
 *  |                        |                                 | coverage-drop;    |
 *  |                        |                                 | code without key  |
 *  | test:integration       | ≥1 integration test EXISTS      | failing test      |
 *  | bundle-size:check      | reported size > 0               | bloat past MAX    |
 *
 * §6.4 NO-OP RULES applied here:
 *  - lint:code runs with `--format json` so the no-op proof can count linted
 *    files (a clean eslint run prints nothing with the default formatter).
 *  - test:unit / test:integration parse the vitest JSON reporter for
 *    numTotalTests > 0. test:integration runs `--passWithNoTests`, so §6.4
 *    additionally requires asserting ≥1 integration test FILE actually exists.
 *  - openapi:codegen:check populates `src/generated` first (empty-vs-empty is a
 *    false pass) and asserts the dir is non-empty before the diff.
 *  - bundle-size:check parses the reported KB and asserts > 0.
 *
 * §6.7 — runs against the shared `full-multi-stack` scaffold (2 workers:
 * `api`, which takes the i18n part, and `edge`, which does not); both instances
 * assert independently, each worker's battery and flag read from the scenario
 * (`familyInstances`).
 *
 * TWO SHAPES. A worker without the i18n part registers no row `RUN_ROWS` marks
 * `localized` (the catalog import, lean entry, language gate and error-code-key
 * negatives: each mutates or reads a piece only the part renders), and its
 * `build:positive` asserts the bundle-input gate's line and the FormatJS
 * packages are absent. `api` and `edge` are each the first worker of their
 * shape, so each runs the full battery of its shape.
 *
 * PER-INSTANCE BATTERY (§6.7). The FIRST worker of a shape runs every row of
 * it. A LATER worker of the same shape (`multi-worker` has one; no `run` file
 * scaffolds it) runs only the rows whose property is per-worker:
 *
 *  | kept on a later worker | why it is per-instance                          |
 *  |------------------------|-------------------------------------------------|
 *  | `openapi:codegen:check`| every worker shares the `edge.yaml` surface but |
 *  | (positive + negative)    | generates into its OWN `src/generated`, which   |
 *  |                        | its own check diffs; this file regenerates each |
 *  |                        | worker itself (see `populateWorkerGenerated`)   |
 *  | `bundle-size:check`    | the MAX is per-worker config, and               |
 *  | (positive + negative)    | `check-bundle-size.js` runs the wrangler build  |
 *  |                        | ITSELF and exits 1 when it fails, before any    |
 *  |                        | size comparison. The negative asserts   |
 *  |                        | only a non-zero exit, so alone it cannot tell   |
 *  |                        | "MAX enforced" from "wrangler broke here" —     |
 *  |                        | the positive is the differential half, and it   |
 *  |                        | subsumes the `build` row for this instance      |
 *
 * A TIER 0 WORKER, in its own scaffold (`single-worker`, `maxTier: 0`), is the last describe. The shared scaffold
 * ships the default tier, where a language loads format data and `gco-i18n sync` names the `catalogFor` entry with
 * the FormatJS classes. Only a Worker none of whose languages loads data gets the entry without them, so only its
 * build can show the script carrying no formatter package, and the gate refusing them when they come back.
 *
 * Everything else executes identical code over identical inputs on `api`:
 * nothing in a worker's prettier/eslint/vitest configuration is interpolated
 * per instance, and `build-install-and-typecheck` typechecks EVERY worker instance
 * (`workItemsFor`), which is what the deleted `lint:tsc` rows would otherwise
 * be the only cover for at the type level.
 */

import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  countFilesRecursive,
  countEslintFiles,
  countTotalTests,
  generateViaCreate,
  getScenario,
  loadSharedScaffolds,
  mutations,
  parseBundleSizeKb,
  readUnitCoverageFile,
  requireTier,
  familyInstances,
  requireLocalizedWorker,
  rowGate,
  runCommand,
  runVitestJson,
  Tier,
  vitestThresholdBreaches,
  withLocalizedWorker,
  withMutatedCopy,
  workerDir,
  type FamilyInstance,
  type GeneratedScaffold,
} from '../harness/index.js';
import { pseudoFill } from '../harness/pseudo-fill.js';
import { SHARED_D1_BINDINGS } from '../scenarios.js';

const gate = requireTier(Tier.Run);

/** The packages of the four FormatJS classes `@galanov-and-co/i18n/workers` registers a language's format data with. */
const FORMATJS_CLASS_PACKAGES = [
  '@formatjs/intl-datetimeformat',
  '@formatjs/intl-listformat',
  '@formatjs/intl-numberformat',
  '@formatjs/intl-relativetimeformat',
] as const;

/** What `gco-i18n bundle-inputs` prints for the `catalogFor` entry the synced `src/i18n/catalog.ts` names. */
const NAMES_FULL_ENTRY =
  'names "@galanov-and-co/i18n/workers": "@galanov-and-co/i18n/workers/lean" is refused as an input';
const NAMES_LEAN_ENTRY =
  'names "@galanov-and-co/i18n/workers/lean": the FormatJS classes are refused as inputs';

/**
 * The inputs of a Worker's script, from the metafile its build's wrangler dry run wrote: the list
 * `gco-i18n bundle-inputs` reads, with `/` separators.
 */
async function bundleInputs(projectDir: string, name: string): Promise<string[]> {
  const metafile = path.join(projectDir, workerDir(name), '.wrangler/build/meta.json');
  const meta = JSON.parse(await readFile(metafile, 'utf-8')) as { inputs: Record<string, unknown> };
  return Object.keys(meta.inputs).map((input) => input.split(path.sep).join('/'));
}

/** The generated D1 tests' blocks, which run only in a worker bound to a D1: `SHARED_D1_BINDINGS.worker` here. */
const D1_TEST_BLOCKS = ['D1 sessions integration', 'D1 migrations integration'] as const;

/** The tests the vitest JSON `report` lists under the describe block `block`. */
function blockTests(report: string, block: string): { title: string; status: string }[] {
  const parsed = JSON.parse(report) as {
    testResults: { assertionResults: { ancestorTitles: string[]; title: string; status: string }[] }[];
  };
  return parsed.testResults.flatMap((file) => file.assertionResults.filter((test) => test.ancestorTitles[0] === block));
}

/** How many tests under the describe block `block` the vitest JSON `report` gives each status. */
function blockStatuses(report: string, block: string): Record<string, number> {
  const statuses: Record<string, number> = {};
  for (const test of blockTests(report, block)) statuses[test.status] = (statuses[test.status] ?? 0) + 1;
  return statuses;
}

/** Run a worker `package.json` script; never throws. */
function workerScript(
  scaffold: GeneratedScaffold,
  name: string,
  script: string,
  args: string[] = [],
  timeout = 8 * 60_000,
) {
  return runCommand(
    'pnpm',
    ['run', script, ...args],
    { cwd: path.join(scaffold.projectDir, workerDir(name)), timeout },
  );
}

/**
 * Populate ONE worker's `src/generated` (the §6.4 codegen no-op prerequisite).
 * Builds the shared OpenAPI dist (`@packages/openapi` → `dist/edge.yaml`),
 * then runs the WORKER's OWN `openapi:codegen` — per-worker, because every
 * worker shares the `edge.yaml` surface but generates into its own
 * `src/generated`, and this file never runs the root `openapi:codegen` (which
 * regenerates every worker, gco-devkit#1142). Throws on failure.
 */
async function populateWorkerGenerated(
  scaffold: { projectDir: string },
  name: string,
): Promise<void> {
  const build = await runCommand(
    'pnpm',
    ['--filter', '@packages/openapi', 'run', 'build'],
    { cwd: scaffold.projectDir, timeout: 8 * 60_000 },
  );
  if (build.exitCode !== 0) {
    throw new Error(
      `@packages/openapi build failed — cannot populate worker codegen:\n` +
        build.output.slice(-2500),
    );
  }
  const gen = await runCommand('pnpm', ['run', 'openapi:codegen'], {
    cwd: path.join(scaffold.projectDir, workerDir(name)),
    timeout: 8 * 60_000,
  });
  if (gen.exitCode !== 0) {
    throw new Error(
      `worker ${name} openapi:codegen failed:\n` + gen.output.slice(-2500),
    );
  }
}

/**
 * Run the worker check matrix against ONE worker instance of a scaffold.
 * `full-multi-stack` registers this once per worker, with the battery and flag
 * `familyInstances` reads from the scenario.
 *
 * `battery` selects which rows this instance runs (§6.7 halving). The FIRST
 * worker of a shape runs every row of it; every LATER worker runs only
 * `openapi:codegen:check` and `bundle-size:check`, both phases each.
 * `localized` is whether the worker takes the i18n part: one without it
 * registers no row `RUN_ROWS` marks `localized`.
 */
function workerChecks(
  getScaffold: () => GeneratedScaffold,
  { name, battery, localized }: FamilyInstance,
): void {
  describe(`worker "${name}"`, () => {
    /**
     * Registration gate for this instance's battery. Every row below names its
     * key; `rows(key)` yields `it` when this battery runs the row and a
     * registrar that registers NOTHING when it does not — never `it.skip`, which
     * would report a skip the `NoUnexpectedSkips` reporter is right to fail.
     *
     * The rows a LATER worker does not run all execute identical code over
     * identical inputs on the first worker: the sources are the same rendered
     * template, the configs carry no per-instance interpolation, and
     * `build-install-and-typecheck` typechecks EVERY worker instance
     * (`workItemsFor`). What survives is what genuinely differs — see the header.
     */
    const rows = rowGate('worker', it, { battery, localized });

    /**
     * This instance's SHARED-scaffold codegen prime, run once for the whole
     * describe. Both positive tests below (`lint:tsc`, `openapi:codegen:check`)
     * need `src/generated` populated in the shared scaffold, and their two
     * calls were byte-identical — the same `@packages/openapi` build plus the
     * same worker-local `openapi:codegen`, against a scaffold neither test
     * otherwise writes to. The second call regenerates exactly what the first
     * produced: duplicated work, not coverage.
     *
     * Memoized per INSTANCE, not per file. Each worker generates into its own
     * `src/generated`, so a memo shared across `api` and `edge` would leave
     * the second worker's dir empty and its no-op proof asserting on the
     * first worker's artifacts. The COPY-side calls stay unmemoized for the
     * same reason: every `withMutatedCopy` copy needs its own prime.
     *
     * The rejection is memoized too — a deliberate divergence from the house
     * pattern in `harness/workspace.ts` (`ensureSuiteRoot` clears its memo on
     * rejection so a transient `$TMPDIR` failure cannot poison later calls).
     * That pattern guards a transient `$TMPDIR` operation, where a retry can
     * legitimately succeed. This is deterministic in-process work: a broken
     * codegen fails identically every time, so a cleared memo would buy the
     * second consumer one identical failure — seconds, not minutes. The case
     * this actually guards is a codegen that HANGS rather than failing fast:
     * that pays the 8-minute timeout on every caller that re-runs it.
     */
    let primedGenerated: Promise<void> | undefined;
    const primeSharedGenerated = (): Promise<void> =>
      (primedGenerated ??= populateWorkerGenerated(getScaffold(), name));

    // ── build (wrangler dry-run) ─────────────────────────────────────────
    rows('build:positive').skipIf(gate.skip)(
      `build — produces dist/index.js [positive] (${gate.reason})`,
      async () => {
        const scaffold = getScaffold();
        const result = await workerScript(scaffold, name, 'build');
        expect(
          result.exitCode,
          `worker ${name} build failed:\n` + result.output.slice(-2000),
        ).toBe(0);
        // §6.4 no-op proof — the wrangler dry-run must emit the bundle.
        const distIndex = await countFilesRecursive(
          path.join(scaffold.projectDir, workerDir(name), 'dist'),
        );
        expect(
          distIndex,
          `worker ${name} build emitted no dist/ output`,
        ).toBeGreaterThan(0);
        const inputs = await bundleInputs(scaffold.projectDir, name);
        if (localized) {
          // The class rule on real paths, the half this scaffold takes: a language it ships loads format data, so
          // the synced module names the entry with the FormatJS classes, the gate says which entry it read, and
          // the metafile holds each of the four class packages. The Tier 0 describe below must find none of them.
          expect(result.output).toContain(NAMES_FULL_ENTRY);
          for (const formatter of FORMATJS_CLASS_PACKAGES) {
            expect(
              inputs.filter((input) => input.includes(`/${formatter}/`)),
              `worker ${name}: the metafile names no input of ${formatter}`,
            ).not.toEqual([]);
          }
        } else {
          // A worker without the i18n part runs no bundle-input gate, and its script holds no FormatJS package.
          expect(result.output).not.toContain(NAMES_FULL_ENTRY);
          expect(result.output).not.toContain(NAMES_LEAN_ENTRY);
          expect(
            inputs.filter((input) => input.includes('/@formatjs/')),
            `worker ${name}, without the i18n part, is built from a FormatJS package`,
          ).toEqual([]);
        }
      },
      10 * 60_000,
    );

    rows('build:negative').skipIf(gate.skip)('build — fails on a breaking import [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateWorkerBuild(copy, name);
          return runCommand('pnpm', ['run', 'build'], {
            cwd: path.join(copy, workerDir(name)),
            timeout: 8 * 60_000,
          });
        },
        { label: `worker-${name}-build-neg` },
      );
      expect(
        result.exitCode,
        `worker ${name} build must FAIL on a build-breaking import`,
      ).not.toBe(0);
    }, 12 * 60_000);

    // The bundle-input gate (`gco-i18n bundle-inputs`, run by the build): a Worker reads its catalogs through
    // ASSETS, so a script built from the product's `i18n/` is refused, naming the input.
    rows('build:bundle-input:negative').skipIf(gate.skip)(
      'build — fails on a catalog import [negative bundle-input]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await appendFile(
              path.join(copy, workerDir(name), 'src/index.ts'),
              "\nimport catalog from '../../../../i18n/en.json';\nexport const plantedCatalog = catalog;\n",
            );
            return runCommand('pnpm', ['run', 'build'], {
              cwd: path.join(copy, workerDir(name)),
              timeout: 8 * 60_000,
            });
          },
          { label: `worker-${name}-bundle-input-neg` },
        );
        expect(
          result.exitCode,
          `worker ${name} build must FAIL on a catalog import:\n` + result.output.slice(-2000),
        ).not.toBe(0);
        expect(result.output).toContain("i18n/en.json is under the product's i18n/");
      },
      12 * 60_000,
    );

    // The class rule's other half (`gco-i18n bundle-inputs`): this Worker ships languages that load format data, so
    // `catalogFor` from the entry without the FormatJS classes would throw for them at runtime. Typecheck and lint
    // accept the import; the build's gate refuses the entry's file as an input.
    rows('build:lean-entry:negative').skipIf(gate.skip)(
      'build — fails on catalogFor imported from the lean entry [negative bundle-input]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateWorkerCatalogForEntry(copy, name, '@galanov-and-co/i18n/workers/lean');
            return runCommand('pnpm', ['run', 'build'], {
              cwd: path.join(copy, workerDir(name)),
              timeout: 8 * 60_000,
            });
          },
          { label: `worker-${name}-lean-entry-neg` },
        );
        expect(
          result.exitCode,
          `worker ${name} build must FAIL on the lean entry:\n` + result.output.slice(-2000),
        ).not.toBe(0);
        // The gate is the step that refused it, and the entry's file is the one input it names.
        expect(result.output).toContain(NAMES_FULL_ENTRY);
        expect(result.output).toContain('dist/workers/lean.js is the entry without the FormatJS classes');
        expect(result.output).toContain(', 1 refused');
      },
      12 * 60_000,
    );

    // The language gates (`gco-i18n check`, run by the build after its sync): the Worker's own sync compiles each
    // catalog as it finds it, so without the check a shipped language lacking a message builds and deploys.
    rows('build:language-gate:negative').skipIf(gate.skip)(
      'build — fails on a message a shipped language lacks [negative language gate]',
      async () => {
        const scaffold = getScaffold();
        let key = '';
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            key = await mutations.mutateUntranslatedMessage(copy);
            return runCommand('pnpm', ['run', 'build'], {
              cwd: path.join(copy, workerDir(name)),
              timeout: 8 * 60_000,
            });
          },
          { label: `worker-${name}-language-gate-neg` },
        );
        expect(
          result.exitCode,
          `worker ${name} build must FAIL on an untranslated message:\n` + result.output.slice(-2000),
        ).not.toBe(0);
        // The sync accepted the tree; the check is the step that refused it, naming the message.
        expect(result.output).not.toContain('Worker build failed at: pnpm run --if-present i18n:sync');
        expect(result.output).toContain('Worker build failed at: pnpm run --if-present i18n:check');
        expect(result.output).toContain(key);
      },
      12 * 60_000,
    );

    // ── format:check ─────────────────────────────────────────────────────
    rows('format:check:positive').skipIf(gate.skip)('format:check — passes on a clean scaffold [positive]', async () => {
      const result = await workerScript(getScaffold(), name, 'format:check');
      expect(
        result.exitCode,
        `worker ${name} format:check failed:\n` + result.output.slice(-1500),
      ).toBe(0);
    }, 8 * 60_000);

    rows('format:check:negative').skipIf(gate.skip)('format:check — fails on a mis-indented file [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateWorkerFormat(copy, name);
          return runCommand('pnpm', ['run', 'format:check'], {
            cwd: path.join(copy, workerDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label: `worker-${name}-format-neg` },
      );
      expect(result.exitCode).not.toBe(0);
    }, 10 * 60_000);

    // ── lint:code ────────────────────────────────────────────────────────
    rows('lint:code:positive').skipIf(gate.skip)(
      'lint:code — passes; files-linted > 0 [positive]',
      async () => {
        const scaffold = getScaffold();
        // Mirror the emitted `lint:code` gate exactly (`eslint . --max-warnings
        // 0`, fails on errors AND warnings) so exit 0 == the gate passes, and
        // add `--format json` (non-mutating) so the §6.4 no-op proof can also
        // count the linted files.
        const result = await runCommand(
          'pnpm',
          ['exec', 'eslint', '.', '--max-warnings', '0', '--format', 'json'],
          {
            cwd: path.join(scaffold.projectDir, workerDir(name)),
            timeout: 6 * 60_000,
          },
        );
        // eslint exits non-zero only on findings; a clean scaffold → exit 0.
        expect(
          result.exitCode,
          `worker ${name} eslint reported findings on a clean scaffold:\n` +
            result.output.slice(-1500),
        ).toBe(0);
        expect(
          countEslintFiles(result),
          `worker ${name} eslint linted 0 files — no-op (§6.4)`,
        ).toBeGreaterThan(0);
      },
      8 * 60_000,
    );

    rows('lint:code:negative').skipIf(gate.skip)('lint:code — fails on a rule violation [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateWorkerLintCode(copy, name);
          return runCommand('pnpm', ['run', 'lint:code'], {
            cwd: path.join(copy, workerDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label: `worker-${name}-lint-neg` },
      );
      expect(
        result.exitCode,
        `worker ${name} lint:code must FAIL on a no-debugger violation`,
      ).not.toBe(0);
    }, 10 * 60_000);

    // PD-102: the template passes `createTsConfig` its own rules plugin with `platform: 'web'`, so a
    // physical-direction class in a Worker source file is an error.
    rows('lint:code:physical-direction:negative').skipIf(gate.skip)(
      'lint:code — fails on a physical-direction class [negative PD-102]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await appendFile(
              path.join(copy, workerDir(name), 'src/errors.ts'),
              "\nexport const plantedClass = 'ml-4';\n",
            );
            return runCommand('pnpm', ['run', 'lint:code'], {
              cwd: path.join(copy, workerDir(name)),
              timeout: 6 * 60_000,
            });
          },
          { label: `worker-${name}-physical-direction-neg` },
        );
        expect(
          result.exitCode,
          `worker ${name} lint:code must FAIL on \`ml-4\`:\n` + result.output.slice(-1500),
        ).not.toBe(0);
        expect(result.output).toContain('local/no-physical-direction-class');
      },
      10 * 60_000,
    );

    // ── lint:tsc on codegened output ─────────────────────────────────────
    // §6.4 — `build-install-and-typecheck` runs lint:tsc BEFORE codegen, so
    // `src/generated/` is empty at that point (vacuous pass on the
    // generator's output). This pair runs lint:tsc AFTER codegen and proves
    // it actually visited the generated dir + src/. Closes the gap that let
    // the 0f7ab7c (validator emission) and 3e03457 (empty-spec) TS errors
    // land without a regression test for the path a real user runs every
    // time they edit a spec.
    rows('lint:tsc:positive').skipIf(gate.skip)(
      'lint:tsc — passes after openapi:codegen; visits worker-local files [positive]',
      async () => {
        const scaffold = getScaffold();
        await primeSharedGenerated();

        const workerLocalDir = path.join(scaffold.projectDir, workerDir(name));
        // Go through the scaffold's own `lint:tsc` script (templates/
        // components/worker/base/package.json.eta — `tsc --noEmit`) so a
        // future script change cannot silently bypass the suite. pnpm
        // appends extra positional args to the script command (an explicit
        // `--` separator would be forwarded literally to tsc, which
        // rejects it as TS5023 "Unknown compiler option '--'.").
        const result = await runCommand(
          'pnpm',
          ['run', 'lint:tsc', '--listFiles'],
          { cwd: workerLocalDir, timeout: 8 * 60_000 },
        );
        expect(
          result.exitCode,
          `worker ${name} lint:tsc failed on a freshly-codegened worker:\n` +
            result.output.slice(-2000),
        ).toBe(0);

        // §6.4 no-op proof — tsc with `--listFiles` prints every visited
        // file on its own line. Count workspace-local paths (under the
        // worker dir, NOT in node_modules) and cross-check against the
        // worker's own `src/` tree. A short-circuit ("no inputs") would
        // print nothing AND exit non-zero; this test catches the slow
        // erosion case where tsc's `include` drifts away from generated/
        // and silently checks fewer files than the user expects.
        const listedWorkerFiles = result.stdout
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.startsWith(workerLocalDir))
          .filter((line) => !line.includes('/node_modules/'));
        const srcFiles = await countFilesRecursive(
          path.join(workerLocalDir, 'src'),
        );
        expect(
          listedWorkerFiles.length,
          `worker ${name} lint:tsc visited only ${listedWorkerFiles.length} ` +
            `worker-local file(s) — must visit ≥${srcFiles} (src + ` +
            `generated). A vacuous pass on an empty include is the §6.4 ` +
            `shape this test catches.\n` +
            `stdout tail:\n${result.stdout.slice(-1500)}`,
        ).toBeGreaterThanOrEqual(srcFiles);

        // …and the count ALONE is not a proof: `srcFiles` counts whatever
        // `src/` happens to hold, so with an empty `src/generated` both sides
        // of the comparison shrink together and the row stays green having
        // typechecked no generated code at all — measured, not theorised.
        // Pin the generated dir BY NAME so this row cannot pass when codegen
        // never ran, which is the erosion the header claims it catches.
        const generatedDir = path.join(workerLocalDir, 'src', 'generated');
        const listedGenerated = listedWorkerFiles.filter((line) =>
          line.startsWith(generatedDir),
        );
        expect(
          listedGenerated.length,
          `worker ${name} lint:tsc listed ${listedWorkerFiles.length} ` +
            `worker-local file(s) but NONE under src/generated — so this ` +
            `row is green without codegen having run, the §6.4 vacuous pass ` +
            `it exists to catch.\n` +
            `stdout tail:\n${result.stdout.slice(-1500)}`,
        ).toBeGreaterThan(0);
      },
      14 * 60_000,
    );

    rows('lint:tsc:negative').skipIf(gate.skip)(
      'lint:tsc — fails on a TS6133 in a generated file [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await populateWorkerGenerated({ projectDir: copy }, name);
            await mutations.mutateWorkerCodegenTsc6133(copy, name);
            return runCommand('pnpm', ['run', 'lint:tsc'], {
              cwd: path.join(copy, workerDir(name)),
              timeout: 8 * 60_000,
            });
          },
          { label: `worker-${name}-lint-tsc-neg` },
        );
        expect(
          result.exitCode,
          `worker ${name} lint:tsc must FAIL on a TS6133 in a generated file`,
        ).not.toBe(0);
        // Pin the specific error class — bare exit-non-zero could come from
        // a missing tsc binary or a config error.
        expect(
          result.output,
          `worker ${name} lint:tsc must report TS6133 specifically:\n` +
            result.output.slice(-1500),
        ).toContain('error TS6133');
      },
      14 * 60_000,
    );

    // ── openapi:codegen:check ────────────────────────────────────────────
    rows('openapi:codegen:check:positive').skipIf(gate.skip)(
      'openapi:codegen:check — passes with non-empty generated dir [positive]',
      async () => {
        const scaffold = getScaffold();
        // §6.4 codegen no-op rule — populate this worker's `src/generated`
        // first via the WORKER's OWN `openapi:codegen` (per-worker — each
        // worker shares the `edge.yaml` surface but generates independently);
        // an empty-vs-empty drift check is a false pass. Shared with the
        // `lint:tsc` positive test above via `primeSharedGenerated`, which runs
        // the prime once per instance whichever test reaches it first.
        await primeSharedGenerated();
        const generated = await countFilesRecursive(
          path.join(
            scaffold.projectDir,
            workerDir(name),
            'src/generated',
          ),
        );
        expect(
          generated,
          `worker ${name} has no generated artifacts — codegen check would ` +
            `be empty-vs-empty (§6.4)`,
        ).toBeGreaterThan(0);

        const check = await workerScript(
          scaffold,
          name,
          'openapi:codegen:check',
        );
        expect(
          check.exitCode,
          `worker ${name} openapi:codegen:check failed on up-to-date ` +
            `artifacts:\n` + check.output.slice(-2000),
        ).toBe(0);
      },
      20 * 60_000,
    );

    rows('openapi:codegen:check:negative').skipIf(gate.skip)(
      'openapi:codegen:check — fails when a generated file is edited [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await populateWorkerGenerated({ projectDir: copy }, name);
            await mutations.mutateWorkerCodegenDrift(copy, name);
            return runCommand('pnpm', ['run', 'openapi:codegen:check'], {
              cwd: path.join(copy, workerDir(name)),
              timeout: 10 * 60_000,
            });
          },
          { label: `worker-${name}-codegen-neg` },
        );
        expect(
          result.exitCode,
          `worker ${name} openapi:codegen:check must FAIL on a hand-edited ` +
            `generated file`,
        ).not.toBe(0);
      },
      24 * 60_000,
    );

    // ── test:unit (+coverage) ────────────────────────────────────────────
    rows('test:unit:positive').skipIf(gate.skip)(
      'test:unit — passes; numTotalTests > 0 [positive]',
      async () => {
        const scaffold = getScaffold();
        // Run vitest with a JSON reporter to count tests for the §6.4 proof.
        const result = await runVitestJson(
          ['run', '--config', 'vitest.unit.config.ts', '--coverage'],
          {
            cwd: path.join(scaffold.projectDir, workerDir(name)),
            timeout: 8 * 60_000,
          },
        );
        expect(
          result.exitCode,
          `worker ${name} test:unit failed:\n` + result.output.slice(-2500),
        ).toBe(0);
        expect(
          countTotalTests(result),
          `worker ${name} test:unit ran 0 tests — no-op (§6.4)`,
        ).toBeGreaterThan(0);
      },
      10 * 60_000,
    );

    rows('test:unit:negative').skipIf(gate.skip)('test:unit — fails on a failing test [negative]', async () => {
      const scaffold = getScaffold();
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateWorkerTestUnit(copy, name);
          return runCommand('pnpm', ['run', 'test:unit'], {
            cwd: path.join(copy, workerDir(name)),
            timeout: 8 * 60_000,
          });
        },
        { label: `worker-${name}-testunit-neg` },
      );
      expect(result.exitCode).not.toBe(0);
    }, 12 * 60_000);

    rows('test:unit:coverage-drop:negative').skipIf(gate.skip)(
      'test:unit — fails on a coverage-drop fixture [negative coverage-drop]',
      async () => {
        const scaffold = getScaffold();
        // The worker vitest config enforces a 90% istanbul threshold. An
        // uncovered exported module drops coverage below it.
        const { result, uncovered } = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateWorkerCoverageDrop(copy, name);
            const worker = path.join(copy, workerDir(name));
            const run = await runCommand('pnpm', ['run', 'test:unit'], {
              cwd: worker,
              timeout: 8 * 60_000,
            });
            // The copy is discarded on return: read istanbul's report inside it.
            return {
              result: run,
              uncovered: await readUnitCoverageFile(worker, mutations.UNCOVERED_TS_FILE),
            };
          },
          { label: `worker-${name}-cov-neg` },
        );
        expect(
          result.exitCode,
          `worker ${name} test:unit must FAIL when an uncovered module drops ` +
            `coverage below the 90% gate:\n` + result.output.slice(-2000),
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

    // Every error code has its user-facing message under `error.<code>` in the product's `i18n/en.json`
    // (`tests/errors.unit.test.ts`): a code declared without one is red, naming the missing key.
    rows('test:unit:error-code-key:negative').skipIf(gate.skip)(
      'test:unit — fails on an error code without its message key [negative error codes]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            const file = path.join(copy, workerDir(name), 'src/errors.ts');
            const source = await readFile(file, 'utf-8');
            // `conflict` is a code the template does not declare, so `en.json` has no key for it.
            const withCode = source.replace("  'internal',\n] as const", "  'internal',\n  'conflict',\n] as const");
            const mutated = withCode.replace('  internal: 500,\n', '  internal: 500,\n  conflict: 409,\n');
            expect(withCode, 'the code-list mutation must apply').not.toBe(source);
            expect(mutated, 'the status-map mutation must apply').not.toBe(withCode);
            await writeFile(file, mutated, 'utf-8');
            return runCommand('pnpm', ['run', 'test:unit'], {
              cwd: path.join(copy, workerDir(name)),
              timeout: 8 * 60_000,
            });
          },
          { label: `worker-${name}-error-code-neg` },
        );
        expect(
          result.exitCode,
          `worker ${name} test:unit must FAIL on a code without a key:\n` + result.output.slice(-2000),
        ).not.toBe(0);
        expect(result.output).toContain("to include 'error.conflict'");
      },
      12 * 60_000,
    );

    // ── test:integration ─────────────────────────────────────────────────
    rows('test:integration:positive').skipIf(gate.skip)(
      'test:integration — ≥1 integration test exists and passes [positive]',
      async () => {
        const scaffold = getScaffold();
        // §6.4 — `test:integration` runs `--passWithNoTests`, so a green exit
        // alone is meaningless. Assert ≥1 `*.integration.test.ts` FILE exists.
        const { listScaffoldFiles } = await import('../harness/workspace.js');
        const files = await listScaffoldFiles(
          path.join(scaffold.projectDir, workerDir(name)),
        );
        const integrationTests = files.filter((f) =>
          f.endsWith('.integration.test.ts'),
        );
        expect(
          integrationTests.length,
          `worker ${name} ships NO *.integration.test.ts — ` +
            `\`test:integration --passWithNoTests\` would be meaningless (§6.4)`,
        ).toBeGreaterThan(0);

        const reportDir = await mkdtemp(path.join(tmpdir(), 'gco-worker-integration-'));
        try {
          const reportFile = path.join(reportDir, 'report.json');
          const result = await workerScript(scaffold, name, 'test:integration', [
            '--reporter=default',
            '--reporter=json',
            `--outputFile.json=${reportFile}`,
          ]);
          expect(
            result.exitCode,
            `worker ${name} test:integration failed:\n` +
              result.output.slice(-2500),
          ).toBe(0);
          // The worker bound to both D1s runs the generated D1 tests: every one passed, none skipped (§6.4).
          if (name === SHARED_D1_BINDINGS.worker) {
            const report = await readFile(reportFile, 'utf-8');
            for (const block of D1_TEST_BLOCKS) {
              const statuses = blockStatuses(report, block);
              expect(statuses, `worker ${name}: ${block}`).toStrictEqual({ passed: statuses['passed'] });
              expect(statuses['passed'], `worker ${name}: ${block} ran no test`).toBeGreaterThan(0);
            }
            // The "each once" title lists the migrations each database applied and the journal they went in, so
            // neither an empty list nor wrangler's default journal can pass.
            const titles = blockTests(report, 'D1 migrations integration').map((test) => test.title);
            for (const { database, file } of SHARED_D1_BINDINGS.migrations) {
              expect(
                titles.filter((title) => title.includes(`its own migrations (${file}) in __d1_migrations`)),
                `worker ${name}: database ${database} applied ${file} in __d1_migrations`,
              ).toHaveLength(1);
            }
          }
        } finally {
          await rm(reportDir, { recursive: true, force: true });
        }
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
            await mutations.mutateWorkerTestIntegration(copy, name);
            return runCommand('pnpm', ['run', 'test:integration'], {
              cwd: path.join(copy, workerDir(name)),
              timeout: 8 * 60_000,
            });
          },
          { label: `worker-${name}-testint-neg` },
        );
        expect(result.exitCode).not.toBe(0);
      },
      12 * 60_000,
    );

    // ── bundle-size:check ────────────────────────────────────────────────
    rows('bundle-size:check:positive').skipIf(gate.skip)(
      'bundle-size:check — passes; reported size > 0 [positive]',
      async () => {
        const result = await workerScript(
          getScaffold(),
          name,
          'bundle-size:check',
        );
        expect(
          result.exitCode,
          `worker ${name} bundle-size:check failed:\n` +
            result.output.slice(-2000),
        ).toBe(0);
        // §6.4 no-op proof — a reported size of 0 means nothing was measured.
        expect(
          parseBundleSizeKb(result),
          `worker ${name} bundle-size:check reported a 0 KB bundle — no-op`,
        ).toBeGreaterThan(0);
      },
      10 * 60_000,
    );

    rows('bundle-size:check:negative').skipIf(gate.skip)(
      'bundle-size:check — fails when the bundle exceeds MAX [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateWorkerBundleBloat(copy, name);
            return runCommand('pnpm', ['run', 'bundle-size:check'], {
              cwd: path.join(copy, workerDir(name)),
              timeout: 8 * 60_000,
            });
          },
          { label: `worker-${name}-bundle-neg` },
        );
        expect(
          result.exitCode,
          `worker ${name} bundle-size:check must FAIL past MAX_BUNDLE_SIZE_KB`,
        ).not.toBe(0);
      },
      12 * 60_000,
    );

    // Every row `RUN_ROWS.worker` declares has now been registered or skipped by
    // key. Throws here — at collection — if the table names a row this file
    // does not, because the scenario→check matrix derives worker's checks from
    // that table and a stale entry would declare coverage nothing runs.
    rows.assertComplete();
  });
}

describe('run — worker checks per-instance (full-multi-stack, §6.7) [run]', () => {
  let scaffold: GeneratedScaffold;
  beforeAll(async () => {
    if (gate.skip) return;
    const shared = await loadSharedScaffolds();
    scaffold = shared.fullMultiStack;
    for (const { name, localized } of familyInstances(getScenario('full-multi-stack'), 'worker')) {
      if (localized) await requireLocalizedWorker(scaffold.projectDir, name);
    }
  });
  // §6.7 — both workers in full-multi-stack are asserted, each with the battery
  // and flag of its shape (see the header). The shared scaffold is installed
  // once by globalSetup and read-only across files.
  for (const instance of familyInstances(getScenario('full-multi-stack'), 'worker')) {
    workerChecks(() => scaffold, instance);
  }
});

describe('run — a Tier 0 worker builds without the FormatJS classes (single-worker, maxTier 0) [run]', () => {
  const NAME = 'api';
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    // Its own scaffold: the language set is the spec's, and narrowing a built scaffold's leaves catalogs no
    // component ships, which `gco-i18n check` refuses.
    scaffold = await generateViaCreate(withLocalizedWorker(getScenario('single-worker'), NAME), {
      generateLockfile: true,
      i18n: { defaultLocale: 'en', maxTier: 0 },
    });
    await requireLocalizedWorker(scaffold.projectDir, NAME);
    const install = await runCommand('pnpm', ['install', '--frozen-lockfile'], {
      cwd: scaffold.projectDir,
      timeout: 20 * 60_000,
    });
    if (install.exitCode !== 0) {
      throw new Error(`Tier 0 worker scaffold install failed:\n${install.output.slice(-3000)}`);
    }
    // The pseudo-filled fixture: whatever this scaffold's set leaves untranslated is filled, since a tree short of
    // a key fails its build closed.
    const fill = await pseudoFill(scaffold.projectDir, scaffold.scenarioDir);
    console.log(`[run-worker-checks] Tier 0 pseudo-filled: ${fill.calls} fake calls, ${fill.written} catalogs written`);
  }, 30 * 60_000);

  afterAll(async () => {
    if (!gate.skip && scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(gate.skip)(
    `build — the synced module names the lean entry and the metafile holds no formatter package [positive] (${gate.reason})`,
    async () => {
      const result = await workerScript(scaffold, NAME, 'build');
      expect(result.exitCode, `Tier 0 worker build failed:\n` + result.output.slice(-2000)).toBe(0);
      // No Tier 0 language loads format data in workerd, so `gco-i18n sync` names the entry without the classes,
      // and the gate read that module: the class rule was on for this build.
      expect(
        await readFile(path.join(scaffold.projectDir, workerDir(NAME), 'src/i18n/catalog.ts'), 'utf-8'),
      ).toContain("from '@galanov-and-co/i18n/workers/lean';");
      expect(result.output).toContain(NAMES_LEAN_ENTRY);
      expect(result.output).toContain(', 0 refused');
      // §6.4 no-op proof — the metafile is this build's and the script is built from the lean entry.
      const inputs = await bundleInputs(scaffold.projectDir, NAME);
      expect(inputs.filter((input) => input.endsWith('/dist/workers/lean.js'))).toHaveLength(1);
      expect(
        inputs.filter((input) => input.includes('/@formatjs/')),
        'a Tier 0 worker script is built from a FormatJS package',
      ).toEqual([]);
    },
    10 * 60_000,
  );

  it.skipIf(gate.skip)(
    'build — fails on catalogFor imported from the full entry, naming each FormatJS class [negative bundle-input]',
    async () => {
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateWorkerCatalogForEntry(copy, NAME, '@galanov-and-co/i18n/workers');
          return runCommand('pnpm', ['run', 'build'], {
            cwd: path.join(copy, workerDir(NAME)),
            timeout: 8 * 60_000,
          });
        },
        { label: 'worker-tier0-full-entry-neg' },
      );
      expect(
        result.exitCode,
        `a Tier 0 worker build must FAIL on the full entry:\n` + result.output.slice(-2000),
      ).not.toBe(0);
      expect(result.output).toContain(NAMES_LEAN_ENTRY);
      const refused = result.output
        .split('\n')
        .filter((line) => line.includes('is a FormatJS class, and no language this Worker ships loads format data'));
      for (const formatter of FORMATJS_CLASS_PACKAGES) {
        expect(
          refused.filter((line) => line.includes(`/${formatter}/`)),
          `the gate named no input of ${formatter}:\n` + result.output.slice(-2000),
        ).not.toEqual([]);
      }
    },
    12 * 60_000,
  );
});
