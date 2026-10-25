/**
 * The environment every acceptance `docker compose` call that builds an image adds to its process.
 *
 * TEMPORARY (gco-devkit#1100): on a Compose release line that lacks docker/compose#14325 (5.6.x,
 * 2.38.x) it carries `BUILDX_BAKE_ENTITLEMENTS_FS=0`, without which bake refuses the scaffold's
 * file-sourced npmrc build secret; on every other Compose it is empty. Remove it once a Compose release
 * carrying #14325 ships. The version check is start-stack's own, imported from source so the
 * harness and `pnpm stack:up` cannot disagree on which versions need it.
 *
 * A leaf module: it imports nothing from the harness barrel.
 */

import {
  bakeWorkaroundEnv,
  readComposeShortVersion,
} from '../../../start-stack/src/compose-bake-workaround.js';

let cached: Readonly<Record<string, string>> | undefined;

/** Read once per process: `docker compose version` is the same for every call in a run. */
export function composeBuildEnv(): Readonly<Record<string, string>> {
  cached ??= bakeWorkaroundEnv(readComposeShortVersion());
  return cached;
}
