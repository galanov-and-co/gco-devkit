/**
 * T3 — frontend checks (execution plan §6.2, §6.3 frontend rows, §6.4).
 *
 * Covers every §6.3 frontend row, three-phase, against an installed scaffold:
 *
 *  | check                     | positive + no-op proof       | negative          |
 *  |---------------------------|------------------------------|-------------------|
 *  | build (astro)             | `dist/` non-empty            | breaking import   |
 *  | format:check              | runs                         | mis-indented file |
 *  | lint:css                  | runs; files-linted > 0       | stylelint rule    |
 *  | lint:code                 | runs; files-linted > 0       | no-debugger rule  |
 *  | lint:astro                | runs                         | astro type error  |
 *  | test:unit (+coverage)     | tests > 0                    | failing test;     |
 *  |                           |                              | coverage-drop     |
 *  | test:integration          | tests > 0                    | failing test      |
 *  | a11y                      | runs vs dist/                | `<img>` no alt    |
 *  | seo:check                 | runs                         | break a <title>   |
 *  | performance:build:budgets | runs vs dist/                | bloat a bundle    |
 *  | performance:lighthouse    | runs — POSITIVE+NO-OP ONLY   | (no clean neg)    |
 *  | compliance:licenses       | packages-scanned > 0         | a GPL dependency  |
 *
 * §6.3 flags `performance:lighthouse` as positive+no-op only (threshold /
 * environment sensitive) — no Phase-3 mutation. `vrt:check` runs in the pinned
 * Playwright Docker image and needs baseline snapshots a fresh scaffold lacks;
 * it is covered as a positive-only "the pinned container runs" probe.
 *
 * §6.4 NO-OP RULES:
 *  - lint:css / lint:code run with a JSON formatter → files-linted > 0.
 *  - test:unit / test:integration parse the vitest JSON reporter → tests > 0.
 *  - build asserts `dist/` is non-empty.
 *  - compliance:licenses parses the scanned-package count.
 *
 * §6.7 — `multi-frontend` asserts PER-INSTANCE: both `main` and `admin`
 * frontends run their own checks.
 */

import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  countEslintFiles,
  countFilesRecursive,
  countLicensesScanned,
  countStylelintFiles,
  countTotalTests,
  DEVKIT_ROOT,
  frontendDir,
  loadSharedScaffolds,
  mutations,
  requireCapabilities,
  requireTier,
  runCommand,
  Tier,
  withMutatedCopy,
  type GeneratedScaffold,
} from '../harness/index.js';

/**
 * The acceptance harness links the current devkit checkout into each scaffold
 * via pnpm `link:` overrides, which materialize as ABSOLUTE symlinks to
 * `DEVKIT_ROOT` inside the scaffold's `node_modules` (e.g.
 * `node_modules/@galanov-and-co/config-playwright` → `DEVKIT_ROOT/configs/
 * playwright`). The mount in the scaffold's `vrt:check` script is the
 * scaffold root only, so those external symlinks dangle inside the
 * `vrt-runner` container. Pass an extra `-v` bind mount via
 * `VRT_DOCKER_EXTRA_ARGS` (a shell variable interpolated by the script) so
 * the symlink targets resolve to the same absolute path inside the
 * container as on the host. Real users do NOT need this — their installs
 * come from npm.pkg.github.com (no external symlinks).
 */
const VRT_DOCKER_EXTRA_ARGS = `-v ${DEVKIT_ROOT}:${DEVKIT_ROOT}:ro`;

const gate = requireTier(Tier.T3);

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

/**
 * Kill any process bound to the a11y preview port (4321). The scaffolded
 * a11y script's own cleanup uses `pkill -f "astro preview"`, which does NOT
 * match the actual `node …/astro.mjs preview` command line, so a preview
 * spawned by a prior a11y invocation can survive into the next one. The next
 * a11y invocation then sees "Server already running on port 4321", uses that
 * external server, and runs against STALE content (a Phase-3 negative against
 * a mutated copy then silently passes because the existing server still
 * serves the unmutated original — a §6.4 false-positive).
 *
 * Killing by port (`lsof -ti :4321`) is reliable across the various
 * astro-preview process shapes (pnpm wrapper, node, serve, …) and idempotent
 * (a no-match `kill` is a no-op).
 */
