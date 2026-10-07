/**
 * The matcher against the oracle of `scripts/match-oracle.ts` (decisions.md PD-75), on a fixed sample of its
 * sweep: seed 20260928, a reservoir of 60 rows per step of the algorithm and one of 60 whose answer turns on
 * step 0's registry script, 360 rows in all, drawn from 1,148,458 cases. `node scripts/match-oracle.ts` redraws it,
 * and a test here redraws it too, so a stale fixture fails; results.md "Review cycle 4" has the whole sweep, 0
 * differences.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { FIXTURE, PER_FLAG, PER_STEP, SEED, createOracle, draw } from '../../scripts/match-oracle.ts';
import type { Fixture, Step } from '../../scripts/match-oracle.ts';
import { PARENT_LOCALES } from '../../src/registry/data.generated.js';
import { match } from '../../src/registry/match.js';
import { REDRAW_TIMEOUT_MS } from '../timeouts.ts';

const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Fixture;
/** Built once: it reads CLDR's JSON and the registry, which each test would otherwise repeat. */
const oracle = createOracle();
const STEPS: readonly Step[] = ['1-region', '1-chain', '1-order', '2-cross', '3-default'];

describe('the matcher on the differential sample', () => {
  it('is the recorded sample: seed 20260928, 360 rows of 1,148,458 cases', () => {
    expect([fixture.seed, fixture.perStep, fixture.perFlag]).toEqual([SEED, PER_STEP, PER_FLAG]);
    expect([SEED, fixture.size, fixture.rows.length, fixture.cases]).toEqual([20260928, 360, 360, 1148458]);
  });

  it('is the sample the oracle draws from the registry now, so a registry change cannot leave it stale', () => {
    // The checks above read the recorded rows only: a registry change that drifts no sampled row, or that moves the
    // sweep's size, left them green while the fixture no longer was the draw (gco-devkit 4feab048). Redrawn here.
    const { rows, ...head } = draw(oracle);
    const { rows: recorded, ...recordedHead } = fixture;
    expect(recordedHead).toEqual(head);
    expect(recorded).toEqual(rows);
  }, REDRAW_TIMEOUT_MS);

  it('covers every step of the algorithm, and step 0 by the rows its registry script decides', () => {
    for (const step of STEPS) expect(fixture.rows.filter((row) => row.step === step).length).toBeGreaterThanOrEqual(PER_STEP);
    expect(fixture.rows.filter((row) => row.registryScript).length).toBeGreaterThanOrEqual(PER_FLAG);
    expect(fixture.rows.some((row) => row.requested.length === 2)).toBe(true);
  });

  it('gives the recorded answer for every row', () => {
    const wrong = fixture.rows
      .map((row) => ({ ...row, got: match(row.requested, row.declared, { mode: 'production' }) }))
      .filter((row) => row.got !== row.expected);
    expect(wrong).toEqual([]);
  });

  it('looks up no two parentLocales entries as one locale, which the matcher could not tell apart', () => {
    const byLocale = new Map<string, string[]>();
    for (const child of Object.keys(PARENT_LOCALES)) {
      const locale = oracle.maximize(child);
      byLocale.set(locale, [...(byLocale.get(locale) ?? []), child]);
    }
    expect([...byLocale.values()].filter((children) => children.length > 1)).toEqual([]);
    expect(byLocale.size).toBe(185);
  });

  it("cuts nothing past CLDR's root that either pass could take", () => {
    // Each `und` entry is a language in a script (`az-Arab`, `zh-Hant`). Cut past it, the chain reaches the bare
    // language, which step 0 must make either another script (neither pass takes it) or the same locale as the
    // entry (`mni` is `mni-Mtei`). So ending the chain at root changes no answer (mutant C3-M9); a CLDR entry breaking
    // this would make it matter.
    const live = Object.entries(PARENT_LOCALES)
      .filter(([, parent]) => parent === 'und')
      .map(([child]) => child)
      .filter((child) => {
        const locale = oracle.maximize(child);
        const bare = oracle.maximize(child.split('-')[0] ?? child);
        return bare !== locale && bare.split('-')[1] === locale.split('-')[1];
      });
    expect(live).toEqual([]);
  });

  it('records what the oracle still answers, step included', () => {
    const drifted = fixture.rows.filter((row) => {
      const now = oracle.answer(row.requested, row.declared);
      return now.expected !== row.expected || now.step !== row.step;
    });
    expect(drifted).toEqual([]);
  });
});
