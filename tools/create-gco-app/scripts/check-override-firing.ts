#!/usr/bin/env tsx

/**
 * Staleness check for an `osv-scanner.toml` exception ledger.
 *
 * osv-scanner emits a positive line for every `[[PackageOverrides]]` entry it
 * actually applies:
 *
 *   ignoring license for package npm/caniuse-lite/1.0.30001806
 *   overriding license for package Go/stdlib/1.26.2 with BSD-3-Clause
 *
 * An entry that fires no line is suppressing nothing — a typo'd name, or a
 * package since removed. It sits inert forever while reading as active policy,
 * which is the exact "green but proving nothing" failure the licence gate
 * exists to remove. This script turns that into a check that can fail.
 *
 * WHICH ENTRIES MUST FIRE DEPENDS ON THE REGION. `osv-scanner.toml` is split by
 * marker comments into a template-managed region and a hand-authored one, and
 * they are proven correct three different ways:
 *
 *   - generated first-party (`@galanov-and-co/*`, above the marker) — NOT
 *     checked here. Deliberately over-emitted: the whole scaffold catalog is
 *     rendered regardless of what a given project installs, so a correct
 *     project fires lines for only the subset it consumes, and in `gco-devkit`
 *     none of them can ever fire because first-party packages resolve as
 *     workspace links, which osv-scanner skips entirely. Proven instead by
 *     name-set equality against the catalog, in the scaffolder's own tests.
 *   - baseline third-party (above the marker, everything not first-party) —
 *     checked. These were derived FROM a full-fat scan, so on a full-fat
 *     `--published` scaffold every one of them is present in the graph by
 *     construction. They are in no catalog, so without this check they would be
 *     covered by neither the name-set equality check nor the hand-authored one.
 *   - hand-authored (below the marker) — checked. `portfolio/rules/devops/licenses.md`
 *     §6 requires each to fire on the run that adds it.
 *
 * Run against a FULL-FAT scaffold. A narrower one legitimately fails to install
 * some baseline packages, and this would report them as stale.
 *
 * Usage:
 *   tsx scripts/check-override-firing.ts --config <osv-scanner.toml> --log <scan output> \
 *     [--region baseline|hand-authored|all]   (default: all)
 */

import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseToml } from 'smol-toml';

const FIRST_PARTY_SCOPE = '@galanov-and-co/';

const BEGIN_MARKER = '# --- BEGIN template-managed overrides';
const END_MARKER = '# --- END template-managed overrides';

export type Region = 'baseline' | 'hand-authored';

export interface LedgerEntry {
  name: string;
  /** The output line this entry is expected to produce. */
  expects: 'ignoring' | 'overriding';
  region: Region | 'generated-first-party';
}

export interface FiredLine {
  verb: 'ignoring' | 'overriding';
  ecosystem: string;
  name: string;
  version: string;
}

/**
 * Parse the override-applied lines out of a scan log.
 *
 * The ecosystem segment is captured, never assumed: npm entries emit `npm/…`
 * and Go entries emit `Go/…`. A pattern anchored on `npm/` would silently never
 * match a Go entry — the same class of bug in the checker as in the ledger.
 *
 * Package names contain slashes themselves (`@sentry/cli-darwin`,
 * `github.com/opencontainers/go-digest`), so the name is taken greedily and the
 * version is the final segment.
 */
export function parseFiredLines(log: string): FiredLine[] {
  const pattern =
    /^(ignoring|overriding) license for package ([^/\s]+)\/(.+)\/([^/\s]+?)(?: with .+)?$/;

  const fired: FiredLine[] = [];
  for (const raw of log.split('\n')) {
    const match = pattern.exec(raw.trim());
    if (!match) continue;
    fired.push({
      verb: match[1] as FiredLine['verb'],
      ecosystem: match[2]!,
      name: match[3]!,
      version: match[4]!,
    });
  }
  return fired;
}

interface RawOverride {
  name?: unknown;
  license?: { ignore?: unknown; override?: unknown };
}

function parseRegionEntries(
  slice: string,
  region: LedgerEntry['region'],
): LedgerEntry[] {
  const parsed = parseToml(slice) as { PackageOverrides?: RawOverride[] };
  return (parsed.PackageOverrides ?? []).map((entry) => ({
    name: String(entry.name),
    expects: Array.isArray(entry.license?.override)
      ? ('overriding' as const)
      : ('ignoring' as const),
    region,
  }));
}

