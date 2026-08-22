/**
 * Reading resolved versions out of a pnpm lockfile.
 *
 * String matching rather than a dynamic `RegExp` built from the package name:
 * the name comes from a config file, and interpolating it into a pattern is a
 * ReDoS seam for no gain.
 */

import { coerce, valid } from 'semver';

/** A semver-like version, anchored immediately after `<name>@`. */
const VERSION_RE = /^(\d+\.\d+\.\d+[^'":( ]*)/;

/**
 * Every version of `packageName` the lockfile resolves.
 *
 * `packageName` must be a BARE name — `js-yaml`, `@scope/pkg` — never an
 * override selector such as `js-yaml@4.3.0`. Passing a selector was the second
 * `parseMinVersion` bug: the needle `js-yaml@4.3.0@` matches nothing, so a live
 * override reported `NOT USED`.
 */
export function extractVersionsFromLockfile(content: string, packageName: string): string[] {
  const needle = `${packageName}@`;
  const versions = new Set<string>();

  for (const line of content.split('\n')) {
    const trimmed = line.trimStart();
    const unquoted =
      trimmed.startsWith("'") || trimmed.startsWith('"') ? trimmed.slice(1) : trimmed;

    if (!unquoted.startsWith(needle)) continue;

    const match = VERSION_RE.exec(unquoted.slice(needle.length));
    if (!match?.[1]) continue;

    const v = valid(match[1]) ?? coerce(match[1])?.version;
    if (v) versions.add(v);
  }

  return [...versions];
}