async function killPort4321(): Promise<void> {
  await runCommand('sh', ['-c', 'lsof -ti :4321 | xargs -r kill -9 2>/dev/null || true'], {
    cwd: '/tmp',
    timeout: 10_000,
  });
}

/**
 * Run the full frontend check matrix against ONE frontend instance.
 * `full-multi-stack` registers this twice (§6.7 per-instance assertion).
 */
function frontendChecks(
  getScaffold: () => GeneratedScaffold,
  name: string,
): void {
  describe(`frontend "${name}"`, () => {
    const feDir = (scaffold: GeneratedScaffold) =>
      path.join(scaffold.projectDir, frontendDir(name));

    /** Build the frontend once — many checks (a11y, seo, budgets) need dist/. */
    const ensureBuilt = async (scaffold: GeneratedScaffold): Promise<void> => {
      const result = await feScript(scaffold, name, 'build', [], 8 * 60_000);
      if (result.exitCode !== 0) {
        throw new Error(
          `frontend ${name} build (prerequisite) failed:\n` +
            result.output.slice(-2500),
        );
      }
    };

    // ── build (astro) ────────────────────────────────────────────────────
    it.skipIf(gate.skip)(
      `build — produces a non-empty dist/ [Phase 2] (${gate.reason})`,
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
      },
      10 * 60_000,
    );

    it.skipIf(gate.skip)('build — fails on a breaking import [Phase 3]', async () => {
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

    // ── format:check ─────────────────────────────────────────────────────
    it.skipIf(gate.skip)('format:check — passes on a clean scaffold [Phase 2]', async () => {
      const result = await feScript(getScaffold(), name, 'format:check');
      expect(
        result.exitCode,
        `frontend ${name} format:check failed:\n` + result.output.slice(-2000),
      ).toBe(0);
    }, 8 * 60_000);

    it.skipIf(gate.skip)('format:check — fails on a mis-indented file [Phase 3]', async () => {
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
    it.skipIf(gate.skip)(
      'lint:css — passes; files-linted > 0 [Phase 2]',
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

    it.skipIf(gate.skip)('lint:css — fails on a stylelint rule violation [Phase 3]', async () => {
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
    it.skipIf(gate.skip)(
      'lint:code — passes; files-linted > 0 [Phase 2]',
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

    it.skipIf(gate.skip)('lint:code — fails on a rule violation [Phase 3]', async () => {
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
    it.skipIf(gate.skip)('lint:astro — passes on a clean scaffold [Phase 2]', async () => {
      const result = await feScript(getScaffold(), name, 'lint:astro');
      expect(
        result.exitCode,
        `frontend ${name} lint:astro failed:\n` + result.output.slice(-2000),
      ).toBe(0);
    }, 8 * 60_000);

    it.skipIf(gate.skip)('lint:astro — fails on an astro type error [Phase 3]', async () => {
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

    // ── test:unit (+coverage) ────────────────────────────────────────────
    it.skipIf(gate.skip)(
      'test:unit — passes; numTotalTests > 0 [Phase 2]',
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

    it.skipIf(gate.skip)('test:unit — fails on a failing test [Phase 3]', async () => {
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

    it.skipIf(gate.skip)(
      'test:unit — fails on a coverage-drop fixture [Phase 3 coverage-drop]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateFrontendCoverageDrop(copy, name);
            return runCommand('pnpm', ['run', 'test:unit'], {
              cwd: path.join(copy, frontendDir(name)),
              timeout: 8 * 60_000,
            });
          },
          { label: `fe-${name}-cov-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `frontend ${name} test:unit must FAIL when an uncovered module ` +
            `drops coverage below the 90% gate:\n` + result.output.slice(-2000),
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
      'test:integration — passes; numTotalTests > 0 [Phase 2]',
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

    it.skipIf(gate.skip)(
      'test:integration — fails on a failing integration test [Phase 3]',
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
    it.skipIf(gate.skip)('a11y — passes against the built dist/ [Phase 2]', async () => {
      const scaffold = getScaffold();
      await ensureBuilt(scaffold);
      // Guard against a leaked preview server from a prior a11y run (e.g.
      // the other frontend instance's Phase 2). See `killPort4321` rationale.
      await killPort4321();
      const result = await feScript(scaffold, name, 'a11y', [], 10 * 60_000);
      // Always tear down after — the scaffold script's own cleanup misses the
      // child process so the server can survive the script's exit.
      await killPort4321();
      expect(
        result.exitCode,
        `frontend ${name} a11y failed:\n` + result.output.slice(-2500),
      ).toBe(0);
      expect(
        /accessib|axe|a11y/i.test(result.output),
        `frontend ${name} a11y produced no output — possible no-op`,
      ).toBe(true);
    }, 14 * 60_000);

    it.skipIf(gate.skip)(
      'a11y — fails on an <img> without alt [Phase 3]',
      async () => {
        const scaffold = getScaffold();
        await killPort4321();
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
            return runCommand('pnpm', ['run', 'a11y'], {
              cwd: path.join(copy, frontendDir(name)),
              timeout: 10 * 60_000,
            });
          },
          { label: `fe-${name}-a11y-neg`, excludeNodeModules: false },
        );
        await killPort4321();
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

    // ── seo:check ────────────────────────────────────────────────────────
    it.skipIf(gate.skip)('seo:check — passes against the built dist/ [Phase 2]', async () => {
      const scaffold = getScaffold();
      await ensureBuilt(scaffold);
      const result = await feScript(scaffold, name, 'seo:check');
      expect(
        result.exitCode,
        `frontend ${name} seo:check failed:\n` + result.output.slice(-2500),
      ).toBe(0);
    }, 10 * 60_000);

    it.skipIf(gate.skip)('seo:check — fails on a broken <title> [Phase 3]', async () => {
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

    // ── performance:build:budgets ────────────────────────────────────────
    it.skipIf(gate.skip)(
      'performance:build:budgets — passes against the built dist/ [Phase 2]',
      async () => {
        const scaffold = getScaffold();
        await ensureBuilt(scaffold);
        const result = await feScript(
          scaffold,
          name,
          'performance:build:budgets',
        );
        expect(
          result.exitCode,
          `frontend ${name} performance:build:budgets failed:\n` +
            result.output.slice(-2500),
        ).toBe(0);
      },
      10 * 60_000,
    );

    it.skipIf(gate.skip)(
      'performance:build:budgets — fails on a bloated bundle [Phase 3]',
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
            return runCommand('pnpm', ['run', 'performance:build:budgets'], {
              cwd: path.join(copy, frontendDir(name)),
              timeout: 6 * 60_000,
            });
          },
          { label: `fe-${name}-perf-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `frontend ${name} performance:build:budgets must FAIL on a bundle ` +
            `bloated past budget`,
        ).not.toBe(0);
      },
      16 * 60_000,
    );

    // ── vrt:check ────────────────────────────────────────────────────────
    // §6.3 row: positive (runs in pinned PW image via
    // `ghcr.io/galanov-and-co/vrt-runner`) + Phase-3 negative (change a
    // styled component). Gated on Capability.Docker.
    const vrtDocker = requireCapabilities('docker');
    const vrtSkip = gate.skip || vrtDocker.skip;
    const vrtReason = gate.skip ? gate.reason : vrtDocker.reason;

    /**
     * Bootstrap baselines via the scaffold's own `vrt:update` script (which
     * shells out to the published `ghcr.io/galanov-and-co/vrt-runner:v0`
     * image). Idempotent — a second `--update-snapshots` on already-matching
     * baselines is a no-op. Phase-2 and Phase-3 both call this so the order
     * they run in does not matter.
     */
    const vrtEnv = { VRT_DOCKER_EXTRA_ARGS };
    const ensureVrtBaselines = async (
      scaffold: GeneratedScaffold,
    ): Promise<void> => {
      await ensureBuilt(scaffold);
      const result = await feScript(
        scaffold,
        name,
        'vrt:update',
        [],
        16 * 60_000,
        vrtEnv,
      );
      if (result.exitCode !== 0) {
        throw new Error(
          `vrt:update bootstrap failed:\n` + result.output.slice(-2500),
        );
      }
    };

    it.skipIf(vrtSkip)(
      `vrt:check — passes against baseline-matching dist/ [Phase 2] (${vrtReason})`,
      async () => {
        const scaffold = getScaffold();
        await ensureVrtBaselines(scaffold);
        const result = await feScript(
          scaffold,
          name,
          'vrt:check',
          [],
          16 * 60_000,
          vrtEnv,
        );
        expect(
          result.exitCode,
          `frontend ${name} vrt:check failed on baseline-matching dist/:\n` +
            result.output.slice(-2500),
        ).toBe(0);
      },
      24 * 60_000,
    );

    it.skipIf(vrtSkip)(
      'vrt:check — fails on a styled-component change [Phase 3]',
      async () => {
        const scaffold = getScaffold();
        await ensureVrtBaselines(scaffold);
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
              env: vrtEnv,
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

    // ── performance:lighthouse — POSITIVE + NO-OP ONLY (§6.3) ─────────────
    it.skipIf(gate.skip)(
      'performance:lighthouse — runs [Phase 2, no-op only — §6.3 no clean negative]',
      async () => {
        const scaffold = getScaffold();
        await ensureBuilt(scaffold);
        const result = await feScript(
          scaffold,
          name,
          'performance:lighthouse',
          [],
          12 * 60_000,
        );
        // §6.3 flags performance:lighthouse as threshold/environment sensitive
        // with NO clean deterministic negative — assert only that lighthouse
        // RAN (did real work), not a specific exit code.
        expect(
          /lighthouse|lhci|lhr|category|score/i.test(result.output),
          `frontend ${name} performance:lighthouse produced no output — ` +
            `it may not have run:\n` + result.output.slice(-2000),
        ).toBe(true);
      },
      16 * 60_000,
    );

    // ── compliance:licenses ──────────────────────────────────────────────
    it.skipIf(gate.skip)(
      'compliance:licenses — passes; packages-scanned > 0 [Phase 2]',
      async () => {
        const result = await feScript(
          getScaffold(),
          name,
          'compliance:licenses',
        );
        expect(
          result.exitCode,
          `frontend ${name} compliance:licenses failed:\n` +
            result.output.slice(-2000),
        ).toBe(0);
        expect(
          countLicensesScanned(result),
          `frontend ${name} compliance:licenses scanned 0 packages — no-op`,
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
            await mutations.mutateGplDependency(copy, frontendDir(name));
            return runCommand('pnpm', ['run', 'compliance:licenses'], {
              cwd: path.join(copy, frontendDir(name)),
              timeout: 6 * 60_000,
            });
          },
          { label: `fe-${name}-gpl-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `frontend ${name} compliance:licenses must FAIL on a GPL dependency`,
        ).not.toBe(0);
      },
      10 * 60_000,
    );
  });
}

describe('T3 — frontend checks per-instance (full-multi-stack, §6.7) [T3]', () => {
  let scaffold: GeneratedScaffold;
  beforeAll(async () => {
    if (gate.skip) return;
    const shared = await loadSharedScaffolds();
    scaffold = shared.fullMultiStack;
    // Playwright browsers are installed into the scaffold's pnpm store, so they
    // persist across all frontends in the shared scaffold (one install covers
    // both `main` and `admin`).
    await installBrowsers(scaffold, 'main');
  }, 15 * 60_000);
  // §6.7 — both frontends in full-multi-stack run their own checks.
  frontendChecks(() => scaffold, 'main');
  frontendChecks(() => scaffold, 'admin');
});
