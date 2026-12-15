/**
 * The verdict engine.
 *
 * Three suppression mechanisms, one report:
 *
 *  1. `pnpm-workspace.yaml` → `overrides` — emergency version forcing.
 *  2. `pnpm-workspace.yaml` → `peerDependencyRules.allowedVersions` — peer
 *     waivers, checked ONLY when `strictPeerDependencies: true` sits in the same
 *     file. With the setting off, removing an allowance cannot fail resolution,
 *     so every allowance would report stale and the report would be noise. The
 *     unchecked half is printed as SKIPPED with its reason; it is never silent.
 *  3. Renovate `allowedVersions` caps — reported, never rewritten.
 *
 * Exit contract:
 *
 *  - `0` — something was checked and nothing is stale, OR all three sources were
 *    read and all three are empty (an empty set has nothing to retire; the run
 *    says out loud that it judged nothing), OR all three were read and every
 *    entry in them was looked at and withheld for a named reason — a cap or
 *    hold-down, an edge the lockfile cannot decide, or a `catalog:` specifier (the
 *    run names each one).
 *  - `1` — stale entries found; `--apply` can remove them.
 *  - `2` — the checker could not do its job: a missing, unreadable or
 *    unparseable input; a `pnpm` block in the root `package.json`, which pnpm 11
 *    ignores; a probe with no lockfile or no proven peer verdict; a registry
 *    lookup that failed; or
 *    a run in which nothing was judged AND some source or entry was skipped
 *    without being looked at. A vacuous pass is not a pass.
 */

import { join, relative } from 'node:path';
import { gte, lt, satisfies } from 'semver';

import { extractResolutions } from './lockfile.js';
import { extractCaps, judgeCap, RenovateConfigError } from './renovate.js';
import { armRollback, disarmRollback } from './rollback.js';
import { parseMinVersion, parseOverrideKey } from './specifier.js';
import type { OverrideSelector } from './specifier.js';
import type { CheckOptions, CheckReport, EntryResult, Io, SectionResult } from './types.js';
import {
  parseWorkspaceFile,
  removeAllowedVersion,
  removeOverride,
  serializeWorkspaceFile,
  WorkspaceFileError,
  type WorkspaceConfig,
} from './workspace-file.js';

const BACKUP_EXT = '.override-check-backup';

/** Renovate config files this tool knows how to read, in precedence order. */
const RENOVATE_CONFIGS = [join('configs', 'renovate', 'default.json'), 'renovate.json'];

export interface CheckOutcome {
  report: CheckReport;
  exitCode: 0 | 1 | 2;
}

class FailClosed extends Error {}

