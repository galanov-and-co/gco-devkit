/**
 * The extra `docker run` mounts a scaffold's `vrt:check` / `vrt:update` need
 * for the `link:`ed devkit to resolve inside the vrt-runner container.
 *
 * WHY. The harness links this devkit checkout into each scaffold through pnpm
 * `link:` overrides, and pnpm writes those as RELATIVE symlinks. Their text
 * climbs from the link to the deepest directory the scaffold and the devkit
 * share, then down to the devkit. The vrt scripts bind-mount the project root
 * alone, at `/work`, and inside the container `..` clamps at `/`, so the link
 * resolves to the devkit path with the shared ancestor cut off. That is the
 * devkit's own path only when the shared ancestor is `/`. With the devkit at
 * `/private/tmp/…` and the scaffold under `/private/var/folders/…` they share
 * `/private`, the link lands on `/tmp/…` in the container, and a mount at the
 * devkit's own path leaves it dangling: `ERR_MODULE_NOT_FOUND` for
 * `@galanov-and-co/config-playwright` while Playwright loads the config.
 *
 * So the mount point is read off the link itself: its text resolved from where
 * the container sees it, less the package's path inside the devkit. The mount
 * at the devkit's own path stays, for any link that does land there. Real users
 * need none of this: their installs come from the registry, with no link into a
 * sibling checkout.
 */

import { readlink, realpath } from 'node:fs/promises';
import path from 'node:path';

import { DEVKIT_ROOT } from './devkit-root.js';

/** Where the scaffold's vrt scripts mount the project root in the container. */
export const VRT_CONTAINER_PROJECT_ROOT = '/work';

/** The `link:`ed package Playwright loads the vrt config through. */
export const VRT_LINKED_PACKAGE = '@galanov-and-co/config-playwright';

/**
 * Where the devkit has to be mounted in the container for a link with `linkText`,
 * found at `<project>/<linkParent>` and resolving on the host to `<devkit>/<packagePath>`,
 * to resolve. Pure: every path is POSIX and project- or devkit-relative.
 */
export function devkitMountPoint(linkParent: string, linkText: string, packagePath: string): string {
  if (path.posix.isAbsolute(linkText)) {
    throw new Error(`${VRT_LINKED_PACKAGE} is linked by the absolute path ${linkText}; expected a relative pnpm link`);
  }
  const target = path.posix.resolve(VRT_CONTAINER_PROJECT_ROOT, linkParent, linkText);
  const suffix = `/${packagePath}`;
  if (!target.endsWith(suffix)) {
    throw new Error(
      `${VRT_LINKED_PACKAGE}'s link ${linkText} resolves to ${target} in the container, ` +
        `which does not end in the package's devkit path ${packagePath}`,
    );
  }
  return target.slice(0, -suffix.length) || '/';
}

/**
 * `VRT_DOCKER_EXTRA_ARGS` for the frontend at `<projectDir>/<frontendRel>`: the
 * devkit mounted read-only at its own path, and also wherever the frontend's
 * `link:` to {@link VRT_LINKED_PACKAGE} lands in the container. A frontend whose
 * package is not a link into the devkit (vendored, or installed from the registry)
 * gets the first mount alone.
 *
 * Read it from the shared scaffold, not from a `withMutatedCopy` copy: the copy
 * keeps the link text, so the container resolves it the same way, while on the
 * host the copy's link may climb from a different depth and resolve elsewhere.
 */
export async function vrtDockerExtraArgs(
  projectDir: string,
  frontendRel: string,
  devkitRoot: string = DEVKIT_ROOT,
): Promise<string> {
  const mounts = [`-v ${devkitRoot}:${devkitRoot}:ro`];
  const linkParent = path.posix.join(frontendRel.split(path.sep).join('/'), 'node_modules', '@galanov-and-co');
  const link = path.join(projectDir, ...linkParent.split('/'), VRT_LINKED_PACKAGE.split('/')[1]!);
  let linkText: string;
  try {
    linkText = await readlink(link);
  } catch (err) {
    // EINVAL: a real directory, not a link. ENOENT: the frontend does not install it.
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EINVAL' || code === 'ENOENT') return mounts.join(' ');
    throw err;
  }
  const packagePath = path.relative(await realpath(devkitRoot), await realpath(link));
  if (packagePath.startsWith('..') || path.isAbsolute(packagePath)) return mounts.join(' ');
  const mountPoint = devkitMountPoint(linkParent, linkText, packagePath.split(path.sep).join('/'));
  if (mountPoint !== devkitRoot) mounts.push(`-v ${devkitRoot}:${mountPoint}:ro`);
  return mounts.join(' ');
}
