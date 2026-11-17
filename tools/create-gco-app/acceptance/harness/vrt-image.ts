/**
 * The vrt-runner image a scaffold's `vrt:check` / `vrt:update` run, built from
 * this devkit checkout, and the ownership of what those runs write back.
 *
 * WHY BUILD IT. The scripts name the floating `ghcr.io/galanov-and-co/vrt-runner:v<N>`
 * and pass no `--pull`, so `docker run` uses that name when it is present locally.
 * Building `packages/vrt-runner` under the exact name the script runs makes the
 * suite test the image this checkout would release, not the last one published: a
 * Dockerfile change is proven before the release that ships it (gco-devkit#1306).
 * The name is read off the scaffold's own script, so the build can never land on a
 * tag the script does not run. On a laptop the local `:v<N>` stays at this build
 * until the next `docker pull`.
 *
 * WHY OWNERSHIP. The scripts run the container as the caller (`--user`); before
 * that, a Linux host got root-owned `.vrt/` and baselines it could not delete
 * (gco-devkit#1306). {@link filesNotOwnedBy} is what the visual rows assert with.
 */

import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { DEVKIT_ROOT } from './devkit-root.js';
import { runCommand } from './exec.js';

/** The runner image reference inside a `vrt:check` / `vrt:update` script body. */
const IMAGE_REF = /ghcr\.io\/galanov-and-co\/vrt-runner:v\d+(?:\.\d+){0,2}\b/;

/** The vrt-runner image a script runs. Throws when the script names none. */
export function vrtRunnerImageRef(script: string): string {
  const ref = IMAGE_REF.exec(script)?.[0];
  if (!ref) throw new Error(`no ghcr.io/galanov-and-co/vrt-runner:v<N> image in the script: ${script}`);
  return ref;
}

/** The image the `script` of the frontend at `frontendAbsDir` runs. */
export async function frontendVrtImageRef(frontendAbsDir: string, script = 'vrt:check'): Promise<string> {
  const pkg = JSON.parse(await readFile(path.join(frontendAbsDir, 'package.json'), 'utf-8')) as {
    scripts?: Record<string, unknown>;
  };
  const body = pkg.scripts?.[script];
  if (typeof body !== 'string') throw new Error(`${frontendAbsDir}/package.json has no ${script} script`);
  return vrtRunnerImageRef(body);
}

const builds = new Map<string, Promise<void>>();

/**
 * Build `packages/vrt-runner` for `linux/amd64` (the scripts' platform pin) under
 * `imageRef`, once per process and reference. Rejects with the build's tail on a
 * failure; the rejection is cached, since a broken Dockerfile fails identically.
 */
export function buildVrtRunnerImage(imageRef: string, devkitRoot: string = DEVKIT_ROOT): Promise<void> {
  let build = builds.get(imageRef);
  if (!build) {
    build = (async () => {
      const context = path.join(devkitRoot, 'packages', 'vrt-runner');
      const result = await runCommand(
        'docker',
        ['build', '--platform=linux/amd64', '-t', imageRef, context],
        { cwd: context, timeout: 15 * 60_000 },
      );
      if (result.exitCode !== 0) {
        throw new Error(`docker build of ${context} as ${imageRef} failed:\n${result.output.slice(-2500)}`);
      }
      console.log(`[vrt] built ${context} as ${imageRef}`);
    })();
    builds.set(imageRef, build);
  }
  return build;
}

/** {@link filesNotOwnedBy}'s result. */
export interface Ownership {
  /** Every entry walked: files, directories and symlinks. */
  readonly checked: number;
  /** Playwright baselines among them (`.png` in a `*-snapshots` directory), so a caller can prove the walk reached them. */
  readonly baselines: number;
  /** `<path relative to the root> uid=<n>` for every entry another uid owns. */
  readonly foreign: readonly string[];
}

/**
 * Walk `root` without following symlinks, skipping any directory named in `skip`,
 * and report every entry whose owner is not `uid`.
 */
export async function filesNotOwnedBy(
  root: string,
  uid: number,
  skip: readonly string[] = ['node_modules'],
): Promise<Ownership> {
  let checked = 0;
  let baselines = 0;
  const foreign: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && skip.includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const stat = await lstat(full);
      checked += 1;
      if (entry.isFile() && entry.name.endsWith('.png') && path.basename(dir).endsWith('-snapshots')) baselines += 1;
      if (stat.uid !== uid) foreign.push(`${path.relative(root, full)} uid=${stat.uid}`);
      if (entry.isDirectory()) await walk(full);
    }
  };
  await walk(root);
  return { checked, baselines, foreign };
}
