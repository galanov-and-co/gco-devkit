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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  IMAGE_FILE_HOOK_TIMEOUT_MS,
  frontendDir,
  loadSharedScaffolds,
  mutations,
  requireCapabilities,
  requireTier,
  reserveImageFile,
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
import {
  buildVrtRunnerImage,
  filesNotOwnedBy,
  frontendVrtImageRef,
  restoreVrtRunnerImages,
  VRT_IMAGE_FILE_NEED_GB,
} from '../harness/vrt-image.js';

/**
 * Every file the vrt runs leave under the frontend at `frontendAbsDir` belongs to
 * this process's uid (gco-devkit#1306): the scripts run the container as the
 * caller, so on a Linux host nothing comes back root-owned. Non-vacuous: the walk
 * must have reached `.vrt/`, which only the container writes, and, when
 * `baselinesWrittenHere` (the shared scaffold, where `vrt:update` wrote them, not
 * a host copy), the baseline PNGs. `node_modules` is the host install, not a
 * container write, and is skipped.
 */
async function expectOwnedByCaller(
  frontendAbsDir: string,
  label: string,
  baselinesWrittenHere: boolean,
): Promise<void> {
  const uid = process.getuid!();
  const owned = await filesNotOwnedBy(frontendAbsDir, uid);
  const vrt = await filesNotOwnedBy(path.join(frontendAbsDir, '.vrt'), uid);
  console.log(
    `[vrt] ${label}: ${owned.checked} entries (${owned.baselines} baselines, ${vrt.checked} under .vrt/) ` +
      `checked against uid ${uid}; ${owned.foreign.length} owned by another uid`,
  );
  if (baselinesWrittenHere) {
    expect(owned.baselines, `${label}: the walk reached no baseline PNG`).toBeGreaterThan(0);
  }
  expect(vrt.checked, `${label}: the walk found nothing under .vrt/`).toBeGreaterThan(0);
  expect(owned.foreign, `${label}: files the vrt run left owned by another uid`).toEqual([]);
}

/**
 * The container's pnpm ran Playwright with the pnpm baked into the image: the
 * list reporter's `Running N tests` line is in the output, and corepack's
 * download notice is not (gco-devkit#1306: a uid that cannot reach the image's
 * corepack cache downloads, or fails). The scaffold pins the image's pnpm
 * (`vrt-runner-alignment.test.ts`), so a download here is the image's defect.
 */
function expectRanBakedPnpm(output: string, label: string): void {
  expect(output, `${label}: no Playwright run in the output:\n${output.slice(-2500)}`).toMatch(
    /Running \d+ tests? using \d+ workers?/,
  );
  expect(output, `${label}: corepack downloaded a pnpm inside the container`).not.toContain(
    'Corepack is about to download',
  );
}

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
    const skip = vrtSkip;

    // This file's turn on the Docker engine: the rows build the vrt-runner image
    // (`harness/vrt-image.ts`), and one image file builds at a time. Its own hook
    // and timeout, so a wait for another run never counts against a row.
    beforeAll(async () => {
      if (!skip) await reserveImageFile({ needGb: VRT_IMAGE_FILE_NEED_GB });
    }, IMAGE_FILE_HOOK_TIMEOUT_MS);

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
     * Bootstrap baselines via the scaffold's own `vrt:update` script, which
     * runs `ghcr.io/galanov-and-co/vrt-runner:vX.Y.Z` — built first from this
     * checkout's `packages/vrt-runner` under that name (`harness/vrt-image.ts`),
     * so the rows test the image this checkout ships; the file's `afterAll` puts
     * the developer's tag back. Idempotent — a second `--update-snapshots` on already-matching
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
        const feAbsDir = path.join(getScaffold().projectDir, frontendDir(name));
        await buildVrtRunnerImage(await frontendVrtImageRef(feAbsDir, 'vrt:update'));
        await buildVrtRunnerImage(await frontendVrtImageRef(feAbsDir, 'vrt:check'));
        const result = await feScript(getScaffold(), name, {
          script: 'vrt:update',
          timeout: 16 * 60_000,
          env: await vrtEnv(),
        });
        if (result.exitCode !== 0) {
          throw new Error(
            `vrt:update bootstrap failed:\n` + result.output.slice(-2500),
          );
        }
        expectRanBakedPnpm(result.output, `frontend ${name} vrt:update`);
      })();
      return vrtBaselinesOnce;
    };

    if (runsVrtPositive) it.skipIf(vrtSkip)(
      `vrt:check — passes against baseline-matching dist/ [positive] (${vrtReason})`,
      async () => {
        const scaffold = getScaffold();
        await ensureVrtBaselines();
        const result = await feScript(scaffold, name, {
          script: 'vrt:check',
          timeout: 16 * 60_000,
          env: await vrtEnv(),
        });
        expect(
          result.exitCode,
          `frontend ${name} vrt:check failed on baseline-matching dist/:\n` +
            result.output.slice(-2500),
        ).toBe(0);
        expectRanBakedPnpm(result.output, `frontend ${name} vrt:check`);
        await expectOwnedByCaller(
          path.join(scaffold.projectDir, frontendDir(name)),
          `frontend ${name} after vrt:update and vrt:check`,
          true,
        );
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
            const checked = await runCommand('pnpm', ['run', 'vrt:check'], {
              cwd: path.join(copy, frontendDir(name)),
              timeout: 16 * 60_000,
              env: await vrtEnv(),
            });
            // The copy is what the suite later deletes; a root-owned `.vrt/` here
            // was the EACCES at its removal (gco-devkit#1306).
            expectRanBakedPnpm(checked.output, `frontend ${name} vrt:check on the mutated copy`);
            await expectOwnedByCaller(path.join(copy, frontendDir(name)), `frontend ${name} mutated copy`, false);
            return checked;
          },
          { label: `fe-${name}-vrt-neg` },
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

// The rows build the vrt-runner image under the tag the scripts run, which may be
// the developer's own; put it back (or remove it) whether the rows pass or fail.
// A no-op when no row built anything. It runs before setup.ts ends the file's
// engine turn, so no other run rebuilds the tag in between.
afterAll(() => restoreVrtRunnerImages(), 5 * 60_000);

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
