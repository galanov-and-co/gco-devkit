/**
 * The environment every acceptance `docker compose` call that builds an image adds to its process.
 *
 * TEMPORARY (gco-devkit#1100, retired by gco-devkit#1109): on a Compose that lacks
 * docker/compose#14325 (older than 5.7.0, provisionally) it carries `BUILDX_BAKE_ENTITLEMENTS_FS=0`,
 * without which bake under Buildx >= 0.37.2 refuses the scaffold's file-sourced npmrc build secret; on
 * every other Compose it is empty. Remove it once a Compose release carrying #14325 ships. The version check is start-stack's own, imported from source so the
 * harness and `pnpm stack:up` cannot disagree on which versions need it.
 *
 * It is also where every image build checks the Docker disk first ({@link reserveDiskForImageFile}):
 * the call that builds is the one place that knows a build is coming, in every file, a file split
 * into shared modules included. That is why it is async: a synchronous call cannot skip the check.
 *
 * A leaf module: it imports nothing from the harness barrel.
 */

import {
  bakeWorkaroundEnv,
  readComposeShortVersion,
} from '../../../start-stack/src/compose-bake-workaround.js';
import { BUILDX_BUILDER_ENV, reserveDiskForImageFile } from './build-cache.js';

/**
 * Asks `docker compose version` on every call: a few dozen milliseconds beside a build that takes
 * minutes, and no per-process state for a test to reset.
 */
export async function composeBuildEnv(): Promise<Record<string, string>> {
  const builder = process.env[BUILDX_BUILDER_ENV];
  if (builder !== undefined) await reserveDiskForImageFile(builder);
  return bakeWorkaroundEnv(readComposeShortVersion());
}
