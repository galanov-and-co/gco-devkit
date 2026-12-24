/**
 * The packer CI's acceptance matrices come from: every file runs in exactly one entry, the lanes never share one, and
 * each entry stays under the bound unless one file alone is heavier.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  parseArgs,
  readDurations,
  suiteFiles,
  HERMES_FILE,
  HOSTED_FILES,
  LOCAL_FILES,
  localFiles,
  localRunCommands,
  VISUAL_FILE,
  weigh,
} from './acceptance-shards.mjs';

const scratch = mkdtempSync(path.join(tmpdir(), 'cga-acceptance-shards-unit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const t = (name: string) => `acceptance/tests/${name}.acceptance.test.ts`;
/** The four image files that reserve 30 GB or more of free disk, more than a hosted runner has. */
const IMAGE_FILES = [t('run-d1-schema-from-source'), t('run-dev-image-start'), t('run-e2e-checks'), t('run-postgres-database')];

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
  // Two private-lane files that are not local files, so the fleet runs them.
  const [PRIVATE_A, PRIVATE_B] = PRIVATE_LANE_FILES.filter((f) => !LOCAL_FILES.includes(f)) as [string, string];
  const files = [
    t('structure-a'),
    t('structure-b'),
    t('run-root-checks'),
    t('build-root'),
    VISUAL_FILE,
    HERMES_FILE,
    PRIVATE_A,
    PRIVATE_B,
    t('run-e2e-checks'),
    t('run-postgres-database'),
  ];

  it('structure mode packs the structure files alone, every one exactly once', () => {
    const m = matrix('structure', 175, files, { [t('structure-a')]: 100, [t('structure-b')]: 100 });
    expect(filesOf(m).sort()).toEqual([t('structure-a'), t('structure-b')]);
    expect(m.include.map((e) => e.lane)).toEqual(['shared', 'shared']);
  });

  it('run mode leaves out the structure files and the hosted files, and keeps the lanes apart', () => {
    const m = matrix('run', 10_000, files, {});
    for (const local of LOCAL_FILES) expect(filesOf(m)).not.toContain(local);
    expect(filesOf(m).sort()).toEqual(
      [t('run-root-checks'), t('build-root'), PRIVATE_A, PRIVATE_B].sort(),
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

  it('parity mode puts the structure files in the checks entry while its wall stays under the bound', () => {
    // install 175 + checks 228 + 200 s of files = 603 s, under 900: one entry, one install.
    const m = parityMatrix(900, files, { [t('structure-a')]: 100, [t('structure-b')]: 100 }, { install: 175, checks: 228 });
    expect(m.include).toEqual([
      { name: 'checks', checks: true, lane: 'shared', files: `${t('structure-a')} ${t('structure-b')}`, seconds: 200 },
    ]);
  });

  it('parity mode opens a structure entry only for what the checks entry cannot hold', () => {
    // Room per entry: 600 - 175 = 425 s. The checks entry holds 228 + 150; the 300 s file opens structure-1.
    const m = parityMatrix(600, files, { [t('structure-a')]: 300, [t('structure-b')]: 150 }, { install: 175, checks: 228 });
    expect(m.include.map((e) => [e.name, e.checks, e.files])).toEqual([
      ['checks', true, t('structure-b')],
      ['structure-1', false, t('structure-a')],
    ]);
  });

  it('parity mode counts the install: a light tail joins an entry instead of paying an install of its own', () => {
    // gco-devkit#1340: at a 175 s bound that ignored the install, 24 s of files paid a ~230 s install alone.
    const durations = { [t('structure-a')]: 172, [t('structure-b')]: 172, [t('structure-c')]: 24 };
    const m = parityMatrix(900, [t('structure-a'), t('structure-b'), t('structure-c')], durations, {
      install: 175,
      checks: 228,
    });
    expect(m.include.map((e) => e.name)).toEqual(['checks']);
    expect(m.include[0]!.seconds).toBe(368);
  });

  it('parity mode gives a file too heavy for any entry an entry of its own', () => {
    const m = parityMatrix(500, files, { [t('structure-a')]: 400, [t('structure-b')]: 10 }, { install: 175, checks: 228 });
    expect(m.include.map((e) => [e.name, e.files])).toEqual([
      ['checks', t('structure-b')],
      ['structure-1', t('structure-a')],
    ]);
  });

  it('parity mode refuses a bound that cannot hold the checks entry, and costs that are not seconds', () => {
    expect(() => parityMatrix(400, files, {}, { install: 175, checks: 228 })).toThrow(/no room for the checks entry/);
    expect(() => parityMatrix(900, files, {}, { install: Number.NaN, checks: 228 })).toThrow(/install must be/);
  });

  it("packs the real suite at the planner's own figures: each structure file once, each entry under the bound", () => {
    // Read from the planner's step, so a re-derived figure is tested as committed. More entries are allowed: the
    // packer opens one by design once the structure tier outgrows the checks entry.
    const workflow = readFileSync(path.resolve(import.meta.dirname, '../../../.github/workflows/devkit-ci.yml'), 'utf8');
    const flags = /acceptance-shards\.mjs parity --bound (\d+) --install (\d+) --checks (\d+)/.exec(workflow);
    expect(flags, 'the planner step that packs the parity matrix').not.toBeNull();
    const [bound, install, checks] = flags!.slice(1).map(Number) as [number, number, number];
    const real = suiteFiles();
    const m = parityMatrix(bound, real, readDurations(), { install, checks });
    expect(m.include[0]).toMatchObject({ name: 'checks', checks: true });
    expect(m.include.slice(1).every((e) => !e.checks && /^structure-\d+$/.test(e.name))).toBe(true);
    expect(filesOf(m).filter(Boolean).sort()).toEqual(real.filter((f) => f.includes('/structure-')).sort());
    for (const entry of m.include) {
      const wall = install + (entry.checks ? checks : 0) + entry.seconds;
      const single = entry.files.split(' ').length === 1;
      expect(wall <= bound || (single && !entry.checks), `${entry.name}: ${wall} s against ${bound} s`).toBe(true);
    }
  });

  it('reads parity flags in any order and refuses a missing, repeated or unknown one', () => {
    expect(parseArgs(['parity', '--checks', '228', '--bound', '900', '--install', '175'])).toStrictEqual({
      mode: 'parity',
      bound: 900,
      install: 175,
      checks: 228,
      select: undefined,
    });
    expect(parseArgs(['run', '--bound', '1200'])).toStrictEqual({
      mode: 'run',
      bound: 1200,
      install: undefined,
      checks: undefined,
      select: undefined,
    });
    // #1341's selection: an empty one is a value, not a missing flag; parity takes none.
    expect(parseArgs(['run', '--select', '', '--bound', '1200'])).toMatchObject({ mode: 'run', bound: 1200, select: '' });
    expect(parseArgs(['run', '--bound', '1200', '--select', 'a b']).select).toBe('a b');
    expect(() => parseArgs(['parity', '--bound', '900', '--install', '175', '--checks', '228', '--select', ''])).toThrow(/usage/);
    expect(() => parseArgs(['run', '--bound', '1200', '--select'])).toThrow(/usage/);
    expect(() => parseArgs(['parity', '--bound', '900', '--install', '175'])).toThrow(/usage/);
    expect(() => parseArgs(['parity', '--bound', '900', '--bound', '900', '--install', '175', '--checks', '1'])).toThrow(/usage/);
    expect(() => parseArgs(['run', '--bound', '1200', '--install', '175'])).toThrow(/usage/);
    expect(() => parseArgs(['run', '--bound'])).toThrow(/usage/);
  });

  it('a full run holds the run files and the hosted files, never a structure file', () => {
    expect(fullRunFiles(files)).toEqual(
      [
        t('run-root-checks'),
        t('build-root'),
        VISUAL_FILE,
        HERMES_FILE,
        PRIVATE_A,
        PRIVATE_B,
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
    expect(all.sort()).toEqual(real.filter((f) => !HOSTED_FILES.includes(f) && !LOCAL_FILES.includes(f)).sort());
    for (const hosted of HOSTED_FILES) expect(real).toContain(hosted);
  });
});

describe('the local files', () => {
  it('are the four image files, each on disk, and no CI matrix or full CI run holds one', () => {
    const real = suiteFiles();
    expect([...LOCAL_FILES].sort()).toEqual(IMAGE_FILES);
    for (const local of LOCAL_FILES) expect(real).toContain(local);
    expect(fleetFiles(real).filter((f) => LOCAL_FILES.includes(f))).toEqual([]);
    expect(fullRunFiles(real).filter((f) => LOCAL_FILES.includes(f))).toEqual([]);
    for (const mode of ['run', 'structure']) {
      expect(filesOf(matrix(mode, 1200, real, readDurations())).filter((f) => LOCAL_FILES.includes(f))).toEqual([]);
    }
    const parity = parityMatrix(1440, real, readDurations(), { install: 220, checks: 274 });
    expect(filesOf(parity).filter((f) => LOCAL_FILES.includes(f))).toEqual([]);
  });

  it('a selection of local files alone packs no entry and no fleet file, so the planner sets run false', () => {
    const suite = suiteFiles();
    expect(matrix('run', 1200, parseSelection(LOCAL_FILES.join(' '), suite), readDurations())).toEqual({ include: [] });
    expect(fleetFiles([...LOCAL_FILES])).toEqual([]);
  });

  it('picks the local files out of a selection, in its order', () => {
    expect(localFiles([t('run-root-checks'), t('run-e2e-checks'), VISUAL_FILE, t('run-d1-schema-from-source')])).toEqual([
      t('run-e2e-checks'),
      t('run-d1-schema-from-source'),
    ]);
    expect(localFiles([t('run-root-checks')])).toEqual([]);
  });

  it("names one command per lane, each running that lane's local files with CI's capabilities and setup timeout", () => {
    const caps = 'GCO_ACCEPTANCE_LIVE_STACK_TIMEOUT_MINUTES=55 GCO_ACCEPTANCE_CAPS=node,pnpm,go,docker,docker-dind,browsers';
    expect(localRunCommands([t('run-root-checks'), ...IMAGE_FILES])).toEqual([
      `${caps} pnpm -C tools/create-gco-app test:acceptance:shared ${t('run-dev-image-start')} ${t('run-e2e-checks')}`,
      `${caps} pnpm -C tools/create-gco-app test:acceptance:private ${t('run-d1-schema-from-source')} ${t('run-postgres-database')}`,
    ]);
    expect(localRunCommands([t('run-e2e-checks')])).toEqual([
      `${caps} pnpm -C tools/create-gco-app test:acceptance:shared ${t('run-e2e-checks')}`,
    ]);
    expect(localRunCommands([t('run-root-checks')])).toEqual([]);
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
