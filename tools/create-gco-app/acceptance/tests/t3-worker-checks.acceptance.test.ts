/**
 * T3 — worker checks (execution plan §6.2, §6.3 worker rows, §6.4).
 *
 * Covers every §6.3 worker row, three-phase, against an installed scaffold:
 *
 *  | check                  | positive + no-op proof          | negative          |
 *  |------------------------|---------------------------------|-------------------|
 *  | build (wrangler)       | `dist/index.js` exists          | breaking import   |
 *  | format:check           | runs                            | mis-indented file |
 *  | lint:code              | runs; files-linted > 0          | no-debugger rule  |
 *  | openapi:codegen:check  | generated dir non-empty         | edit generated    |
 *  | test:unit (+coverage)  | tests > 0                       | failing test;     |
 *  |                        |                                 | coverage-drop     |
 *  | test:integration       | ≥1 integration test EXISTS      | failing test      |
 *  | bundle-size:check      | reported size > 0               | bloat past MAX    |
 *  | compliance:licenses    | packages-scanned > 0            | a GPL dependency  |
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
 *  - compliance:licenses parses the scanned-package count.
 *
 * §6.7 — `multi-worker` asserts PER-INSTANCE: both `api` and `edge` workers
 * run their own checks.
 */

import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  countFilesRecursive,
  countEslintFiles,
  countLicensesScanned,
  countTotalTests,
  generateViaCreate,
  getScenario,
  mutations,
  parseBundleSizeKb,
  requireTier,
  runCommand,
  Tier,
  withMutatedCopy,
  workerDir,
  type GeneratedScaffold,
} from '../harness/index.js';

const gate = requireTier(Tier.T3);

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
 * `src/generated` independently (only the surface-owner worker is codegen-
 * orchestrated by the root `openapi:codegen`). Throws on failure.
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

/** Install a generated scaffold; throws on a non-zero install. */
async function install(scaffold: GeneratedScaffold): Promise<void> {
  const result = await runCommand('pnpm', ['install', '--frozen-lockfile'], {
    cwd: scaffold.projectDir,
    timeout: 12 * 60_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `worker-checks install failed (exit ${result.exitCode}):\n` +
        result.output,
    );
  }
}

/**
 * Run the full worker check matrix against ONE worker instance of a scaffold.
 * `multi-worker` registers this twice (per §6.7 per-instance assertion).
 */
