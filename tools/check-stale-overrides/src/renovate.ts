/**
 * Renovate `allowedVersions` caps — the third suppression mechanism this checker
 * covers.
 *
 * A Renovate `allowedVersions` cap is a suppression like any other: it stops
 * Renovate proposing a version, it carries a retirement condition, and nothing
 * tells anyone the day that condition comes true. This module reads every
 * `allowedVersions` cap in `configs/renovate/default.json` and `renovate.json`.
 * A cap that names npm packages in `matchPackageNames` is judged against the npm
 * registry; a rule that names no package there (for example a docker image held
 * by `matchDepNames`) is reported as skipped.
 *
 * The verdict is registry-derived, and deliberately so: a cap suppresses
 * something exactly when the registry carries a version the cap excludes and
 * that version is newer than the newest one it admits. When every published
 * version already satisfies the cap, Renovate would propose nothing above it
 * with the cap gone — the cap is inert and reads as live policy forever.
 *
 * Caps are REPORTED, never rewritten by `--apply`. Each one is hand-authored
 * policy carrying a retirement condition in prose; retiring it is a change to
 * three or four places (the cap, the assertion it is paired with, the how-to
 * step) that a bot must not make on its own.
 */

import { gt, maxSatisfying, rsort, valid } from 'semver';

export interface RenovateCap {
  /** Where the cap sits, for the report: e.g. `packageRules[9]`. */
  location: string;
  packageNames: string[];
  allowedVersions: string;
  /** `matchDepTypes`, when the cap is scoped to one — purely for the report. */
  depTypes: string[];
}

export class RenovateConfigError extends Error {}

interface PackageRule {
  allowedVersions?: unknown;
  matchPackageNames?: unknown;
  matchDepTypes?: unknown;
}

function asStringArray(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  return [];
}

/** Every `packageRules` entry carrying an `allowedVersions` cap, in file order. */
export function extractCaps(text: string): RenovateCap[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new RenovateConfigError(error instanceof Error ? error.message : String(error));
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new RenovateConfigError('the document root is not an object');
  }

  const rules = (parsed as { packageRules?: unknown }).packageRules;
  if (rules === undefined) return [];
  if (!Array.isArray(rules)) {
    throw new RenovateConfigError('`packageRules` is not an array');
  }

  const caps: RenovateCap[] = [];
  rules.forEach((rule: PackageRule, index) => {
    if (typeof rule !== 'object' || rule === null) return;
    const allowed = rule.allowedVersions;
    if (typeof allowed !== 'string') return;
    caps.push({
      location: `packageRules[${String(index)}]`,
      packageNames: asStringArray(rule.matchPackageNames),
      allowedVersions: allowed,
      depTypes: asStringArray(rule.matchDepTypes),
    });
  });
  return caps;
}

export type CapVerdict =
  | { kind: 'needed'; newest: string; newestAllowed: string }
  | { kind: 'stale'; newest: string }
  | { kind: 'excludes-everything'; newest: string };

/**
 * Judge one package against one cap.
 *
 * Prereleases are dropped: Renovate does not propose them by default, so a
 * canary above the cap is not evidence the cap is doing work.
 */
export function judgeCap(allowedVersions: string, published: string[]): CapVerdict | null {
  const stable = rsort(published.filter((v) => valid(v) !== null && !v.includes('-')));
  const newest = stable[0];
  if (newest === undefined) return null;

  const newestAllowed = maxSatisfying(stable, allowedVersions);
  if (newestAllowed === null) return { kind: 'excludes-everything', newest };
  if (gt(newest, newestAllowed)) return { kind: 'needed', newest, newestAllowed };
  return { kind: 'stale', newest };
}