export function runCheck(root: string, options: CheckOptions, io: Io): CheckOutcome {
  const report: CheckReport = {
    sections: [],
    errors: [],
    notes: [],
    removable: { overrides: [], allowedVersions: [] },
  };

  const workspacePath = join(root, 'pnpm-workspace.yaml');
  const packageJsonPath = join(root, 'package.json');
  // Candidates, not survivors: a probe RE-RESOLVES, so a lockfile that is absent
  // now can exist by the time the verdict is read. Judging against a list frozen
  // before the probe reported every override NOT USED in a tree with no lockfile
  // yet — and `--apply` deletes what it calls unused.
  const lockCandidates = [join(root, 'pnpm-lock.yaml'), join(root, 'frontend', 'pnpm-lock.yaml')];

  // BEFORE anything is read, and before the census below: a backup left on disk
  // means the previous run died inside the probe window — a SIGKILL, a power
  // loss, or a pre-fix version of this tool — and the file beside it may still
  // be the stripped probe copy with every justification comment gone. This
  // recovery needs no signal to have been delivered and no handler to have run,
  // which is exactly why it exists.
  //
  // It runs FIRST so that a lockfile the recovery puts back counts as present at
  // start. Censused the other way round, a lockfile the PREVIOUS run deleted for
  // an allowance probe and never restored would be recovered here and then
  // deleted again as "created by this run".
  recoverInterrupted(root, [workspacePath, ...lockCandidates], io, report);

  const lockfiles = lockCandidates.filter((f) => io.exists(f));
  const absentAtStart = lockCandidates.filter((f) => !io.exists(f));

  let workspaceText: string;
  let config: WorkspaceConfig;
  try {
    workspaceText = readRequired(io, workspacePath, 'pnpm-workspace.yaml');
    checkPackageJsonBlock(io, packageJsonPath, report);
    config = parseWorkspaceFile(workspaceText);
  } catch (error) {
    report.errors.push(
      error instanceof WorkspaceFileError
        ? `${relative(root, workspacePath)}: ${error.message}`
        : messageOf(error),
    );
    return { report, exitCode: 2 };
  }

  const managed = [workspacePath, ...lockfiles];
  let backedUp = false;

  try {
    const needsProbe =
      Object.keys(config.overrides).length > 0 ||
      (config.strictPeerDependencies && Object.keys(config.allowedVersions).length > 0);
    if (needsProbe) {
      backup(io, managed);
      backedUp = true;
      // From here until the `finally` below, the pnpm-workspace.yaml on disk is
      // the stripped probe copy. Arm the interrupt rollback for that window; a
      // SIGINT or SIGTERM inside it must not leave the developer's tree stripped.
      armRollback(() => {
        restore(io, managed);
        cleanup(io, managed);
        discardCreated(io, absentAtStart);
      });
    }

    report.sections.push(checkOverrides(root, workspaceText, config, lockCandidates, io, report));
    report.sections.push(
      checkAllowedVersions(root, workspaceText, config, lockCandidates, managed, io, report),
    );
    report.sections.push(checkRenovate(root, options, io, report));

    if (backedUp) restore(io, managed);
    discardCreated(io, absentAtStart);

    if (report.sections.every((s) => !s.checked)) {
      // Two different nothings, and conflating them makes a project that has
      // successfully retired every suppression it ever had exit 2 on every
      // scheduled run — punishing the exact end state this tool exists to drive
      // projects towards, and training its team to ignore the job. (A FRESH
      // scaffold is not that shape: it ships CVE-floor overrides and a peer
      // allowance, so it takes the judged path.)
      //
      //  - Every source was READ and every one is genuinely empty: there is no
      //    suppression to retire. That is a positive finding and it passes, but
      //    it says out loud that it judged nothing, so the pass can never be
      //    mistaken for "every suppression was checked and held".
      //  - Every source was read, and each entry it holds was LOOKED AT and
      //    withheld for a named reason — a cap or hold-down, an edge the
      //    lockfile cannot decide (gco-devkit#1545), or a `catalog:` specifier.
      //    Keeping a needed override cannot change that result, so failing on
      //    it would fail every week with nothing to fix. It passes, and names each withheld entry.
      //  - Anything was skipped or unreadable — an entry skipped before any
      //    probe, a missing Renovate config, `--skip-registry` over a real cap,
      //    a disarmed peer check: the checker could not do its job and still
      //    exits 2. A vacuous pass is not a pass.
      const withheld = report.sections.flatMap((s) => s.entries.filter((e) => e.withheld === true));
      const allWithheld = (s: SectionResult) =>
        s.entries.length > 0 && s.entries.every((e) => e.withheld === true);
      if (report.sections.every((s) => s.empty === true)) {
        report.notes.push(
          'Nothing to check: no override, no peer allowance and no Renovate cap exists in this ' +
            'project. All three sources were read and all three are empty, so there is no ' +
            'suppression that could have gone stale. This is a pass on an empty set — it is NOT ' +
            'evidence that any suppression was judged.',
        );
      } else if (report.sections.every((s) => s.empty === true || allWithheld(s))) {
        report.notes.push(
          `Nothing judged, ${String(withheld.length)} withheld: every source was read, and each ` +
            'entry below was looked at and withheld for the reason printed beside it above — ' +
            `${withheld.map((e) => e.key).join(', ')}. This is a pass because keeping a needed ` +
            'override cannot change it — it is NOT evidence that any of them is still needed. ' +
            'Retire each by the condition in its comment.',
        );
      } else {
        report.errors.push(
          'nothing was checked — no override, no armed peer allowance and no Renovate cap was ' +
            'judged, and at least one source was skipped rather than empty, or an entry was ' +
            'skipped without being looked at. A vacuous pass is not a pass. Every skipped entry is printed above with its reason: read them, and ' +
            'retire or keep each suppression by hand — check the parent that needed it, or the ' +
            'advisory it cites, and delete the entry if the condition in its comment has fired. ' +
            'This run has told you what it could not judge; it has not told you the entries are ' +
            'still needed.',
        );
      }
    }

    const removableCount =
      report.removable.overrides.length + report.removable.allowedVersions.length;

    if (report.errors.length > 0) {
      if (backedUp) cleanup(io, managed);
      return { report, exitCode: 2 };
    }

    if (options.apply && removableCount > 0) {
      applyCleanup(root, workspacePath, workspaceText, report, io);
      // AGAIN, and it is not redundant: `applyCleanup` re-resolves, and a
      // re-resolution in a tree that had no lockfile WRITES ONE. The earlier
      // discard ran before that, so without this the tool leaves a generated
      // pnpm-lock.yaml behind in a repository that deliberately has none — and
      // `gco-check-overrides.yml` hands the working tree to `create-pull-request`,
      // which would commit it into the PR the job opens unattended. A lockfile
      // the tree already had is a different case and is left updated on purpose:
      // removing an override changes resolution, so the refreshed lockfile is
      // part of the same change.
      discardCreated(io, absentAtStart);
      cleanup(io, managed);
      return { report, exitCode: 0 };
    }

    if (backedUp) cleanup(io, managed);
    return { report, exitCode: removableCount > 0 ? 1 : 0 };
  } catch (error) {
    if (backedUp) {
      restore(io, managed);
      cleanup(io, managed);
    }
    discardCreated(io, absentAtStart);
    report.errors.push(messageOf(error));
    return { report, exitCode: 2 };
  } finally {
    // Every return path above has already restored and cleaned up; the armed
    // rollback has nothing left to do and must not fire on a later signal.
    disarmRollback();
  }
}