/**
 * Split the ledger into its three proof regions. Each region's slice is itself
 * valid TOML (a run of `[[PackageOverrides]]` tables), so each is parsed on its
 * own rather than reconstructing positions from a whole-document parse.
 *
 * The region slices must account for EVERY entry in the document. An entry
 * outside them — above the BEGIN marker, say — would otherwise vanish from the
 * parse and escape this check forever while reading as active policy. That is
 * unreachable in scaffolder output, where the whole ledger is generated between
 * the markers, but entirely reachable in the hand-maintained mirrors that
 * `gco-devkit`, `gco-wiki`, and scaffolded repos keep, which is exactly where
 * this script is pointed.
 */
export function readLedger(toml: string): LedgerEntry[] {
  const beginAt = toml.indexOf(BEGIN_MARKER);
  const endAt = toml.indexOf(END_MARKER);

  if (beginAt < 0 || endAt < beginAt) {
    throw new Error(
      'osv-scanner.toml is missing the template-managed boundary markers — ' +
        'without them the generated block cannot be told from hand-authored entries.',
    );
  }

  const templateManaged = parseRegionEntries(
    toml.slice(beginAt, endAt),
    'baseline',
  ).map((entry) =>
    entry.name.startsWith(FIRST_PARTY_SCOPE)
      ? { ...entry, region: 'generated-first-party' as const }
      : entry,
  );

  const handAuthored = parseRegionEntries(toml.slice(endAt), 'hand-authored');
  const entries = [...templateManaged, ...handAuthored];

  const whole = parseRegionEntries(toml, 'baseline');
  if (whole.length !== entries.length) {
    const placed = new Set(entries.map((entry) => entry.name));
    const orphans = whole
      .map((entry) => entry.name)
      .filter((name) => !placed.has(name));
    throw new Error(
      `osv-scanner.toml has ${whole.length} [[PackageOverrides]] entr(ies) but only ` +
        `${entries.length} fall inside a marked region. Entries outside the markers are ` +
        `never checked and suppress silently — move them below the END marker: ` +
        `${orphans.length > 0 ? orphans.join(', ') : '(duplicate names — cannot list)'}`,
    );
  }

  return entries;
}

export interface StaleEntry {
  entry: LedgerEntry;
  /** Set when the entry fired, but with the other verb. */
  firedInstead?: FiredLine;
}

export function findStale(
  entries: LedgerEntry[],
  fired: FiredLine[],
  regions: Region[],
): StaleEntry[] {
  const stale: StaleEntry[] = [];

  for (const entry of entries) {
    if (!regions.includes(entry.region as Region)) continue;

    const matches = fired.filter((line) => line.name === entry.name);
    if (matches.length === 0) {
      stale.push({ entry });
      continue;
    }
    // An `ignore` entry that emitted `overriding` (or the reverse) means the
    // ledger and the scanner disagree about what the entry does.
    if (!matches.some((line) => line.verb === entry.expects)) {
      stale.push({ entry, firedInstead: matches[0] });
    }
  }

  return stale;
}

export function parseArgs(argv: string[]): {
  config: string;
  log: string;
  regions: Region[];
} {
  let config: string | undefined;
  let log: string | undefined;
  let region = 'all';

  // A flag whose value is missing must fail, never fall back. Silently
  // defaulting `--region` to `all` would widen the check without saying so;
  // defaulting the other way would narrow it, which is worse.
  const requireValue = (arg: string, value: string | undefined): string => {
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`${arg} requires a value`);
    }
    return value;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = argv[i + 1];
    if (arg === '--config') {
      config = requireValue(arg, next);
      i++;
    } else if (arg === '--log') {
      log = requireValue(arg, next);
      i++;
    } else if (arg === '--region') {
      region = requireValue(arg, next);
      i++;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!config || !log) {
    throw new Error(
      'Usage: check-override-firing.ts --config <osv-scanner.toml> --log <scan output> ' +
        '[--region baseline|hand-authored|all]',
    );
  }
  if (!['baseline', 'hand-authored', 'all'].includes(region)) {
    throw new Error(`Unknown region: ${region}`);
  }

  const regions: Region[] =
    region === 'all' ? ['baseline', 'hand-authored'] : [region as Region];

  return { config, log, regions };
}

