/**
 * Unit coverage for `overridesSectionVerdicts`, the §6.4 no-op proof behind the
 * `deps:overrides:check` T3 rows.
 *
 * A hand-rolled reader held against one spelling of one document is an
 * anti-pattern this suite has been bitten by, so the fixtures here are REAL,
 * UNEDITED `check-stale-overrides` output captured on 2026-09-22 — 2.0.1's no-op
 * message, and 3.0.0 against a full-fat `--published` scaffold both clean and
 * carrying an injected override. The 2.0.1 fixture is the one that matters most:
 * it is the output that made the old `/override/i` proof vacuous and let
 * gco-devkit#501 ship, and the reader must return nothing for it.
 *
 * Only the section boundaries are exercised by hand, because that is the part
 * the fixtures cannot vary: the tool folds three graded sources into one exit
 * code, and a reader that ran past its section would let the allowedVersions
 * half answer for the overrides half.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { overridesSectionVerdicts } from './t3.js';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');

async function fixture(name: string): Promise<string> {
  return readFile(path.join(FIXTURES, name), 'utf-8');
}

describe('overridesSectionVerdicts', () => {
  it('returns nothing for check-stale-overrides@2.0.1, which never read the file', async () => {
    const output = await fixture('check-stale-overrides-2.0.1-noop.txt');
    // Non-vacuity of the fixture itself: this really is the message whose mere
    // presence satisfied the old `/override/i` proof.
    expect(/override/i.test(output)).toBe(true);
    expect(overridesSectionVerdicts(output)).toEqual([]);
  });

  it('returns nothing for a fresh scaffold, whose overrides half is empty', async () => {
    const output = await fixture('check-stale-overrides-3.0.0-fresh.txt');
    // Non-vacuity: the run DID grade things — five in the allowedVersions half —
    // so an empty result here is the section boundary holding, not a miss.
    expect(output).toContain('Summary: 5 stale, 0 not used, 1 needed, 0 skipped, 0 error');
    expect(overridesSectionVerdicts(output)).toEqual([]);
  });

  it('returns the injected override and its verdict, and nothing from the next section', async () => {
    const output = await fixture('check-stale-overrides-3.0.0-mutated.txt');
    expect(overridesSectionVerdicts(output)).toEqual([
      'this-package-is-not-a-real-dependency (99.99.99)',
      'NOT USED — no dependency resolves this-package-is-not-a-real-dependency — the override reaches nothing',
    ]);
  });

  it('returns nothing when the section is absent entirely', () => {
    expect(overridesSectionVerdicts('some other tool said something\n')).toEqual([]);
  });

  it('stops at the Errors block rather than reading it as a verdict', () => {
    const output = [
      'pnpm-workspace.yaml → overrides',
      '-------------------------------',
      '  only-entry (1.0.0)',
      '    STALE — it suppresses nothing',
      '',
      'Errors',
      '------',
      '  package.json carries `pnpm.overrides`',
      '',
    ].join('\n');
    expect(overridesSectionVerdicts(output)).toEqual([
      'only-entry (1.0.0)',
      'STALE — it suppresses nothing',
    ]);
  });

  it('ignores the `$ ` command echo pnpm prints above the output', async () => {
    const output = await fixture('check-stale-overrides-3.0.0-mutated.txt');
    expect(output).toContain('$ pnpm exec check-stale-overrides');
    expect(overridesSectionVerdicts(output)).toHaveLength(2);
  });
});