// ---------------------------------------------------------------------------
// Section 1 — pnpm-workspace.yaml overrides
// ---------------------------------------------------------------------------

function checkOverrides(
  root: string,
  workspaceText: string,
  config: WorkspaceConfig,
  lockCandidates: string[],
  io: Io,
  report: CheckReport,
): SectionResult {
  const title = 'pnpm-workspace.yaml → overrides';
  const entries = Object.entries(config.overrides);

  if (!config.hasOverridesKey) {
    return {
      title,
      checked: false,
      empty: true,
      note: 'no `overrides` key in the file — there is no override to go stale',
      entries: [],
    };
  }
  if (entries.length === 0) {
    return {
      title,
      checked: false,
      empty: true,
      note: '`overrides` is present but empty — there is no override to go stale',
      entries: [],
    };
  }

  const results: EntryResult[] = [];
  const judgeable: {
    key: string;
    specifier: string;
    minVersion: string;
    // Never `unparseable`: an entry with no target name is skipped above, which
    // is what lets every branch below read `selector.name` without a guard.
    selector: Exclude<OverrideSelector, { kind: 'unparseable' }>;
  }[] = [];

  for (const [key, specifier] of entries) {
    const selector = parseOverrideKey(key);
    if (specifier.startsWith('catalog:') && selector.kind !== 'unparseable') {
      results.push({
        key,
        specifier,
        verdict: 'SKIPPED',
        detail: 'the catalog holds the version, so the entry sets no floor of its own — nothing to judge',
        withheld: true,
      });
      continue;
    }
    const minVersion = parseMinVersion(specifier);
    if (minVersion === null) {
      results.push({
        key,
        specifier,
        verdict: 'SKIPPED',
        detail: 'the specifier is not a semver range (link:/file:/workspace:/alias) — no floor to compare against',
      });
      continue;
    }
    if (selector.kind === 'unparseable') {
      // Before gco-devkit#342 a malformed key silently became a package name
      // that matched nothing, so it took the NOT USED path and `--apply`
      // deleted it. There is no name here to judge anything against.
      results.push({
        key,
        specifier,
        verdict: 'SKIPPED',
        detail: `the key cannot be parsed as a pnpm override selector — ${selector.reason}`,
      });
      continue;
    }
    judgeable.push({ key, specifier, minVersion, selector });
  }

  if (judgeable.length === 0) {
    return { title, checked: false, note: 'every entry has a non-semver specifier', entries: results };
  }

  // Baseline: what the tree resolves WITH the overrides in place. Without it
  // the only quantity the verdicts have is the override-free resolution, which
  // makes every override read as a FLOOR — and a cap or hold-down is then
  // graded STALE at exactly the moment it is doing its job (gco-devkit#488).
  //
  // Resolved rather than read off the lockfile already on disk: that file is
  // evidence only if it is CURRENT. A cap written into pnpm-workspace.yaml
  // without a lockfile refresh would read high, the guard below would be false,
  // and `--apply` would delete the cap in the very tree where someone had just
  // written it.
  const baselineOutcome = io.resolve(root);
  if (!baselineOutcome.ok) {
    throw new FailClosed(
      `failed to re-resolve with the overrides in place:\n${baselineOutcome.stderr}`,
    );
  }
  const baselinePresent = lockCandidates.filter((f) => io.exists(f));
  if (baselinePresent.length === 0) {
    throw new FailClosed(
      're-resolving with the overrides in place produced no pnpm lockfile — there is no ' +
        'evidence of what the overrides currently hold, and an override must never be graded ' +
        'as a floor without it',
    );
  }
  // READ NOW, not after the probe: the probe re-resolves into the SAME paths,
  // so a read deferred past it returns the probe's content, `baseline` and
  // `probe` become the same file, the guard below is false for every entry, and
  // the defect is back with a test suite that still passes.
  const baselineContents = baselinePresent.map((f) => io.readFile(f));

  // Probe: re-resolve with the judged overrides gone, then read what the graph picks. A skipped entry (`link:`,
  // `file:`, `catalog:`, an unparseable key) stays: it is graded against nothing, and a `link:` removed would
  // re-resolve the registry's release of a local package, whose peers need not be the tree's.
  const probe = parseWorkspaceFile(workspaceText);
  for (const { key } of judgeable) removeOverride(probe.doc, key);
  io.writeFile(join(root, 'pnpm-workspace.yaml'), serializeWorkspaceFile(probe.doc));

  const outcome = io.resolve(root);
  if (!outcome.ok) {
    throw new FailClosed(`failed to re-resolve with the overrides removed:\n${outcome.stderr}`);
  }

  // Re-discover AFTER the probe: the re-resolution above is what writes them.
  const present = lockCandidates.filter((f) => io.exists(f));
  if (present.length === 0) {
    throw new FailClosed(
      're-resolving without the overrides produced no pnpm lockfile — there is no evidence to ' +
        'judge an override against, and an unjudged override must never be reported unused',
    );
  }
  const lockContents = present.map((f) => io.readFile(f));

  for (const { key, specifier, minVersion, selector } of judgeable) {
    const packageName = selector.name;
    const { versions, references } = collect(lockContents, packageName);
    const below = versions.filter((v) => !gte(v, minVersion));
    const listed = versions.join(', ') || 'none';

    const baseline = collect(baselineContents, packageName);
    const withheld = withholdRemovable(packageName, baseline, versions, listed);

    // The two verdicts below do not depend on which edges the key reaches, so
    // they hold for every selector kind:
    //
    //  - nothing resolves the name at all: the override reaches nothing,
    //    whatever it selects.
    //  - every resolution is already at or above the floor: the override is
    //    holding nothing up, whichever of those edges it claims.
    //
    // They DO depend on the lockfile answering "what does this name resolve
    // to", and it does not always answer in versions. A git or tarball or
    // `file:` resolution has no version to compare against a floor, and
    // reading its absence as "resolves nowhere" is how `--apply` deleted a live
    // override: a tree declaring `"js-yaml": "github:nodeca/js-yaml#4.1.0"`
    // under `'js-yaml': '4.3.1'` resolves registry 4.3.1, and the probe — which
    // removes the override — resolves the git tarball, whose lockfile key
    // carries no version. Both removable verdicts are withheld whenever such a
    // reference is present. NEEDED is not: a version inside the key range and
    // below the floor proves the override fires, whatever else the name also
    // resolves to.
    const gradeable = references.length === 0;

    // The two removable arms are the only ones the baseline gates. NEEDED is
    // not: a version inside the key range and below the floor proves the
    // override is holding something up whatever else the baseline shows.
    if (gradeable && withheld !== null && (versions.length === 0 || below.length === 0)) {
      results.push({ key, specifier, verdict: 'SKIPPED', detail: withheld, withheld: true });
      continue;
    }

    if (gradeable && versions.length === 0) {
      results.push({
        key,
        specifier,
        verdict: 'NOT USED',
        detail: `no dependency resolves ${packageName} — the override reaches nothing`,
      });
      report.removable.overrides.push(key);
      continue;
    }
    if (gradeable && below.length === 0) {
      results.push({
        key,
        specifier,
        verdict: 'STALE',
        detail: `without the override ${packageName} resolves ${listed}, all >= ${minVersion} — it suppresses nothing`,
      });
      report.removable.overrides.push(key);
      continue;
    }

    // Something resolves below the floor. Whether THIS key reaches it is the
    // question gco-devkit#342 is about, and only two selector kinds answer it.
    //
    // A bare key carries no range, so pnpm's `!range1` arm matches every edge
    // of the name (dist/pnpm.mjs:173737) — including the one below the floor.
    //
    // A `name@RANGE` key matches an edge when RANGE intersects that edge's
    // DECLARED range. A resolved version `v` lies inside its own edge's
    // declared range by construction; when `v` also lies inside RANGE the two
    // ranges share `v`, so they intersect and the override fires on an edge
    // sitting at `v`, below the floor. That inference needs no declared range —
    // which is what makes it the only one available, because a lockfile records
    // declared ranges for workspace importers alone.
    const matching = selector.kind === 'name-range' ? below.filter((v) => satisfies(v, selector.range)) : below;

    // `matching.length > 0` is redundant for a gradeable tree — the two arms
    // above have already returned when nothing is below the floor — and is not
    // redundant when a reference withheld them: there, a bare key can reach
    // this line with nothing below the floor to cite.
    if (matching.length > 0 && (selector.kind === 'bare' || selector.kind === 'name-range')) {
      const scope = selector.kind === 'bare' ? '' : ` inside the key range ${selector.range}`;
      results.push({
        key,
        specifier,
        verdict: 'NEEDED',
        detail: `without the override ${packageName} resolves ${matching.join(', ')}${scope} < ${minVersion} (all: ${listed})`,
      });
      continue;
    }

    // Everything else: the name resolves below the floor, but nothing this key
    // is known to reach does. pnpm decides that on the dependent's declared
    // range, which is not in the lockfile for a transitive edge — so the honest
    // answer is that the tool cannot tell, and the entry is never offered to
    // `--apply`. This is the cell gco-devkit#342 reported as a confident NEEDED.
    //
    // A reference takes precedence over the key's own reason: it is the thing
    // that stopped the removable arms from being asked, so it is the thing a
    // reader has to act on.
    let why: string;
    if (!gradeable) {
      why =
        `${packageName} resolves to a reference the lockfile records no version for ` +
        `(${references.join(', ')})${versions.length > 0 ? `, alongside ${listed}` : ''}, so there is ` +
        'nothing to compare against the floor and an override redirecting it would be live';
    } else if (selector.kind === 'name-range') {
      why =
        `no resolution of ${packageName} inside the key range ${selector.range} is below ${minVersion} ` +
        `(below the floor, but outside the range: ${below.join(', ')}), and pnpm matches the key ` +
        "against the dependent's DECLARED range, which a lockfile does not record for a transitive edge";
    } else if (selector.kind === 'opaque') {
      why = selector.reason;
    } else {
      // Unreachable: a bare key over a gradeable tree is answered by NOT USED,
      // STALE or NEEDED above. Written as a message rather than a throw so that
      // a future arm cannot turn a logic slip into a crash in a tool whose job
      // is to be trustworthy about what it does not know.
      why = `${packageName} resolves ${listed}, and a bare key reaches every edge of the name`;
    }
    results.push({
      key,
      specifier,
      verdict: 'SKIPPED',
      detail: `undecidable from the lockfile — ${why}; neither vouched for nor offered for removal`,
      withheld: true,
    });
  }

  // `checked` is "at least one entry reached a verdict", not "the probe ran".
  // Before gco-devkit#342 every skip happened BEFORE the probe, so returning a
  // constant `true` here was accidentally right; the undecidable skip is
  // decided AFTER it, and a run that skipped everything must still read as a
  // section that checked nothing — which is what makes it exit 2 rather than
  // pass vacuously.
  const decided = results.some((entry) => entry.verdict !== 'SKIPPED');
  return {
    title,
    checked: decided,
    note: decided ? undefined : 'no entry could be decided from the lockfile',
    entries: results,
  };
}

