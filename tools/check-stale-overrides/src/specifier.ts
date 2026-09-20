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
 *
 * #191's fix reduced the selector to its package name, which is what
 * gco-devkit#342 is: the reduction throws away the two things that decide which
 * edges an override reaches — the version range and the parent — so the entry
 * was graded on evidence about edges it cannot touch. It also read any `>` as
 * the parent delimiter, so `js-yaml@>=3.0.0` became the package name `=3.0.0`,
 * matched nothing, reported NOT USED, and `--apply` deleted a live CVE floor.
 *
 * This module now mirrors pnpm's own grammar, read out of the shipped
 * `dist/pnpm.mjs` of pnpm 11.15.1 rather than from documentation:
 *
 *  - `DELIMITER_REGEX = /[^ |@]>/` (:164511): the `parent>child` delimiter is a
 *    `>` NOT preceded by a space, a `|` or an `@`. That is exactly what keeps
 *    `>=`, `||` and ` >` inside a range where they belong.
 *  - `parseWantedDependency` (:164411): the version delimiter is
 *    `indexOf('@', 1)`, so a leading `@` is the scope marker and the first `@`
 *    after it separates name from range. A name that is not a valid package
 *    name makes pnpm throw `INVALID_SELECTOR` (:164497).
 *  - `markConvergeOverride` (:164466): `name@` with an EMPTY range is the
 *    convergence form, a separate mode, and pnpm rejects it on either side of a
 *    `parent>child` key.
 *  - `isIntersectingRange` (:173737): an edge matches when the key has no range,
 *    when the key's range STRING-EQUALS the dependent's declared specifier, or
 *    when the two intersect as semver ranges. It is the DECLARED specifier
 *    throughout — `overrideDeps` (:173798) iterates the dependent's manifest —
 *    and a lockfile does not record that for a transitive edge.
 *
 * Hence {@link OverrideSelector}: the caller can decide matching for a bare key
 * and for a `name@range` key whose range is a real semver range, and must not
 * pretend to for anything else.
 */

import { minVersion, validRange } from 'semver';

/**
 * A conservative reading of npm's `validForOldPackages`. Rejecting a name that
 * pnpm would accept costs a visible SKIP, never a wrong verdict, so erring
 * toward strict is safe here — the opposite is not.
 */
const PACKAGE_NAME_RE = /^(?:@[a-zA-Z0-9-~][a-zA-Z0-9-._~]*\/)?[a-zA-Z0-9-~][a-zA-Z0-9-._~]*$/;

/** pnpm's `parent>child` delimiter: a `>` not preceded by a space, `|` or `@`. */
const DELIMITER_RE = /[^ |@]>/;

/**
 * What an override key selects, and whether this tool can decide which edges it
 * reaches from a lockfile.
 *
 *  - `bare` — no range: pnpm's `!range1` arm matches every edge of the name, so
 *    the lockfile answers the question completely.
 *  - `name-range` — a real semver range: a resolved version INSIDE it proves the
 *    key intersects that edge's declared range, which is the one sound
 *    inference available (see `check.ts`).
 *  - `opaque` — the target name is known, but which edges the key reaches is not
 *    decidable here: a parent scope, the convergence form, or a range that is
 *    not semver and so can only match by string equality against a declared
 *    specifier the lockfile does not carry.
 *  - `unparseable` — not a selector pnpm would accept at all.
 */
export type OverrideSelector =
  | { kind: 'bare'; name: string }
  | { kind: 'name-range'; name: string; range: string }
  | { kind: 'opaque'; name: string; reason: string }
  | { kind: 'unparseable'; reason: string };

/**
 * The lowest version the specifier admits, or `null` when the specifier is not
 * a semver range at all (`link:`, `file:`, `workspace:`, `catalog:`,
 * `npm:alias@…`, or pnpm's `-` removal form).
 *
 * `null` means "cannot be judged" and the caller must SKIP the entry visibly —
 * it never means "fine".
 */
export function parseMinVersion(specifier: string): string | null {
  const trimmed = specifier.trim();
  if (trimmed === '' || validRange(trimmed) === null) return null;
  return minVersion(trimmed)?.version ?? null;
}

/** Split a selector half into name and range exactly as pnpm's parser does. */
function parseHalf(raw: string): { name: string; range: string } | null {
  const at = raw.indexOf('@', 1);
  const name = at === -1 ? raw : raw.slice(0, at);
  if (!PACKAGE_NAME_RE.test(name)) return null;
  return { name, range: at === -1 ? '' : raw.slice(at + 1) };
}

/** What an override key selects, in pnpm's grammar. */
export function parseOverrideKey(key: string): OverrideSelector {
  const trimmed = key.trim();
  if (trimmed === '') return { kind: 'unparseable', reason: 'the key is empty' };

  const delimiter = trimmed.search(DELIMITER_RE);
  if (delimiter !== -1) {
    // `search` matches the character BEFORE the `>`, so the delimiter is the
    // next index — pnpm does the same `delimiterIndex++` (:164481).
    const parentRaw = trimmed.slice(0, delimiter + 1);
    const childRaw = trimmed.slice(delimiter + 2);
    const parent = parseHalf(parentRaw);
    const child = parseHalf(childRaw);
    if (parent === null || child === null) {
      return {
        kind: 'unparseable',
        reason: `neither side of a parent>child selector may be empty or unnamed; pnpm rejects "${trimmed}"`,
      };
    }
    return {
      kind: 'opaque',
      name: child.name,
      reason:
        `the key is scoped to the parent "${parent.name}", and a lockfile does not record which ` +
        'parent declared an edge at the version it resolved to',
    };
  }

  const target = parseHalf(trimmed);
  if (target === null) {
    return { kind: 'unparseable', reason: `"${trimmed}" is not a package name pnpm would accept` };
  }
  if (target.range === '') {
    // Distinguishing the two empty-ish cases matters: `js-yaml` has no range
    // and matches every edge, `js-yaml@` is the convergence form and matches on
    // the dependent's DECLARED range.
    return trimmed.endsWith('@')
      ? {
          kind: 'opaque',
          name: target.name,
          reason:
            'a convergence override ("name@") rewrites an edge only when the dependent\'s declared ' +
            'range admits the target version, and a lockfile does not record that range',
        }
      : { kind: 'bare', name: target.name };
  }
  if (validRange(target.range) === null) {
    return {
      kind: 'opaque',
      name: target.name,
      reason:
        `"${target.range}" is not a semver range, so pnpm can only match it by string equality ` +
        "against the dependent's declared specifier, which a lockfile does not record",
    };
  }
  return { kind: 'name-range', name: target.name, range: target.range };
}