/**
 * Describe what the run covered and, just as importantly, what it did NOT.
 *
 * Exported so the wording is testable: folding non-coverage into the exempt
 * count, or naming the wrong region as skipped, both claim coverage that was
 * never performed — the exact failure this script exists to catch, in its own
 * reporting. The remedy names the skipped region rather than always suggesting
 * `--region all`, which is wrong for a generated ledger whose baseline half is
 * over-emitted by design.
 */
export function summariseCoverage(
  entries: readonly LedgerEntry[],
  regions: readonly Region[],
): string[] {
  const exempt = entries.filter(
    (entry) => entry.region === 'generated-first-party',
  ).length;
  const skipped = entries.filter(
    (entry): entry is LedgerEntry & { region: Region } =>
      entry.region !== 'generated-first-party' &&
      !regions.includes(entry.region),
  );
  const skippedRegions = [...new Set(skipped.map((entry) => entry.region))].sort();

  const notes = [`${exempt} generated first-party exempt (over-emitted by design)`];
  if (skipped.length > 0) {
    notes.push(
      `${skipped.length} ${skippedRegions.join(' + ')} NOT CHECKED ` +
        `(pass --region ${skippedRegions.join(' or --region ')} to include)`,
    );
  }
  return notes;
}

async function main(): Promise<void> {
  const { config, log, regions } = parseArgs(process.argv.slice(2));

  const entries = readLedger(await readFile(config, 'utf-8'));
  const fired = parseFiredLines(await readFile(log, 'utf-8'));
  const checked = entries.filter((entry) =>
    regions.includes(entry.region as Region),
  );

  if (checked.length === 0) {
    console.error(
      `No entries in region(s) ${regions.join(', ')} — nothing was checked. ` +
        'A vacuous pass is not a pass.',
    );
    process.exit(1);
  }
  if (fired.length === 0) {
    console.error(
      'The scan log contains no "ignoring/overriding license for package" lines at all. ' +
        'Either the scan did not run with --licenses, or the config was rejected.',
    );
    process.exit(1);
  }

  const stale = findStale(entries, fired, regions);

  // Report exemption and non-coverage as the different things they are. Folding
  // both into one "exempt" count claims coverage that was never performed: under
  // `--region baseline`, hand-authored entries are skipped because they were not
  // ASKED for, not because anything proves them correct.
  // Name the regions actually skipped rather than assuming which one it was. The
  // skipped region is whichever was not asked for, and under `--region baseline`
  // that is hand-authored while under `--region hand-authored` it is baseline --
  // reporting one as the other claims coverage of the wrong half. The remedy names
  // those regions rather than always suggesting `--region all`, which is wrong for
  // a generated ledger (its baseline half is over-emitted by design).
  const notes = summariseCoverage(entries, regions);

  console.log(
    `Checked ${checked.length} override(s) in region(s) ${regions.join(', ')} ` +
      `against ${fired.length} fired line(s); ${notes.join(', ')}.`,
  );

  if (stale.length > 0) {
    console.error(`\n${stale.length} override(s) fired nothing:\n`);
    for (const { entry, firedInstead } of stale) {
      console.error(
        firedInstead
          ? `  ${entry.name} [${entry.region}] — expected "${entry.expects}", got "${firedInstead.verb}"`
          : `  ${entry.name} [${entry.region}] — no matching line; misspelled or no longer in the graph`,
      );
    }
    console.error(
      '\nAn override that suppresses nothing is stale policy. Correct the name or delete the entry.',
    );
    process.exit(1);
  }

  console.log('Every checked override produced its matching line.');
}

// Only run when invoked directly, so the parsers above stay unit-testable.
//
// Both sides are realpath'd. When this runs as an installed `bin`, argv[1] is
// the `node_modules/.bin` SYMLINK while `import.meta.url` is the real file — a
// plain path compare fails there, and the script exits 0 having done nothing.
// That is the silent-green failure this whole script exists to catch, so it is
// not allowed to happen in the script's own bootstrap.
const realpathOrEmpty = (target: string): string => {
  try {
    return realpathSync(target);
  } catch {
    return '';
  }
};

const entrypoint = process.argv[1] ? realpathOrEmpty(process.argv[1]) : '';
if (entrypoint !== '' && entrypoint === realpathOrEmpty(fileURLToPath(import.meta.url))) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