/** Everything `packageName` resolves to across several lockfiles, sorted. */
function collect(contents: string[], packageName: string): { versions: string[]; references: string[] } {
  const versions = new Set<string>();
  const references = new Set<string>();
  for (const content of contents) {
    const found = extractResolutions(content, packageName);
    for (const v of found.versions) versions.add(v);
    for (const r of found.references) references.add(r);
  }
  return { versions: [...versions].sort(), references: [...references].sort() };
}

/**
 * Why the two removable verdicts must be withheld for this name, or `null` when
 * nothing withholds them.
 *
 * `baseline` is the tree WITH the overrides; `versions` is what the
 * override-free probe resolved. The arms below are the ways those two can
 * disagree, and every one of them means the floor comparison is answering a
 * question the evidence does not pose.
 */
function withholdRemovable(
  packageName: string,
  baseline: { versions: string[]; references: string[] },
  versions: string[],
  listed: string,
): string | null {
  const baseListed = baseline.versions.join(', ') || 'none';

  if (baseline.references.length > 0) {
    return (
      `with the override ${packageName} resolves to a reference the lockfile records no version ` +
      `for (${baseline.references.join(', ')}), so there is nothing to compare against the ` +
      `${listed} the override-free tree resolves; neither vouched for nor offered for removal`
    );
  }

  // The guard itself. `some` over BOTH sets, not a comparison of maxima: an
  // override that caps one edge while another edge of the same name resolves
  // high is still a live cap, and `every` — or `max(baseline) < max(probe)` —
  // reads it as a floor and hands it to `--apply`.
  if (baseline.versions.some((b) => versions.some((p) => lt(b, p)))) {
    return (
      `held down, not held up — with the override ${packageName} resolves ${baseListed}; ` +
      `without it, ${listed}. An override that LOWERS what a name resolves to is a cap or ` +
      'hold-down, not a floor, so it is neither unused nor stale; retire it by the condition ' +
      'in its comment'
    );
  }

  if (baseline.versions.length > 0 && versions.length === 0) {
    return (
      `with the override ${packageName} resolves ${baseListed}, and without it nothing resolves ` +
      `${packageName} at all — the two lockfiles disagree about whether the name is in the ` +
      'tree, so it cannot be called unused'
    );
  }

  if (baseline.versions.length === 0 && versions.length > 0) {
    // States the observation and NO cause. Which override moved the name is not
    // something this function can see — it holds two whole-tree resolutions and
    // no attribution — so the detail points the reader at the README's
    // cross-override masking section instead of naming a culprit.
    return (
      `with the overrides in place nothing resolves ${packageName}, and without them ` +
      `${packageName} resolves ${listed} — the two lockfiles disagree about whether the name ` +
      'is in the tree, so neither removable verdict is available (see the README on ' +
      'cross-override masking)'
    );
  }

  return null;
}

