/**
 * Unit coverage for the ledger staleness checker.
 *
 * The checker itself can only run against a `--published` full-fat scaffold, so
 * it never executes in devkit CI. Its PARSING does run here, which is the half
 * that can be silently wrong: a line pattern anchored on `npm/` would never
 * match a Go entry and would report every Go override as firing nothing — or,
 * worse, a name pattern that over-matches would report a stale entry as fine.
 * That is the same bug in the checker as in the ledger, so it is pinned here
 * with real osv-scanner output lines.
 */

import { describe, it, expect } from 'vitest';
import {
  findStale,
  parseArgs,
  parseFiredLines,
  readLedger,
  type Region,
  summariseCoverage,
} from './check-override-firing.js';

// Verbatim osv-scanner v2.3.8 output.
const REAL_LOG = `
Scanning dir ./
ignoring license for package npm/@galanov-and-co/capture-animation/2.0.1
ignoring license for package npm/@sentry/cli-darwin/2.58.4
ignoring license for package npm/caniuse-lite/1.0.30001806
overriding license for package npm/exit/0.1.2 with MIT
overriding license for package Go/stdlib/1.26.2 with BSD-3-Clause
overriding license for package Go/github.com/opencontainers/go-digest/1.0.0 with Apache-2.0
Total 17 packages affected by 24 known vulnerabilities.
`;

const LEDGER = `
# --- BEGIN template-managed overrides (generated first-party + baseline; do not hand-edit) ---

[[PackageOverrides]]
name = "@galanov-and-co/capture-animation"
license.ignore = true
reason = "First-party, private registry."

[[PackageOverrides]]
name = "@galanov-and-co/never-installed"
license.ignore = true
reason = "First-party, private registry. Inert here by design."

[[PackageOverrides]]
name = "caniuse-lite"
license.ignore = true
reason = "CC-BY-4.0 dataset."

[[PackageOverrides]]
name = "stdlib"
license.override = ["BSD-3-Clause"]
reason = "Go standard library."

# --- END template-managed overrides. Hand-authored entries below. ---

[[PackageOverrides]]
name = "exit"
license.override = ["MIT"]
reason = "MIT via the deprecated licenses array."
`;

const ALL: Region[] = ['baseline', 'hand-authored'];

describe('parseFiredLines', () => {
  it('captures the ecosystem instead of assuming npm', () => {
    const fired = parseFiredLines(REAL_LOG);
    const ecosystems = [...new Set(fired.map((line) => line.ecosystem))].sort();

    // The whole point: Go entries emit `Go/…`, not `npm/…`.
    expect(ecosystems).toEqual(['Go', 'npm']);
  });

  it('reads scoped and path-shaped package names whole', () => {
    const byName = new Map(parseFiredLines(REAL_LOG).map((l) => [l.name, l]));

    // Package names contain slashes themselves — the version is the LAST
    // segment, not the second one.
    expect(byName.get('@sentry/cli-darwin')?.version).toBe('2.58.4');
    expect(byName.get('github.com/opencontainers/go-digest')?.version).toBe('1.0.0');
    expect(byName.get('github.com/opencontainers/go-digest')?.ecosystem).toBe('Go');
    expect(byName.get('@galanov-and-co/capture-animation')?.version).toBe('2.0.1');
  });

  it('distinguishes ignoring from overriding and skips non-override output', () => {
    const fired = parseFiredLines(REAL_LOG);

    expect(fired).toHaveLength(6);
    expect(fired.filter((l) => l.verb === 'ignoring')).toHaveLength(3);
    expect(fired.filter((l) => l.verb === 'overriding')).toHaveLength(3);
    // "Scanning dir" / "Total …" lines are not override lines.
    expect(fired.every((l) => l.name.length > 0)).toBe(true);
  });
});

describe('readLedger', () => {
  it('classifies entries by region, splitting first-party out of the managed block', () => {
    const byName = new Map(readLedger(LEDGER).map((e) => [e.name, e]));

    expect(byName.get('@galanov-and-co/capture-animation')?.region).toBe(
      'generated-first-party',
    );
    expect(byName.get('caniuse-lite')?.region).toBe('baseline');
    expect(byName.get('stdlib')?.region).toBe('baseline');
    expect(byName.get('exit')?.region).toBe('hand-authored');
  });

  it('derives the expected verb from the entry form', () => {
    const byName = new Map(readLedger(LEDGER).map((e) => [e.name, e]));

    expect(byName.get('caniuse-lite')?.expects).toBe('ignoring');
    expect(byName.get('stdlib')?.expects).toBe('overriding');
  });

  it('refuses a ledger with no boundary markers', () => {
    expect(() => readLedger('[[PackageOverrides]]\nname = "x"\n')).toThrow(
      /boundary markers/,
    );
  });

  it('refuses an entry that sits outside both marked regions', () => {
    // An entry above the BEGIN marker is invisible to a region-slice parse. It
    // would escape the staleness check forever while reading as active policy —
    // unreachable in scaffolder output, entirely reachable in the hand-maintained
    // mirrors this script is pointed at.
    const orphaned = `
[[PackageOverrides]]
name = "escapes-every-check"
license.ignore = true
reason = "Added above the marker by mistake."
${LEDGER}`;

    expect(() => readLedger(orphaned)).toThrow(/escapes-every-check/);
    expect(() => readLedger(orphaned)).toThrow(/outside the markers/);
  });
});

