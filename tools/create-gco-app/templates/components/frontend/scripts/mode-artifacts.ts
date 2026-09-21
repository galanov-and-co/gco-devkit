/**
 * Build outputs that belong to one frontend mode and must not survive a switch
 * out of it.
 *
 * The one that bites is `.wrangler/deploy/config.json`. The Cloudflare adapter
 * writes it during an SSR build as a redirect to `dist/server/wrangler.json`.
 * A switch to static rebuilds `dist/` without that file, and `wrangler dev`
 * then refuses to start at all:
 *
 *   There is a deploy configuration at ".wrangler/deploy/config.json".
 *   But the redirected configuration path it points to,
 *   "dist/server/wrangler.json", does not exist.
 *
 * Nothing else notices. `astro build`, `astro preview` and `quality:local` all
 * stay green — static-mode preview serves assets and starts no Worker — and
 * `.wrangler/` is gitignored, so the stale file is not drift either. The
 * failure surfaces on the first `wrangler dev` or deploy after the switch.
 *
 * It lives in this module, and not in `switch-frontend-mode.ts`, because that
 * file imports `execa` for its dependency steps. `execa` is a dependency of the
 * GENERATED project, not of the scaffolder, so a unit test that imports the
 * switch script cannot run where the template's tests run.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Paths, relative to the frontend root, removed on every mode switch.
 *
 * Removed in BOTH directions on purpose. A switch invalidates the previous
 * build completely, so "after any switch there is no stale redirect" is an
 * invariant that holds without asking which mode is being left; the next build
 * writes a correct one if its mode needs it. Keying the removal on the target
 * mode would leave the static → SSR direction to be reasoned about separately,
 * and that is the kind of cell a fix forgets.
 */
export const MODE_BUILD_ARTIFACTS = ['.wrangler/deploy/config.json'] as const;

/**
 * Remove every {@link MODE_BUILD_ARTIFACTS} entry under `root`.
 *
 * Returns the paths it actually removed, so the caller can say what it did and
 * a test can assert a whole value rather than probing the filesystem for an
 * absence that was never a presence.
 */
export async function removeStaleModeArtifacts(root: string): Promise<string[]> {
  const removed: string[] = [];

  for (const relative of MODE_BUILD_ARTIFACTS) {
    try {
      await fs.unlink(path.join(root, relative));
      removed.push(relative);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  return removed;
}
