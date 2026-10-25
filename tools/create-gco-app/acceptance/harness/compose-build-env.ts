/**
 * The environment every acceptance `docker compose` call that builds an image adds to its process.
 *
 * TEMPORARY (gco-devkit#1100, retired by gco-devkit#1109): on a Compose that lacks
 * docker/compose#14325 (older than 5.7.0, provisionally) it carries `BUILDX_BAKE_ENTITLEMENTS_FS=0`,
 * without which bake under Buildx >= 0.37.2 refuses the scaffold's file-sourced npmrc build secret; on
 * every other Compose it is empty. Remove it once a Compose release carrying #14325 ships. The version check is start-stack's own, imported from source so the
 * harness and `pnpm stack:up` cannot disagree on which versions need it.
 *
 * A leaf module: it imports nothing from the harness barrel.
 */

import {
  bakeWorkaroundEnv,
  readComposeShortVersion,
} from '../../../start-stack/src/compose-bake-workaround.js';

/**
 * Asks `docker compose version` on every call: a few dozen milliseconds beside a build that takes
 * minutes, and no per-process state for a test to reset.
 */
export function composeBuildEnv(): Record<string, string> {
  return bakeWorkaroundEnv(readComposeShortVersion());
}