describe('findStale', () => {
  const entries = readLedger(LEDGER);
  const fired = parseFiredLines(REAL_LOG);

  it('passes a ledger whose checked entries all fired', () => {
    expect(findStale(entries, fired, ALL)).toEqual([]);
  });

  it('exempts the over-emitted first-party block', () => {
    // `@galanov-and-co/never-installed` fires nothing and must NOT be reported:
    // the generated block is emitted whole regardless of what is installed.
    const names = findStale(entries, fired, ALL).map((s) => s.entry.name);
    expect(names).not.toContain('@galanov-and-co/never-installed');
  });

  it('reports a misspelled baseline entry', () => {
    const typo = readLedger(LEDGER.replace('"caniuse-lite"', '"caniuse-liet"'));
    const stale = findStale(typo, fired, ALL);

    expect(stale.map((s) => s.entry.name)).toEqual(['caniuse-liet']);
    expect(stale[0]?.entry.region).toBe('baseline');
  });

  it('reports a Go entry that fired nothing — the npm-anchored blind spot', () => {
    const typo = readLedger(
      LEDGER.replace(
        '"stdlib"',
        '"github.com/opencontainers/go-digest-typo"',
      ),
    );
    const stale = findStale(typo, fired, ALL);

    expect(stale.map((s) => s.entry.name)).toEqual([
      'github.com/opencontainers/go-digest-typo',
    ]);
  });

  it('reports an entry whose form disagrees with what the scanner did', () => {
    // Declared as an ignore, but the scanner reported an override.
    const swapped = readLedger(
      LEDGER.replace(
        'name = "stdlib"\nlicense.override = ["BSD-3-Clause"]',
        'name = "stdlib"\nlicense.ignore = true',
      ),
    );
    const stale = findStale(swapped, fired, ALL);

    expect(stale).toHaveLength(1);
    expect(stale[0]?.entry.name).toBe('stdlib');
    expect(stale[0]?.firedInstead?.verb).toBe('overriding');
  });

  it('scopes to the requested region', () => {
    const typo = readLedger(LEDGER.replace('"exit"', '"exti"'));

    // The stale entry is hand-authored, so a baseline-only run must not see it.
    expect(findStale(typo, fired, ['baseline'])).toEqual([]);
    expect(findStale(typo, fired, ['hand-authored']).map((s) => s.entry.name)).toEqual(
      ['exti'],
    );
  });

  it('leaves hand-authored entries unchecked under --region baseline, not exempt', () => {
    // The distinction the summary line has to preserve: a baseline-only run
    // skips hand-authored entries because they were not ASKED for, which is not
    // the same as the first-party block being proven correct another way.
    // Counting them together reports coverage that never happened.
    const handAuthored = entries.filter((e) => e.region === 'hand-authored');
    const exempt = entries.filter((e) => e.region === 'generated-first-party');

    expect(handAuthored.length).toBeGreaterThan(0);
    expect(exempt.length).toBeGreaterThan(0);
    // Distinct populations — a single "skipped" count would conflate them.
    expect(handAuthored.map((e) => e.name)).not.toEqual(exempt.map((e) => e.name));
  });
});

describe('parseArgs', () => {
  const base = ['--config', 'a.toml', '--log', 'b.log'];

  it('defaults to checking every checkable region', () => {
    expect(parseArgs(base).regions).toEqual(['baseline', 'hand-authored']);
  });

  it('narrows to one region on request', () => {
    expect(parseArgs([...base, '--region', 'baseline']).regions).toEqual(['baseline']);
  });

  it('throws on a valueless flag rather than silently widening', () => {
    // `--region` with nothing after it used to fall back to `all`, quietly
    // checking more than asked. A flag with no value is a typo, not a default.
    expect(() => parseArgs([...base, '--region'])).toThrow(/--region requires a value/);
    // And a following flag is not a value.
    expect(() => parseArgs(['--config', '--log', 'b.log'])).toThrow(
      /--config requires a value/,
    );
  });

  it('rejects an unknown region and unknown options', () => {
    expect(() => parseArgs([...base, '--region', 'generated-first-party'])).toThrow(
      /Unknown region/,
    );
    expect(() => parseArgs([...base, '--verbose'])).toThrow(/Unknown option/);
  });

  it('requires both config and log', () => {
    expect(() => parseArgs(['--config', 'a.toml'])).toThrow(/Usage/);
  });
});

describe('summariseCoverage', () => {
  const entry = (region: string) => ({ name: 'p-' + region, region }) as never;
  const ledger = [
    entry('generated-first-party'),
    entry('generated-first-party'),
    entry('baseline'),
    entry('hand-authored'),
    entry('hand-authored'),
  ];

  it('names BASELINE as skipped when only hand-authored was asked for', () => {
    const notes = summariseCoverage(ledger, ['hand-authored']).join('; ');
    // The bug this guards: reporting the skipped half as "hand-authored"
    // regardless of which half it actually was.
    expect(notes).toContain('1 baseline NOT CHECKED');
    expect(notes).not.toContain('hand-authored NOT CHECKED');
    expect(notes).toContain('--region baseline');
  });

  it('names HAND-AUTHORED as skipped when only baseline was asked for', () => {
    const notes = summariseCoverage(ledger, ['baseline']).join('; ');
    expect(notes).toContain('2 hand-authored NOT CHECKED');
    expect(notes).toContain('--region hand-authored');
  });

  it('never suggests --region all, which is wrong for a generated ledger', () => {
    for (const regions of [['baseline'], ['hand-authored']] as const) {
      expect(summariseCoverage(ledger, [...regions]).join('; ')).not.toContain(
        '--region all',
      );
    }
  });

  it('reports no non-coverage when both regions were checked', () => {
    const notes = summariseCoverage(ledger, ['baseline', 'hand-authored']);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('2 generated first-party exempt');
  });

  it('counts first-party as exempt, never as unchecked', () => {
    const notes = summariseCoverage(ledger, ['baseline', 'hand-authored']).join('; ');
    expect(notes).not.toContain('generated-first-party NOT CHECKED');
  });
});
