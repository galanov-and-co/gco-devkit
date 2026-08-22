/**
 * Parsing the two halves of a pnpm override entry: the key and the specifier.
 *
 * Both carried a bug before gco-devkit#191:
 *
 *  - `parseMinVersion` matched `/^>=(.+)$/` only, so an exact pin (`'4.3.1'`),
 *    a caret (`'^4.3.1'`) and a tilde (`'~4.3.1'`) all parsed as `null` and the
 *    entry was dropped from the report without a word. Every override the
 *    portfolio actually writes is an exact pin.
 *  - the key is a pnpm override SELECTOR, not a bare package name:
 *    `js-yaml@4.3.0`, `js-yaml@4`, `@scope/pkg@1.2.3`, `parent>child`. Feeding
 *    the whole selector to the lockfile search matched nothing, so a live
 *    override reported `NOT USED` — the worst possible failure mode for a tool
 *    whose `--apply` deletes what it calls unused.
 */

import { minVersion, validRange } from 'semver';

/**
 * The lowest version the specifier admits, or `null` when the specifier is not
 * a semver range at all (`link:`, `file:`, `workspace:`, `npm:alias@…`).
 *
 * `null` means "cannot be judged" and the caller must SKIP the entry visibly —
 * it never means "fine".
 */
export function parseMinVersion(specifier: string): string | null {
  const trimmed = specifier.trim();
  if (trimmed === '' || validRange(trimmed) === null) return null;
  return minVersion(trimmed)?.version ?? null;
}

/**
 * The package name an override selector targets.
 *
 * `parent>child` selects the child, so only the last segment names the package
 * whose resolved versions decide the verdict. The version suffix is split on the
 * LAST `@`, and an `@` at index 0 is the scope marker rather than a separator —
 * `@scope/pkg` has no version suffix and must survive whole.
 */
export function overrideKeyToPackageName(key: string): string {
  const lastSegment = key.includes('>') ? key.slice(key.lastIndexOf('>') + 1) : key;
  const target = lastSegment.trim();

  const at = target.lastIndexOf('@');
  // `at <= 0` covers both "no separator" and "the `@` is the scope marker".
  if (at <= 0) return target;
  return target.slice(0, at);
}