// ---------------------------------------------------------------------------
// Section 2 — pnpm-workspace.yaml peerDependencyRules.allowedVersions
// ---------------------------------------------------------------------------

function checkAllowedVersions(
  root: string,
  workspaceText: string,
  config: WorkspaceConfig,
  lockCandidates: string[],
  managed: string[],
  io: Io,
  report: CheckReport,
): SectionResult {
  const title = 'pnpm-workspace.yaml → peerDependencyRules.allowedVersions';
  const entries = Object.entries(config.allowedVersions);

  if (!config.hasAllowedVersionsKey) {
    return {
      title,
      checked: false,
      empty: true,
      note:
        'no `peerDependencyRules.allowedVersions` key in the file — there is no peer allowance ' +
        'to go stale',
      entries: [],
    };
  }
  if (entries.length === 0) {
    return {
      title,
      checked: false,
      empty: true,
      note: 'the key is present but empty — there is no peer allowance to go stale',
      entries: [],
    };
  }

  if (!config.strictPeerDependencies) {
    return {
      title,
      checked: false,
      note:
        'SKIPPED — `strictPeerDependencies: true` is not set in this file. With it off an unmet ' +
        'peer is a warning, so removing an allowance can never fail resolution and every entry ' +
        `below would report stale. ${String(entries.length)} entr` +
        `${entries.length === 1 ? 'y was' : 'ies were'} left unjudged:`,
      entries: entries.map(([key, specifier]) => ({
        key,
        specifier,
        verdict: 'SKIPPED' as const,
        detail: 'the peer check that would make this allowance load-bearing is disarmed',
      })),
    };
  }

  const results: EntryResult[] = [];

  for (const [key, specifier] of entries) {
    // Each probe starts from the untouched tree, removes exactly one allowance,
    // and re-resolves from a SCRUBBED lockfile — an up-to-date lockfile skips
    // peer checking entirely, which would make every probe pass.
    restore(io, managed);
    const probe = parseWorkspaceFile(workspaceText);
    removeAllowedVersion(probe.doc, key);
    io.writeFile(join(root, 'pnpm-workspace.yaml'), serializeWorkspaceFile(probe.doc));
    for (const lockfile of lockCandidates) io.removeFile(lockfile);

    const outcome = io.resolve(root, true);
    const failureDiagnostic = outcome.ok ? '' : diagnosticLine(outcome.stderr);
    const errorCodes = outcome.ok
      ? []
      : [...new Set(outcome.stderr.match(/\bERR_PNPM_[A-Z0-9_]+\b/g) ?? [])];
    if (outcome.ok) {
      // pnpm can exit 0 after a no-op with populated node_modules. Some minors
      // write a lockfile from that state anyway, without checking peers. Since
      // every candidate was removed above, require both a newly written
      // lockfile and resolver progress before grading the allowance stale.
      if (!lockCandidates.some((f) => io.exists(f))) {
        throw new FailClosed(
          `re-resolving without peer allowance ${key} produced no pnpm lockfile — ` +
            'there is no evidence that the peer check ran',
        );
      }
      if (!outcome.resolutionPerformed) {
        throw new FailClosed(
          `re-resolving without peer allowance ${key} produced a lockfile but no evidence that peer resolution ran`,
        );
      }
      results.push({
        key,
        specifier,
        verdict: 'STALE',
        detail: 'a scrubbed resolution without this allowance succeeds — it suppresses nothing',
      });
      report.removable.allowedVersions.push(key);
    } else if (errorCodes.length === 1 && errorCodes[0] === 'ERR_PNPM_PEER_DEP_ISSUES') {
      results.push({
        key,
        specifier,
        verdict: 'NEEDED',
        detail: `a scrubbed resolution without this allowance fails: ${failureDiagnostic}`,
      });
    } else {
      // pnpm's whole message, not only its codes: the lines after the code name what failed, such as the version
      // still inside the release-age gate (gco-devkit#1372). With no code, the message alone says it.
      throw new FailClosed(
        `failed to re-resolve without peer allowance ${key}; no isolated peer failure was proven: ` +
          (errorCodes.length > 0 ? `${errorCodes.join(', ')}\n${outcome.stderr}` : outcome.stderr),
      );
    }
  }

  restore(io, managed);
  return { title, checked: true, entries: results };
}

