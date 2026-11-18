/** UNIT — `test:acceptance:affected`: its arguments, the printed plan and the lane split. */

import { describe, expect, it } from 'vitest';
import { PRIVATE_LANE_FILES } from '../acceptance/harness/lanes.js';
import { acceptanceFile, PACKAGE, selectFiles } from '../acceptance/selection.js';
import { describeSelection, laneFiles, parseArgs } from './acceptance-affected.js';
import { suiteFiles } from './acceptance-shards.mjs';

const suite = suiteFiles();

describe('parseArgs', () => {
  it('defaults to origin/main and a run, and takes --base and --plan', () => {
    expect(parseArgs([])).toEqual({ base: 'origin/main', plan: false });
    expect(parseArgs(['--base', 'HEAD~1', '--plan'])).toEqual({ base: 'HEAD~1', plan: true });
  });

  it('refuses an unknown flag and a --base with no ref', () => {
    for (const args of [['--all'], ['--base'], ['--base', '--plan'], ['run-go-checks']]) {
      expect(parseArgs(args), args.join(' ')).toMatch(/^usage:/);
    }
  });
});

describe('describeSelection', () => {
  it('marks a built-in kind', () => {
    expect(describeSelection(selectFiles([`${PACKAGE}/src/create.test.ts`], { suite }))).toMatch(/\(built-in\): .* -> nothing\n/);
  });

  it('prints each path with its rule and what it selects, then the files', () => {
    const selection = selectFiles(
      [`${PACKAGE}/templates/components/go/Makefile.eta`, `${PACKAGE}/acceptance/inventory/scaffold-list.json`],
      { suite },
    );
    const out = describeSelection(selection);
    expect(out).toContain(`${PACKAGE}/templates/components/go/Makefile.eta\n  ${PACKAGE}/templates/components/go/: `);
    expect(out).toMatch(/acceptance\/inventory\/: .* -> nothing\n/);
    expect(out).toContain(`selected: ${String(selection.files.length)} acceptance files\n`);
    expect(out).toContain(`  ${acceptanceFile('run-go-checks')}\n`);
  });

  it('names an unmatched path and a selection of everything', () => {
    const out = describeSelection(selectFiles([`${PACKAGE}/somewhere/new.ts`], { suite }));
    expect(out).toContain('  (no rule): no rule matches: everything -> everything\n');
    expect(out).toContain('selected: every acceptance file');
  });
});

describe('laneFiles', () => {
  it('splits a selection by lane and leaves out an empty lane', () => {
    const priv = PRIVATE_LANE_FILES[0]!;
    const shared = acceptanceFile('run-go-checks');
    expect(laneFiles([shared, priv])).toEqual([
      ['shared', [shared]],
      ['private', [priv]],
    ]);
    expect(laneFiles([shared])).toEqual([['shared', [shared]]]);
    expect(laneFiles([])).toEqual([]);
  });
});