function workerChecks(
  getScaffold: () => GeneratedScaffold,
  name: string,
): void {
  describe(`worker "${name}"`, () => {
    // ── build (wrangler dry-run) ─────────────────────────────────────────
    it.skipIf(gate.skip)(
      `build — produces dist/index.js [Phase 2] (${gate.reason})`,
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
      },
      10 * 60_000,
    );

    it.skipIf(gate.skip)('build — fails on a breaking import [Phase 3]', async () => {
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
        { label: `worker-${name}-build-neg`, excludeNodeModules: false },
      );
      expect(
        result.exitCode,
        `worker ${name} build must FAIL on a build-breaking import`,
      ).not.toBe(0);
    }, 12 * 60_000);

    // ── format:check ─────────────────────────────────────────────────────
    it.skipIf(gate.skip)('format:check — passes on a clean scaffold [Phase 2]', async () => {
      const result = await workerScript(getScaffold(), name, 'format:check');
      expect(
        result.exitCode,
        `worker ${name} format:check failed:\n` + result.output.slice(-1500),
      ).toBe(0);
    }, 8 * 60_000);

    it.skipIf(gate.skip)('format:check — fails on a mis-indented file [Phase 3]', async () => {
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
        { label: `worker-${name}-format-neg`, excludeNodeModules: false },
      );
      expect(result.exitCode).not.toBe(0);
    }, 10 * 60_000);

    // ── lint:code ────────────────────────────────────────────────────────
    it.skipIf(gate.skip)(
      'lint:code — passes; files-linted > 0 [Phase 2]',
      async () => {
        const scaffold = getScaffold();
        // The scaffold's `lint:code` is `eslint . --fix`; for the no-op proof
        // run eslint with --fix-dry-run (the scaffold script is `eslint . --fix`) +
        // a JSON formatter to count linted files without mutating the scaffold.
        const result = await runCommand(
          'pnpm',
          ['exec', 'eslint', '.', '--fix-dry-run', '--format', 'json'],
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

    it.skipIf(gate.skip)('lint:code — fails on a rule violation [Phase 3]', async () => {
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
        { label: `worker-${name}-lint-neg`, excludeNodeModules: false },
      );
      expect(
        result.exitCode,
        `worker ${name} lint:code must FAIL on a no-debugger violation`,
      ).not.toBe(0);
    }, 10 * 60_000);

    // ── openapi:codegen:check ────────────────────────────────────────────
    it.skipIf(gate.skip)(
      'openapi:codegen:check — passes with non-empty generated dir [Phase 2]',
      async () => {
        const scaffold = getScaffold();
        // §6.4 codegen no-op rule — populate this worker's `src/generated`
        // first via the WORKER's OWN `openapi:codegen` (per-worker — each
        // worker shares the `edge.yaml` surface but generates independently);
        // an empty-vs-empty drift check is a false pass.
        await populateWorkerGenerated(scaffold, name);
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

    it.skipIf(gate.skip)(
      'openapi:codegen:check — fails when a generated file is edited [Phase 3]',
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
          { label: `worker-${name}-codegen-neg`, excludeNodeModules: false },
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
    it.skipIf(gate.skip)(
      'test:unit — passes; numTotalTests > 0 [Phase 2]',
      async () => {
        const scaffold = getScaffold();
        // Run vitest with a JSON reporter to count tests for the §6.4 proof.
        const result = await runCommand(
          'pnpm',
          [
            'exec',
            'vitest',
            'run',
            '--config',
            'vitest.unit.config.ts',
            '--coverage',
            '--reporter=json',
          ],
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

    it.skipIf(gate.skip)('test:unit — fails on a failing test [Phase 3]', async () => {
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
        { label: `worker-${name}-testunit-neg`, excludeNodeModules: false },
      );
      expect(result.exitCode).not.toBe(0);
    }, 12 * 60_000);

    it.skipIf(gate.skip)(
      'test:unit — fails on a coverage-drop fixture [Phase 3 coverage-drop]',
      async () => {
        const scaffold = getScaffold();
        // The worker vitest config enforces a 90% istanbul threshold. An
        // uncovered exported module drops coverage below it.
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateWorkerCoverageDrop(copy, name);
            return runCommand('pnpm', ['run', 'test:unit'], {
              cwd: path.join(copy, workerDir(name)),
              timeout: 8 * 60_000,
            });
          },
          { label: `worker-${name}-cov-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `worker ${name} test:unit must FAIL when an uncovered module drops ` +
            `coverage below the 90% gate:\n` + result.output.slice(-2000),
        ).not.toBe(0);
        expect(
          /coverage|threshold/i.test(result.output),
          `the failure must be a COVERAGE-threshold failure`,
        ).toBe(true);
      },
      12 * 60_000,
    );

    // ── test:integration ─────────────────────────────────────────────────
    it.skipIf(gate.skip)(
      'test:integration — ≥1 integration test exists and passes [Phase 2]',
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

        const result = await workerScript(scaffold, name, 'test:integration');
        expect(
          result.exitCode,
          `worker ${name} test:integration failed:\n` +
            result.output.slice(-2500),
        ).toBe(0);
      },
      10 * 60_000,
    );

    it.skipIf(gate.skip)(
      'test:integration — fails on a failing integration test [Phase 3]',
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
          { label: `worker-${name}-testint-neg`, excludeNodeModules: false },
        );
        expect(result.exitCode).not.toBe(0);
      },
      12 * 60_000,
    );

    // ── bundle-size:check ────────────────────────────────────────────────
    it.skipIf(gate.skip)(
      'bundle-size:check — passes; reported size > 0 [Phase 2]',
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

    it.skipIf(gate.skip)(
      'bundle-size:check — fails when the bundle exceeds MAX [Phase 3]',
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
          { label: `worker-${name}-bundle-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `worker ${name} bundle-size:check must FAIL past MAX_BUNDLE_SIZE_KB`,
        ).not.toBe(0);
      },
      12 * 60_000,
    );

    // ── compliance:licenses ──────────────────────────────────────────────
    it.skipIf(gate.skip)(
      'compliance:licenses — passes; packages-scanned > 0 [Phase 2]',
      async () => {
        const result = await workerScript(
          getScaffold(),
          name,
          'compliance:licenses',
        );
        expect(
          result.exitCode,
          `worker ${name} compliance:licenses failed:\n` +
            result.output.slice(-2000),
        ).toBe(0);
        expect(
          countLicensesScanned(result),
          `worker ${name} compliance:licenses scanned 0 packages — no-op`,
        ).toBeGreaterThan(0);
      },
      10 * 60_000,
    );

    it.skipIf(gate.skip)(
      'compliance:licenses — fails on a GPL dependency [Phase 3]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateGplDependency(copy, workerDir(name));
            return runCommand('pnpm', ['run', 'compliance:licenses'], {
              cwd: path.join(copy, workerDir(name)),
              timeout: 6 * 60_000,
            });
          },
          { label: `worker-${name}-gpl-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `worker ${name} compliance:licenses must FAIL on a GPL dependency`,
        ).not.toBe(0);
      },
      10 * 60_000,
    );
  });
}

describe('T3 — worker checks (single-worker) [T3]', () => {
  let scaffold: GeneratedScaffold;
  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario('single-worker'), {
      generateLockfile: true,
    });
    await install(scaffold);
  }, 20 * 60_000);
  afterAll(async () => {
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });
  workerChecks(() => scaffold, 'api');
});

describe('T3 — worker checks per-instance (multi-worker, §6.7) [T3]', () => {
  let scaffold: GeneratedScaffold;
  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = await generateViaCreate(getScenario('multi-worker'), {
      generateLockfile: true,
    });
    await install(scaffold);
  }, 20 * 60_000);
  afterAll(async () => {
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });
  // §6.7 — assert PER-INSTANCE: each of the two workers runs its own checks.
  workerChecks(() => scaffold, 'api');
  workerChecks(() => scaffold, 'edge');
});