// ---------------------------------------------------------------------------
// Section 3 — Renovate allowedVersions caps
// ---------------------------------------------------------------------------

function checkRenovate(
  root: string,
  options: CheckOptions,
  io: Io,
  report: CheckReport,
): SectionResult {
  const title = 'Renovate → packageRules[].allowedVersions';
  const files = RENOVATE_CONFIGS.map((p) => join(root, p)).filter((f) => io.exists(f));

  if (files.length === 0) {
    return {
      title,
      checked: false,
      note: `SKIPPED — no Renovate config found (looked for ${RENOVATE_CONFIGS.join(', ')})`,
      entries: [],
    };
  }

  const results: EntryResult[] = [];
  let judged = false;

  for (const file of files) {
    const shown = relative(root, file);
    let caps;
    try {
      caps = extractCaps(readRequired(io, file, shown));
    } catch (error) {
      const detail =
        error instanceof RenovateConfigError ? `${shown}: ${error.message}` : messageOf(error);
      report.errors.push(detail);
      results.push({ key: shown, specifier: '-', verdict: 'ERROR', detail });
      continue;
    }

    for (const cap of caps) {
      const scope = cap.depTypes.length > 0 ? ` [${cap.depTypes.join(', ')}]` : '';
      const names = cap.packageNames.filter((n) => !n.includes('*') && !n.startsWith('!'));
      const patterns = cap.packageNames.filter((n) => n.includes('*') || n.startsWith('!'));

      for (const pattern of patterns) {
        results.push({
          key: `${shown} ${cap.location} ${pattern}${scope}`,
          specifier: cap.allowedVersions,
          verdict: 'SKIPPED',
          detail: 'the match is a pattern, not a package name — no single registry lookup answers it',
        });
      }

      if (names.length === 0 && patterns.length === 0) {
        results.push({
          key: `${shown} ${cap.location}${scope}`,
          specifier: cap.allowedVersions,
          verdict: 'SKIPPED',
          detail: 'the rule names no package — `matchPackageNames` is absent',
        });
        continue;
      }

      for (const name of names) {
        const key = `${shown} ${cap.location} ${name}${scope}`;
        if (options.skipRegistry) {
          results.push({
            key,
            specifier: cap.allowedVersions,
            verdict: 'SKIPPED',
            detail: '--skip-registry was passed — the cap was not judged',
          });
          continue;
        }

        let published: string[];
        try {
          published = io.publishedVersions(name);
        } catch (error) {
          const detail = `registry lookup for ${name} failed: ${messageOf(error)}`;
          report.errors.push(detail);
          results.push({ key, specifier: cap.allowedVersions, verdict: 'ERROR', detail });
          continue;
        }

        const verdict = judgeCap(cap.allowedVersions, published);
        if (verdict === null) {
          const detail = `the registry lists no stable version of ${name}`;
          report.errors.push(detail);
          results.push({ key, specifier: cap.allowedVersions, verdict: 'ERROR', detail });
          continue;
        }

        judged = true;
        if (verdict.kind === 'excludes-everything') {
          const detail = `the cap admits no published version of ${name} (newest: ${verdict.newest}) — it is not a cap, it is a block`;
          report.errors.push(detail);
          results.push({ key, specifier: cap.allowedVersions, verdict: 'ERROR', detail });
        } else if (verdict.kind === 'stale') {
          results.push({
            key,
            specifier: cap.allowedVersions,
            verdict: 'STALE',
            detail: `the newest published ${name} is ${verdict.newest} and the cap already admits it — it suppresses nothing`,
          });
        } else {
          results.push({
            key,
            specifier: cap.allowedVersions,
            verdict: 'NEEDED',
            detail: `${name} has published ${verdict.newest}; the cap holds it at ${verdict.newestAllowed}`,
          });
        }
      }
    }
  }

  const seen = files.map((f) => relative(root, f)).join(', ');
  const note =
    results.length === 0
      ? `no \`allowedVersions\` cap in ${seen} — there is no cap to go stale`
      : 'Reported only — `--apply` never rewrites a Renovate cap. Each one is hand-authored ' +
        'policy whose retirement touches the assertion and the how-to step it is paired with.';

  // The config WAS read and it declares no cap: that is a positive nothing, not
  // an inability to look. A config that could not be read pushed an ERROR entry
  // above, and an entry of any kind disqualifies the section from `empty`.
  return { title, checked: judged, empty: results.length === 0, note, entries: results };
}

