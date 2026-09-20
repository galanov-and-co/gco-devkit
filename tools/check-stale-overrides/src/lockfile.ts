/**
 * Reading what a pnpm lockfile resolves for a package name.
 *
 * String matching rather than a dynamic `RegExp` built from the package name:
 * the name comes from a config file, and interpolating it into a pattern is a
 * ReDoS seam for no gain.
 *
 * A lockfile key is `<name>@<reference>`, and the reference is only sometimes a
 * version. Measured against pnpm 11.15.1, `lockfileVersion: '9.0'`, one real
 * `pnpm install --lockfile-only` per declared form:
 *
 * | declared in the manifest | `packages:` key |
 * |---|---|
 * | `^4.3.2` (registry range) | `js-yaml@4.3.2` |
 * | `https://…/minimist-1.2.5.tgz` (registry tarball) | `minimist@1.2.5` — normalised |
 * | `npm:js-yaml@3.14.0` (alias) | `js-yaml@3.14.0` |
 * | `github:nodeca/js-yaml#4.1.0` | `js-yaml@https://codeload.github.com/…` |
 * | `file:../../local-lib` | `local-lib@file:local-lib` |
 * | `link:../../local-lib` | **no `packages:` entry at all** |
 *
 * The first three grade normally. The next two record a resolution this tool
 * cannot compare against a floor, and reading them as "the name resolves
 * nowhere" is what let `--apply` delete a live override: with
 * `'js-yaml': '4.3.1'` in place the git dependency is replaced by registry
 * 4.3.1, so the override is load-bearing, and removing it drops the tree back
 * to git 4.1.0. They are reported separately so the caller can skip the entry
 * instead of calling it unused.
 *
 * The last row is a residual, stated rather than hidden: a name that resolves
 * ONLY through `link:` or `workspace:` leaves no `packages:` entry, so it still
 * reads as unresolved. See the package README.
 */

import { coerce, valid } from 'semver';

/** A semver-like version, anchored immediately after `<name>@`. */
const VERSION_RE = /^(\d+\.\d+\.\d+[^'":( ]*)/;

/**
 * A reference that is a location rather than a version.
 *
 * Deliberately a closed list rather than "anything VERSION_RE rejects": a
 * lockfile's `overrides:` block holds lines like `js-yaml@^4: 4.3.1`, which
 * start with `<name>@` and are not resolutions at all. A probe lockfile has no
 * such block — the probe strips the overrides before re-resolving — but a rule
 * that depends on that is a rule waiting to be wrong.
 */
const REFERENCE_RE = /^(?:https?:|git\+|git:|ssh:|file:|link:|workspace:|jsr:|npm:)/;

export interface Resolutions {
  /** Versions that can be compared against an override's floor. */
  versions: string[];
  /**
   * References the lockfile resolves this name to but records no version for —
   * a git URL, a tarball URL, a `file:` directory. An override on the name may
   * be redirecting one of these, so the entry must never be called unused.
   */
  references: string[];
}

/**
 * Everything `packageName` resolves to in the lockfile, split into what can be
 * graded and what cannot.
 *
 * `packageName` must be a BARE name — `js-yaml`, `@scope/pkg` — never an
 * override selector such as `js-yaml@4.3.0`. Passing a selector was the second
 * `parseMinVersion` bug: the needle `js-yaml@4.3.0@` matches nothing, so a live
 * override reported `NOT USED`.
 */
export function extractResolutions(content: string, packageName: string): Resolutions {
  const needle = `${packageName}@`;
  const versions = new Set<string>();
  const references = new Set<string>();

  for (const line of content.split('\n')) {
    const trimmed = line.trimStart();
    const unquoted =
      trimmed.startsWith("'") || trimmed.startsWith('"') ? trimmed.slice(1) : trimmed;

    if (!unquoted.startsWith(needle)) continue;
    const rest = unquoted.slice(needle.length);

    const match = VERSION_RE.exec(rest);
    if (match?.[1]) {
      const v = valid(match[1]) ?? coerce(match[1])?.version;
      if (v) versions.add(v);
      continue;
    }

    if (REFERENCE_RE.test(rest)) {
      // Trim the YAML key's trailing punctuation so the reason reads as a
      // reference rather than a fragment of the file. The same reference
      // appears under both `packages:` (`…/js-yaml:`) and `snapshots:`
      // (`…/js-yaml: {}` for a leaf), and the inline-map tail has to come off
      // too or the set holds the one reference twice and the report prints it
      // twice. The `:` is anchored at the end, so a `https://` reference keeps
      // its own colon.
      references.add(rest.replace(/['"]?\s*:\s*(?:\{[^}]*\})?\s*$/, ''));
    }
  }

  return { versions: [...versions], references: [...references] };
}
