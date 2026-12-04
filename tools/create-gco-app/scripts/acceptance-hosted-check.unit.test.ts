import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { hostedResultProblems, selectedHostedFiles } from './acceptance-hosted-check.mjs';
import { HERMES_FILE, VISUAL_FILE } from './acceptance-shards.mjs';

const SCRIPT = path.join(import.meta.dirname, 'acceptance-hosted-check.mjs');
const dir = mkdtempSync(path.join(tmpdir(), 'hosted-check-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const entry = (file: string, state = 'passed') => ({ file, state, seconds: 1 });

function cli(report: unknown, visual: string, hermes: string) {
  const file = path.join(dir, 'times.json');
  writeFileSync(file, typeof report === 'string' ? report : JSON.stringify(report));
  return spawnSync(process.execPath, [SCRIPT, file, visual, hermes], { encoding: 'utf8' }).status;
}

describe('selectedHostedFiles', () => {
  it('reads the two flags', () => {
    expect(selectedHostedFiles('true', 'true')).toEqual([VISUAL_FILE, HERMES_FILE]);
    expect(selectedHostedFiles('true', 'false')).toEqual([VISUAL_FILE]);
    expect(selectedHostedFiles('false', 'true')).toEqual([HERMES_FILE]);
    expect(selectedHostedFiles('false', 'false')).toEqual([]);
  });

  it('throws on a flag the planner never wrote', () => {
    expect(() => selectedHostedFiles('', 'true')).toThrow('the visual flag is ""');
    expect(() => selectedHostedFiles('true', undefined)).toThrow('the hermes flag is "undefined"');
  });
});

describe('hostedResultProblems', () => {
  const both = [VISUAL_FILE, HERMES_FILE];

  it('passes when every selected file passed', () => {
    expect(hostedResultProblems({ files: [entry(VISUAL_FILE), entry(HERMES_FILE)] }, both)).toEqual(
      [],
    );
  });

  it('ignores a file the planner did not select', () => {
    expect(
      hostedResultProblems({ files: [entry(VISUAL_FILE), entry(HERMES_FILE, 'failed')] }, [
        VISUAL_FILE,
      ]),
    ).toEqual([]);
  });

  it('names a selected file that dropped out of the run', () => {
    expect(hostedResultProblems({ files: [entry(VISUAL_FILE)] }, both)).toEqual([
      `${HERMES_FILE} is not in the run's report`,
    ]);
  });

  it.each(['failed', 'skipped', 'pending'])('names a selected file whose state is %s', (state) => {
    expect(
      hostedResultProblems({ files: [entry(VISUAL_FILE, state), entry(HERMES_FILE)] }, both),
    ).toEqual([`${VISUAL_FILE} is ${state}`]);
  });

  it('names both files when both fail', () => {
    expect(
      hostedResultProblems(
        { files: [entry(VISUAL_FILE, 'failed'), entry(HERMES_FILE, 'failed')] },
        both,
      ),
    ).toEqual([`${VISUAL_FILE} is failed`, `${HERMES_FILE} is failed`]);
  });

  it('fails a run that selected nothing and a report with no file list', () => {
    expect(hostedResultProblems({ files: [] }, [])).toEqual([
      'the hosted job ran with no file selected',
    ]);
    expect(hostedResultProblems({}, [VISUAL_FILE])).toEqual([
      `${VISUAL_FILE} is not in the run's report`,
    ]);
  });
});

describe('the command', () => {
  it('exits 0, 1 or 2 by what the report shows', () => {
    expect(cli({ files: [entry(VISUAL_FILE), entry(HERMES_FILE)] }, 'true', 'true')).toBe(0);
    expect(cli({ files: [entry(VISUAL_FILE)] }, 'true', 'true')).toBe(1);
    expect(cli({ files: [entry(VISUAL_FILE)] }, 'false', 'false')).toBe(1);
    expect(cli('not json', 'true', 'true')).toBe(2);
    expect(cli({ files: [] }, '', 'true')).toBe(2);
  });
});
