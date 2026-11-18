/**
 * The packer CI's acceptance matrices come from: every file runs in exactly one entry, the lanes never share one, and
 * each entry stays under the bound unless one file alone is heavier.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PRIVATE_LANE_FILES } from '../acceptance/harness/lanes.js';
import { runRecord } from './acceptance-inventory.js';
import {
  fleetFiles,
  fullRunFiles,
  parseSelection,
  groups,
  matrix,
  pack,
  parityMatrix,
  readDurations,
  suiteFiles,
  HERMES_FILE,
  HOSTED_FILES,
  VISUAL_FILE,
  weigh,
} from './acceptance-shards.mjs';

const scratch = mkdtempSync(path.join(tmpdir(), 'cga-acceptance-shards-unit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const t = (name: string) => `acceptance/tests/${name}.acceptance.test.ts`;

/** Every file of a matrix, entry by entry. */
function filesOf(m: { include: { files: string }[] }): string[] {
  return m.include.flatMap((e) => e.files.split(' '));
}

describe('pack', () => {
  it('keeps every entry at or under the bound, with the fewest entries first-fit decreasing finds', () => {
    const entries = pack(
      [
        { file: 'a', seconds: 100 },
        { file: 'b', seconds: 80 },
        { file: 'c', seconds: 70 },
        { file: 'd', seconds: 30 },
        { file: 'e', seconds: 20 },
      ],
      175,
    );
    expect(entries).toEqual([
      { files: ['a', 'c'], seconds: 170 },
      { files: ['b', 'd', 'e'], seconds: 130 },
    ]);
  });

  it('gives a file heavier than the bound an entry of its own', () => {
    const entries = pack(
      [
        { file: 'heavy', seconds: 400 },
        { file: 'x', seconds: 10 },
        { file: 'y', seconds: 10 },
      ],
      175,
    );
    expect(entries).toEqual([
      { files: ['heavy'], seconds: 400 },
      { files: ['x', 'y'], seconds: 20 },
    ]);
  });

  it('refuses a bound that is not a positive number', () => {
    expect(() => pack([], 0)).toThrow(/positive/);
    expect(() => pack([], Number.NaN)).toThrow(/positive/);
  });
});

describe('weigh', () => {
  it('gives an unmeasured file the median of the measured ones', () => {
    expect(weigh(['a', 'b', 'c', 'new'], { a: 10, b: 30, c: 50 })).toEqual([
      { file: 'a', seconds: 10, measured: true },
      { file: 'b', seconds: 30, measured: true },
      { file: 'c', seconds: 50, measured: true },
      { file: 'new', seconds: 30, measured: false },
    ]);
  });

  it('weighs every file 1 when none is measured, so the bound splits by count', () => {
    expect(weigh(['a', 'b'], {}).map((w) => w.seconds)).toEqual([1, 1]);
  });
});

describe('groups and matrix', () => {
  const files = [
    t('structure-a'),
    t('structure-b'),
    t('run-root-checks'),
    t('build-root'),
    VISUAL_FILE,
    HERMES_FILE,
    PRIVATE_LANE_FILES[0]!,
    PRIVATE_LANE_FILES[1]!,
  ];

  it('structure mode packs the structure files alone, every one exactly once', () => {
    const m = matrix('structure', 175, files, { [t('structure-a')]: 100, [t('structure-b')]: 100 });
    expect(filesOf(m).sort()).toEqual([t('structure-a'), t('structure-b')]);
    expect(m.include.map((e) => e.lane)).toEqual(['shared', 'shared']);
  });

  it('run mode leaves out the structure files and the hosted files, and keeps the lanes apart', () => {
    const m = matrix('run', 10_000, files, {});
    expect(filesOf(m).sort()).toEqual(
      [t('run-root-checks'), t('build-root'), PRIVATE_LANE_FILES[0]!, PRIVATE_LANE_FILES[1]!].sort(),
    );
    for (const entry of m.include) {
      const inPrivate = entry.files.split(' ').map((f) => PRIVATE_LANE_FILES.includes(f));
      expect(new Set(inPrivate).size, entry.name).toBe(1);
      expect(entry.lane).toBe(inPrivate[0] ? 'private' : 'shared');
    }
    expect(m.include.map((e) => e.name)).toEqual(['shared-1', 'private-1']);
  });

  it('drops a measured file that is no longer on disk', () => {
    const m = matrix('structure', 175, [t('structure-a')], { [t('structure-a')]: 5, [t('structure-gone')]: 5 });
    expect(filesOf(m)).toEqual([t('structure-a')]);
  });

  it('parity mode leads with one checks entry holding no file, then the structure entries', () => {
    const m = parityMatrix(175, files, { [t('structure-a')]: 100, [t('structure-b')]: 100 });
    expect(m.include.map((e) => [e.name, e.kind])).toEqual([
      ['checks', 'checks'],
      ['structure-1', 'structure'],
      ['structure-2', 'structure'],
    ]);
    expect(m.include[0]!.files).toBe('');
    expect(filesOf({ include: m.include.slice(1) }).sort()).toEqual([t('structure-a'), t('structure-b')]);
  });

  it('a full run holds the run files and the hosted files, never a structure file', () => {
    expect(fullRunFiles(files)).toEqual(
      [
        t('run-root-checks'),
        t('build-root'),
        VISUAL_FILE,
        HERMES_FILE,
        PRIVATE_LANE_FILES[0]!,
        PRIVATE_LANE_FILES[1]!,
      ].sort(),
    );
  });

  it('refuses an unknown mode', () => {
    expect(() => groups('nightly', files)).toThrow(/unknown mode/);
  });

  it('places every file of the real suite in exactly one entry of one mode, the hosted files in none', () => {
    const real = suiteFiles();
    const all = [...filesOf(matrix('run', 600, real, {})), ...filesOf(matrix('structure', 175, real, {}))];
    expect(all.length).toBe(new Set(all).size);
    expect(all.sort()).toEqual(real.filter((f) => !HOSTED_FILES.includes(f)).sort());
    for (const hosted of HOSTED_FILES) expect(real).toContain(hosted);
  });
});

