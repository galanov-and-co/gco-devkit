/**
 * structure structural — the emitted Semgrep `scan-paths` names only roots that EXIST.
 *
 * WHY THIS FILE EXISTS. Nothing else executes the emitted value. `run-root-checks`
 * runs `pnpm run scan:semgrep` with NO arguments, so semgrep falls back to its own
 * default (the working directory) and the list the scaffolder wrote into
 * `.github/workflows/semgrep.yml` is never passed to anything. The only place it is
 * ever used is a scaffolded project's CI, in a repository nobody here runs.
 *
 * That gap is what let a real defect live: the template emitted `utils/`
 * unconditionally, and no scaffold shape has ever contained a top-level `utils/`.
 * Measured against `semgrep/semgrep:1.163.0`, an invalid scanning root is FATAL, not
 * skipped — `Invalid scanning root: utils`, exit 2, `paths.scanned: []` — and the
 * `scan:semgrep` wrapper of the day swallowed that exit code, so the job reported
 * GREEN having scanned nothing. Every scaffolded project carried a fake Semgrep gate.
 *
 * THIS ASSERTS, for every §9 scenario:
 *  - `jobs.semgrep.with.scan-paths` is present and non-empty;
 *  - every whitespace-separated token resolves to a path that EXISTS inside the
 *    generated project, and stays inside it.
 *
 * The template currently emits `.`, so both assertions pass trivially. That is
 * intended, not a weakness: the guard is here so a future change back to a derived
 * list cannot reintroduce an invalid scanning root silently. The negatives below
 * keep it from being vacuous in the meantime — they prove the resolver rejects the
 * exact token that caused the original defect.
 *
 * §6.4 no-op guard — asserts a caller was found in EVERY scenario, so a scenario
 * that stopped emitting the workflow shows up as a failure rather than as zero
 * tokens checked.
 */

import { stat } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaCreate,
  readYamlFile,
  SCENARIOS,
  type GeneratedScaffold,
} from '../harness/index.js';

const CALLER = '.github/workflows/semgrep.yml';

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

/** The caller's `jobs.semgrep.with.scan-paths`, or `undefined` if absent. */
function readScanPaths(doc: unknown): string | undefined {
  const job = asRecord(asRecord(asRecord(doc)?.['jobs'])?.['semgrep']);
  const value = asRecord(job?.['with'])?.['scan-paths'];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Every token in a `scan-paths` value that does NOT resolve to an existing path
 * inside `projectDir`. A token that escapes the project root counts as unresolved
 * too — semgrep would either fail on it or scan something the project does not own.
 */
async function unresolvedRoots(
  projectDir: string,
  scanPaths: string,
): Promise<string[]> {
  const bad: string[] = [];
  for (const token of scanPaths.split(/\s+/).filter((t) => t.length > 0)) {
    const resolved = path.resolve(projectDir, token);
    const inside =
      resolved === projectDir || resolved.startsWith(projectDir + path.sep);
    if (!inside) {
      bad.push(`${token} (escapes the project root)`);
      continue;
    }
    try {
      await stat(resolved);
    } catch {
      bad.push(token);
    }
  }
  return bad;
}

describe('structure — the emitted Semgrep scan-paths name only existing roots (all scenarios) [structure]', () => {
  const scaffolds = new Map<string, GeneratedScaffold>();
  const scanPathsBySlug = new Map<string, string | undefined>();
  const unresolvedBySlug = new Map<string, string[]>();

  beforeAll(async () => {
    for (const scenario of SCENARIOS) {
      const scaffold = await generateViaCreate(scenario, {
        generateLockfile: false,
      });
      scaffolds.set(scenario.slug, scaffold);

      let scanPaths: string | undefined;
      try {
        scanPaths = readScanPaths(await readYamlFile(scaffold.projectDir, CALLER));
      } catch {
        // Absent or unparseable — reported by the per-scenario assertion below.
        scanPaths = undefined;
      }
      scanPathsBySlug.set(scenario.slug, scanPaths);
      unresolvedBySlug.set(
        scenario.slug,
        scanPaths ? await unresolvedRoots(scaffold.projectDir, scanPaths) : [],
      );
    }
  }, 10 * 60_000);

  afterAll(async () => {
    for (const scaffold of scaffolds.values()) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  for (const scenario of SCENARIOS) {
    it(`${scenario.slug} — every scan-paths token exists in the generated project`, () => {
      const scanPaths = scanPathsBySlug.get(scenario.slug);
      expect(
        scanPaths,
        `${scenario.slug}: ${CALLER} declares no jobs.semgrep.with.scan-paths — ` +
          'the reusable passes this straight through as semgrep positional ' +
          'targets, so an absent value is not a default, it is a broken caller',
      ).toBeDefined();
      expect(
        (scanPaths ?? '').trim().length,
        `${scenario.slug}: scan-paths is empty`,
      ).toBeGreaterThan(0);

      const unresolved = unresolvedBySlug.get(scenario.slug) ?? [];
      expect(
        unresolved,
        `${scenario.slug}: scan-paths names ${unresolved.length} root(s) that do NOT ` +
          `exist in the generated project: ${unresolved.join(', ')}.\n` +
          'An invalid scanning root is FATAL to semgrep, not skipped ' +
          '(`Invalid scanning root: <x>`, exit 2, paths.scanned: []) — so this ' +
          'scaffold would ship a Semgrep job that scans NOTHING. Emit only roots the ' +
          'scaffolder actually writes for this shape; `.` is always valid.',
      ).toEqual([]);
    });
  }

  it('no-op guard — a semgrep caller with a scan-paths value was found in EVERY scenario', () => {
    const missing = [...scanPathsBySlug.entries()]
      .filter(([, v]) => v === undefined)
      .map(([slug]) => slug);
    expect(
      missing,
      `scenarios emitting no readable ${CALLER}: ${missing.join(', ')} — with none ` +
        'read, the per-scenario token loops above check nothing',
    ).toEqual([]);
    expect(scanPathsBySlug.size).toBe(SCENARIOS.length);
  });

  it('negative — the resolver rejects the `utils/` root that caused the original defect', async () => {
    // Run against a REAL scaffold, so this proves the resolver and not a mock.
    const scaffold = scaffolds.get(SCENARIOS[0]!.slug)!;
    expect(await unresolvedRoots(scaffold.projectDir, 'utils/')).toEqual(['utils/']);
    // …and a mixed list reports only the bad token, so a real failure names the
    // offender rather than the whole list.
    expect(await unresolvedRoots(scaffold.projectDir, '. utils/')).toEqual(['utils/']);
    // The value actually shipped is clean.
    expect(await unresolvedRoots(scaffold.projectDir, '.')).toEqual([]);
  });

  it('negative — a token escaping the project root is unresolved even when it exists', async () => {
    const scaffold = scaffolds.get(SCENARIOS[0]!.slug)!;
    // `..` exists on disk (it is the scenario dir) but is not the project's to scan.
    expect(await unresolvedRoots(scaffold.projectDir, '..')).toEqual([
      '.. (escapes the project root)',
    ]);
  });
});
