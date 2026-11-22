import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FLEET_TBT_CEILING_MS, fleetTbtVerdict } from './lighthouse-tbt.js';
import { readLighthouseRuns } from './run.js';

/**
 * The fields of a Lighthouse result the verdict reads, where a real LHR keeps
 * them: `audits['total-blocking-time'].numericValue` and
 * `environment.benchmarkIndex`. `undefined` TBT leaves the audit out.
 */
const lhr = (tbtMs: number | undefined, benchmarkIndex: number, page: string): string =>
  JSON.stringify({
    requestedUrl: `http://localhost:4321${page}`,
    categories: { performance: { score: 0.94 } },
    audits:
      tbtMs === undefined
        ? {}
        : { 'total-blocking-time': { id: 'total-blocking-time', numericValue: tbtMs } },
    environment: { benchmarkIndex },
  });

describe('fleetTbtVerdict over saved Lighthouse results', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  /** Saves one LHR per entry (TBT, benchmarkIndex, URL path, default `/en/`), as `lhci collect` names them, and reads them back. */
  const saved = async (runs: [number | undefined, number, string?][]) => {
    dir = await mkdtemp(path.join(tmpdir(), 'gco-lh-tbt-'));
    await mkdir(path.join(dir, '.lighthouseci'));
    for (const [i, [tbt, bi, page = '/en/']] of runs.entries()) {
      await writeFile(path.join(dir, '.lighthouseci', `lhr-${1000 + i}-${i}.json`), lhr(tbt, bi, page));
    }
    return readLighthouseRuns(dir, 0);
  };

  it("reads every run's TBT and benchmarkIndex from the saved results", async () => {
    const runs = await saved([
      [349.2, 1810],
      [332, 1755.5],
    ]);
    expect(runs.map((r) => [r.tbtMs, r.benchmarkIndex])).toEqual([
      [349.2, 1810],
      [332, 1755.5],
    ]);
  });

  it('passes when the best run is 281 ms, judging the best run as lhci does', async () => {
    const v = fleetTbtVerdict(
      await saved([
        [349, 1810],
        [332, 1755],
        [281, 1702],
      ]),
    );
    expect(v.ok, v.report).toBe(true);
    expect(v.bestByPath.get('/en/')).toBe(281);
  });

  it("prints every run's TBT and benchmarkIndex when it passes", async () => {
    const v = fleetTbtVerdict(
      await saved([
        [563, 1210],
        [264, 1388],
        [393, 1301],
      ]),
    );
    expect(v.ok).toBe(true);
    expect(v.report).toBe(
      "lighthouse TBT: every URL's best run within 600 ms [/en/ best 264 ms] (" +
        'lhr-1000-0.json: TBT 563 ms, benchmarkIndex 1210; ' +
        'lhr-1001-1.json: TBT 264 ms, benchmarkIndex 1388; ' +
        'lhr-1002-2.json: TBT 393 ms, benchmarkIndex 1301)',
    );
  });

  it('passes at the ceiling itself', async () => {
    expect(fleetTbtVerdict(await saved([[FLEET_TBT_CEILING_MS, 1500]])).ok).toBe(true);
  });

  it('fails when the best run is 601 ms', async () => {
    const v = fleetTbtVerdict(
      await saved([
        [700, 1500],
        [601, 1500],
        [650, 1500],
      ]),
    );
    expect(v.ok).toBe(false);
    expect(v.bestByPath.get('/en/')).toBe(601);
    expect(v.report).toContain('/en/ over 600 ms on every run [/en/ best 601 ms]');
  });

  it("fails when one URL is over 600 ms on every run, whatever another URL's runs are", async () => {
    const v = fleetTbtVerdict(
      await saved([
        [700, 1500, '/main/en/'],
        [120, 1500, '/admin/en/'],
        [650, 1500, '/main/en/'],
        [140, 1500, '/admin/en/'],
      ]),
    );
    expect(v.ok, v.report).toBe(false);
    expect([...v.bestByPath]).toEqual([
      ['/main/en/', 650],
      ['/admin/en/', 120],
    ]);
    expect(v.report).toContain('/main/en/ over 600 ms on every run [/main/en/ best 650 ms, /admin/en/ best 120 ms]');
  });

  it('passes when every URL has a run within 600 ms', async () => {
    const v = fleetTbtVerdict(
      await saved([
        [700, 1500, '/main/en/'],
        [590, 1500, '/main/en/'],
        [120, 1500, '/admin/en/'],
      ]),
    );
    expect(v.ok, v.report).toBe(true);
  });

  it('fails when a run carries no TBT, even if another run passes', async () => {
    const v = fleetTbtVerdict(
      await saved([
        [120, 1500],
        [undefined, 1500],
      ]),
    );
    expect(v.ok).toBe(false);
    expect(v.report).toContain('a run carries no total-blocking-time value');
    expect(v.report).toContain('lhr-1001-1.json: TBT missing');
  });

  it('fails when there are no runs', () => {
    const v = fleetTbtVerdict([]);
    expect(v.ok).toBe(false);
    expect(v.bestByPath.size).toBe(0);
    expect(v.report).toBe('lighthouse TBT: no Lighthouse runs to judge [no values] (no runs)');
  });

  it('holds the ceiling at 600 ms', () => {
    expect(FLEET_TBT_CEILING_MS).toBe(600);
  });
});
