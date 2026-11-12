/**
 * The production deploy's tag check (`gco-release-deploy-production.yml`'s `resolve`).
 *
 * A dispatch names a release tag. It is admitted when the repository holds a GitHub release for it, with the
 * set read at the tag's commit (the caller checks the tag out first); it is refused, before any door is
 * called, when no such release exists, when a package of the set has had no release yet at that commit, or
 * when GHCR no longer holds a version the set names.
 *
 * It never reads a staging run: production deploys a release tag whatever its staging deploy's result,
 * green, red or never run: staging is the canary, never a gate.
 */

import { readSet, releaseExists, SetError, type Registry } from './set.ts';

export const RELEASE_TAG = /^[A-Za-z0-9][A-Za-z0-9._-]*-v\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/;

export interface Resolved {
  readonly tag: string;
  readonly images: readonly string[];
}

/** The set a release tag deploys, or a `SetError` naming why the dispatch is refused. */
export async function resolveTag(root: string, registry: Registry, tag: string): Promise<Resolved> {
  if (!RELEASE_TAG.test(tag)) {
    throw new SetError(`'${tag}' is not a release tag (<component>-v<major>.<minor>.<patch>)`);
  }
  if (!(await releaseExists(registry, tag))) {
    throw new SetError(`${registry.repository} has no release ${tag}`);
  }
  const set = await readSet(root, registry);
  if (!set.complete) {
    const names = set.waiting.map((pkg) => `${pkg.component} (${pkg.path})`).join(', ');
    throw new SetError(`${tag}'s set is incomplete: ${names} had no release yet at its commit`);
  }
  return { tag, images: set.images };
}
