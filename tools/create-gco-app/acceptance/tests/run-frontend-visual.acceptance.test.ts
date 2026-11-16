/**
 * run — frontend visual regression, `vrt:check` (execution plan §6.3 frontend
 * rows, §6.4).
 *
 *  | check     | positive + no-op proof           | negative                 |
 *  |-----------|----------------------------------|--------------------------|
 *  | vrt:check | passes against baselines it made | a styled-component change|
 *
 * The two rows are `RUN_ROWS.frontend` rows (`VISUAL_ROW_KEYS`), split out of
 * `run-frontend-checks` because they run in Docker (the pinned
 * `ghcr.io/galanov-and-co/vrt-runner` image) and are the slowest frontend rows,
 * so they run, and are timed, on their own. The describe titles are
 * `run-frontend-checks`' own, so a row's name does not depend on the file.
 *
 * §6.7 — the later instance (`admin`) runs no `vrt:check` row: the rows invoke
 * identical tooling over identically rendered sources (see
 * `run-frontend-checks`' header), so that signal comes from the first instance
 * only.
 */

import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  frontendDir,
  loadSharedScaffolds,
  mutations,
  requireCapabilities,
  requireTier,
  rowGate,
  runCommand,
  Tier,
  VISUAL_ROW_KEYS,
  withMutatedCopy,
  type GeneratedScaffold,
  type InstanceBattery,
} from '../harness/index.js';
import { feScript, frontendBuildOnce } from '../harness/frontend-build.js';
import { vrtDockerExtraArgs } from '../harness/vrt-mount.js';

const gate = requireTier(Tier.Run);

/**
 * Register the `vrt:check` rows of ONE frontend instance. Both keys are queried
 * first and unconditionally — `rows.runs` is what records a row as
 * registered-or-not, and `assertComplete()` requires every row in this file's
 * scope to have been asked about. An instance that runs neither registers no
 * `describe` at all, and never evaluates `requireCapabilities`, which THROWS at
 * collection when a DECLARED capability is missing: that would fail the file
 * over a check the instance does not run.
 */
function frontendVisual(
  getScaffold: () => GeneratedScaffold,
  name: string,
  battery: InstanceBattery,
): void {
  const rows = rowGate('frontend', it, { battery, only: VISUAL_ROW_KEYS });
  const runsVrtPositive = rows.runs('vrt:check:positive');
  const runsVrtNegative = rows.runs('vrt:check:negative');
  rows.assertComplete();
  if (!runsVrtPositive && !runsVrtNegative) return;

  describe(`frontend "${name}"`, () => {
    // §6.3 row: positive (runs in pinned PW image via
    // `ghcr.io/galanov-and-co/vrt-runner`) + negative (change a
    // styled component). Gated on Capability.Docker.
    const vrtDocker = requireCapabilities('docker');
    const vrtSkip = gate.skip || vrtDocker.skip;
    const vrtReason = gate.skip ? gate.reason : vrtDocker.reason;

    /** Build the frontend once (`harness/frontend-build.ts`); `ensureVrtBaselines` needs dist/. */
    const ensureBuilt = frontendBuildOnce(getScaffold, name);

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

    /** Memo for {@link ensureVrtBaselines}. Per instance, like `ensureBuilt`'s. */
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
     * Caches the rejection, for the reason spelled out on `frontendBuildOnce`.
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
  });
}

describe('run — frontend checks per-instance (full-multi-stack, §6.7) [run]', () => {
  let scaffold: GeneratedScaffold;
  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = (await loadSharedScaffolds()).fullMultiStack;
  });
  // §6.7 — the same two instances as `run-frontend-checks`, the second through
  // the reduced per-instance battery, which registers no `vrt:check` row.
  frontendVisual(() => scaffold, 'main', 'full');
  frontendVisual(() => scaffold, 'admin', 'per-instance');
});