// ---------------------------------------------------------------------------
// --apply
// ---------------------------------------------------------------------------

function applyCleanup(
  root: string,
  workspacePath: string,
  workspaceText: string,
  report: CheckReport,
  io: Io,
): void {
  // Rewrite from the ORIGINAL text, so every comment on every surviving entry
  // is reproduced byte for byte. Only the stale keys — and the justification
  // comments attached to them, which is correct — are dropped.
  const doc = parseWorkspaceFile(workspaceText).doc;
  for (const key of report.removable.overrides) removeOverride(doc, key);
  for (const key of report.removable.allowedVersions) removeAllowedVersion(doc, key);
  io.writeFile(workspacePath, serializeWorkspaceFile(doc));

  const outcome = io.resolve(root);
  if (!outcome.ok) {
    throw new FailClosed(`failed to re-resolve after removing the stale entries:\n${outcome.stderr}`);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readRequired(io: Io, filePath: string, shown: string): string {
  if (!io.exists(filePath)) {
    throw new FailClosed(`${shown} not found at ${filePath} — the checker has nothing to read`);
  }
  try {
    return io.readFile(filePath);
  } catch (error) {
    throw new FailClosed(`${shown} could not be read: ${messageOf(error)}`);
  }
}

/**
 * A `pnpm` block in the root `package.json` is an ERROR, not a finding to check:
 * pnpm 11 reads dependency-resolution settings from `pnpm-workspace.yaml` only
 * and ignores this block entirely, so whatever it holds resolves nothing while
 * reading as live mitigation.
 */
function checkPackageJsonBlock(io: Io, packageJsonPath: string, report: CheckReport): void {
  const text = readRequired(io, packageJsonPath, 'package.json');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new FailClosed(`package.json is unparseable: ${messageOf(error)}`);
  }
  const pnpmBlock = (parsed as { pnpm?: Record<string, unknown> }).pnpm;
  if (typeof pnpmBlock !== 'object' || pnpmBlock === null) return;

  for (const field of ['overrides', 'peerDependencyRules'] as const) {
    if (pnpmBlock[field] === undefined) continue;
    report.errors.push(
      `package.json carries \`pnpm.${field}\` — pnpm 11 reads dependency-resolution settings ` +
        'from pnpm-workspace.yaml ONLY and ignores this block, so it suppresses nothing while ' +
        `reading as active mitigation. Move it to pnpm-workspace.yaml's top-level \`${field}\`.`,
    );
  }
}

/**
 * Repair whatever an uncatchable death left behind, and say so.
 *
 * Idempotent: if the file already matches its backup the previous run got as far
 * as its own restore and only the cleanup was lost, so the backup is removed and
 * the file is left exactly as it is.
 */
function recoverInterrupted(root: string, files: string[], io: Io, report: CheckReport): void {
  for (const file of files) {
    const backupPath = file + BACKUP_EXT;
    if (!io.exists(backupPath)) continue;

    const shown = relative(root, file);
    let saved: string;
    try {
      saved = io.readFile(backupPath);
    } catch (error) {
      report.errors.push(
        `${shown}${BACKUP_EXT} exists — a previous run died inside the probe window — but it ` +
          `could not be read to recover from: ${messageOf(error)}. ${shown} may still be the ` +
          'stripped probe copy. Resolve this by hand before trusting any verdict.',
      );
      continue;
    }

    const current = io.exists(file) ? tryRead(io, file) : null;
    if (current === saved) {
      io.removeFile(backupPath);
      report.notes.push(
        `Removed a leftover ${shown}${BACKUP_EXT}. ${shown} itself already matched it, so the ` +
          'interrupted run had restored the file and only lost its cleanup — nothing was wrong.',
      );
      continue;
    }

    io.writeFile(file, saved);
    io.removeFile(backupPath);
    report.notes.push(
      `RECOVERED ${shown} from ${shown}${BACKUP_EXT}. A previous run was killed inside the probe ` +
        'window and left the STRIPPED copy on disk — without its `overrides` key, its entries, ' +
        'and the RETIRE justification comments each one carries. The original is back; run ' +
        '`git diff` to confirm before doing anything else.',
    );
  }
}

function tryRead(io: Io, file: string): string | null {
  try {
    return io.readFile(file);
  } catch {
    return null;
  }
}

function backup(io: Io, files: string[]): void {
  for (const file of files) io.copyFile(file, file + BACKUP_EXT);
}

function restore(io: Io, files: string[]): void {
  for (const file of files) {
    if (io.exists(file + BACKUP_EXT)) io.copyFile(file + BACKUP_EXT, file);
  }
}

/** Remove lockfiles a probe created that were not there when the run began. */
function discardCreated(io: Io, absentAtStart: string[]): void {
  for (const file of absentAtStart) {
    if (io.exists(file)) io.removeFile(file);
  }
}

function cleanup(io: Io, files: string[]): void {
  for (const file of files) {
    if (io.exists(file + BACKUP_EXT)) io.removeFile(file + BACKUP_EXT);
  }
}

/** pnpm's progress chatter, which says nothing about why a resolution failed. */
const NOISE = /^(Progress:|Scope:|Packages:|Lockfile is|Already up to date|\.+\s|WARN\b)/;

/**
 * The line that says WHY. pnpm leads with progress counters and puts the real
 * diagnosis several lines down, so "the first non-empty line" reports noise.
 */
export function diagnosticLine(text: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const diagnostic = lines.find((l) => /ERR_PNPM|unmet peer|^ERROR\b/.test(l));
  if (diagnostic !== undefined) {
    const detail = lines.find((l) => l.includes('unmet peer'));
    return detail !== undefined && detail !== diagnostic ? `${diagnostic} — ${detail}` : diagnostic;
  }
  return lines.find((l) => !NOISE.test(l)) ?? lines[0] ?? '(no output)';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
