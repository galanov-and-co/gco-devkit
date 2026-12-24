/**
 * The environment every acceptance `docker compose` call that builds an image adds to its process.
 *
 * TEMPORARY (gco-devkit#1100, retired by gco-devkit#1109): on a Compose that lacks
 * docker/compose#14325 (older than 5.7.0, provisionally) it carries `BUILDX_BAKE_ENTITLEMENTS_FS=0`,
 * without which bake under Buildx >= 0.37.2 refuses the scaffold's file-sourced npmrc build secret; on
 * every other Compose it is empty. Remove it once a Compose release carrying #14325 ships. The version check is start-stack's own, imported from source so the
 * harness and `pnpm stack:up` cannot disagree on which versions need it.
 *
 * It also maps `NPMRC_PATH` from `NPM_CONFIG_USERCONFIG` ({@link npmrcEnv}), as gco-e2e-ci.yml does for
 * `pnpm stack:up`: the scaffold's compose mounts `${NPMRC_PATH:-${HOME}/.npmrc}` as every pnpm-installing image's
 * npmrc secret, and on CI the credential is the `$RUNNER_TEMP` file `NPM_CONFIG_USERCONFIG` names, never
 * `$HOME/.npmrc` (the fleet scrubs `/root/.npmrc`).
 *
 * It also holds the two halves of an image file's turn on the Docker engine
 * ({@link takeImageFileTurn}):
 * - {@link reserveImageFile} takes the turn, waiting for another run's image file if it must. Every
 *   image file calls it in a `beforeAll` of its own with {@link IMAGE_FILE_HOOK_TIMEOUT_MS}, so the
 *   wait has a budget of its own and never eats a build's or a test's timeout.
 * - {@link composeBuildEnv} is the backstop at the call that builds: it never waits. While the
 *   process holds the turn it takes none; without a turn it takes one if the engine is free, and
 *   throws at once if not. It is async so no caller can skip it.
 *
 * A leaf module: it imports nothing from the harness barrel.
 */

import {
  bakeWorkaroundEnv,
  readComposeShortVersion,
} from '../../../start-stack/src/compose-bake-workaround.js';
import {
  BUILDX_BUILDER_ENV,
  E2E_IMAGE_FILE_NEED_GB,
  IMAGE_FILE_HOOK_TIMEOUT_MS,
  heldTurn,
  takeImageFileTurn,
} from './build-cache.js';

export { E2E_IMAGE_FILE_NEED_GB, IMAGE_FILE_HOOK_TIMEOUT_MS };

/**
 * Take this file's turn on the Docker engine for its image builds: call it in a `beforeAll` with
 * {@link IMAGE_FILE_HOOK_TIMEOUT_MS}, before every hook that builds. The turn lasts until the file
 * ends (`setup.ts` prunes and stops the builder, and releases the turn).
 *
 * `needGb` is the free Docker disk this file's builds take, measured for the file; without it the
 * turn asks for the default (`IMAGE_FILE_NEED_GB`, 30 GB). The e2e file passes {@link E2E_IMAGE_FILE_NEED_GB}.
 */
export async function reserveImageFile(opts: { readonly needGb?: number } = {}): Promise<void> {
  const builder = process.env[BUILDX_BUILDER_ENV];
  if (builder === undefined || heldTurn() === builder) return;
  if (opts.needGb === undefined) await takeImageFileTurn(builder);
  else await takeImageFileTurn(builder, { needGb: opts.needGb });
}

/**
 * Asks `docker compose version` on every call rather than keep it: a few dozen milliseconds beside
 * a build that takes minutes.
 */
export async function composeBuildEnv(): Promise<Record<string, string>> {
  const builder = process.env[BUILDX_BUILDER_ENV];
  if (builder !== undefined && heldTurn() !== builder) {
    await takeImageFileTurn(builder, { wait: false });
  }
  return { ...bakeWorkaroundEnv(readComposeShortVersion()), ...npmrcEnv() };
}

/**
 * `NPMRC_PATH` for the scaffold's npmrc build secret: the file `NPM_CONFIG_USERCONFIG` names, when it is set and
 * `NPMRC_PATH` is not. Empty otherwise, so a developer's machine keeps the compose file's `$HOME/.npmrc` fallback.
 */
export function npmrcEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const userconfig = env['NPM_CONFIG_USERCONFIG'];
  if (env['NPMRC_PATH'] || !userconfig) return {};
  return { NPMRC_PATH: userconfig };
}