describe('readDurations', () => {
  function root(doc: unknown): string {
    const dir = mkdtempSync(path.join(scratch, 'root-'));
    mkdirSync(path.join(dir, 'acceptance'));
    writeFileSync(path.join(dir, 'acceptance', 'durations.json'), JSON.stringify(doc));
    return dir;
  }

  it('reads the files map', () => {
    expect(readDurations(root({ files: { [t('a')]: 1.5 } }))).toEqual({ [t('a')]: 1.5 });
  });

  it('refuses a missing map or a weight that is not a positive number', () => {
    expect(() => readDurations(root({}))).toThrow(/no "files"/);
    expect(() => readDurations(root({ files: { [t('a')]: 0 } }))).toThrow(/not a positive number/);
    expect(() => readDurations(root({ files: { [t('a')]: '3' } }))).toThrow(/not a positive number/);
  });

  it('reads an estimate marked unmeasured as a weight, and refuses a mark with no figure or no reason', () => {
    const files = { [t('a')]: 2, [t('b')]: 40 };
    expect(readDurations(root({ files, unmeasured: { [t('b')]: 'failed at its gate' } }))).toEqual(files);
    expect(() => readDurations(root({ files, unmeasured: { [t('c')]: 'x' } }))).toThrow(/no figure/);
    expect(() => readDurations(root({ files, unmeasured: { [t('b')]: ' ' } }))).toThrow(/no reason/);
    expect(() => readDurations(root({ files, unmeasured: [] }))).toThrow(/not an object/);
  });

  it('the committed file reads, and every suite file has a figure', () => {
    const durations = readDurations();
    expect(suiteFiles().filter((f) => durations[f] === undefined)).toEqual([]);
  });
});

describe('a selection', () => {
  const suite = suiteFiles();
  const durations = readDurations();

  it('an empty selection packs no entry and no fleet file, so the planner sets run false', () => {
    expect(matrix('run', 1200, parseSelection('', suite), durations)).toEqual({ include: [] });
    expect(fleetFiles([])).toEqual([]);
  });

  it('a selection of everything packs every fleet file, and its ledgers record a full run', () => {
    const m = matrix('run', 1200, parseSelection(suite.join(' '), suite), durations);
    expect(filesOf(m).sort()).toEqual(fleetFiles(suite));
    const ran = [...filesOf(m), ...HOSTED_FILES];
    const ledger = Object.fromEntries(ran.map((f) => [f, { ciStepsDiscovered: [], ciStepsExecuted: [], copies: 0, copyMs: 0, copiesByTest: {}, testsPassed: 1 }]));
    expect(runRecord([ledger], fullRunFiles(suite), 'a'.repeat(40))).toEqual({ full: true, tree: 'a'.repeat(40), missing: [] });
  });

  it('a partial selection packs its fleet files alone, and its ledgers record a partial run', () => {
    const picked = [t('run-worker-checks'), t('run-ci-execution'), t('structure-lint-scripts')];
    const m = matrix('run', 1200, parseSelection(picked.join(' '), suite), durations);
    expect(filesOf(m).sort()).toEqual([t('run-ci-execution'), t('run-worker-checks')]);
    const ledger = Object.fromEntries(filesOf(m).map((f) => [f, { ciStepsDiscovered: [], ciStepsExecuted: [], copies: 0, copyMs: 0, copiesByTest: {}, testsPassed: 1 }]));
    expect(runRecord([ledger], fullRunFiles(suite), 'a'.repeat(40)).full).toBe(false);
  });

  it('refuses a selected file the suite does not hold', () => {
    expect(() => parseSelection(`${t('run-worker-checks')} ${t('run-gone')}`, suite)).toThrow(/run-gone/);
  });
});
