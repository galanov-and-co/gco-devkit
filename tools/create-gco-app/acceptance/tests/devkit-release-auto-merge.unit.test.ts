/**
 * UNIT — `gco-release.yml`'s `auto-merge` input: off unless a caller sets it, and never on for a release pull request
 * labelled `needs-human`. The step's own script runs under `bash -e` against a stub `gh` that answers with a pull
 * request's labels and auto-merge state through the real `--jq` filter, and records every merge command.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

interface Step {
  id?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
}
const { on, jobs } = parseYaml(
  readFileSync(path.join(DEVKIT_ROOT, '.github/workflows/gco-release.yml'), 'utf-8'),
) as {
  on: { workflow_call: { inputs: Record<string, Record<string, unknown>> } };
  jobs: Record<string, { steps: Step[] }>;
};
const steps = jobs['release-please']!.steps;
const step = steps.find((s) => s.id === 'auto-merge')!;

const GH = `#!/bin/bash
case "$2" in
  view) [ -e "$DIR/\${3##*/}.json" ] && jq -r "$7" "$DIR/\${3##*/}.json" ;;
  merge) echo "$*" >> "$DIR/calls"; [ -z "$REFUSE" ] ;;
esac
`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'release-auto-merge-'));
  writeFileSync(path.join(dir, 'gh'), GH);
  chmodSync(path.join(dir, 'gh'), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const pullRequest = (number: number, labels: string[], autoMerge: boolean): void =>
  writeFileSync(
    path.join(dir, `${number}.json`),
    JSON.stringify({
      labels: labels.map((name) => ({ name })),
      autoMergeRequest: autoMerge ? { mergeMethod: 'SQUASH' } : null,
    }),
  );

function run(
  numbers: number[],
  refuse = '',
): { status: number | null; out: string; calls: string[] } {
  const { status, stdout } = spawnSync('bash', ['-e', '-c', step.run!], {
    encoding: 'utf-8',
    env: {
      ...process.env,
      PATH: `${dir}:${process.env['PATH']}`,
      DIR: dir,
      REFUSE: refuse,
      GITHUB_SERVER_URL: 'https://github.test',
      GITHUB_REPOSITORY: 'org/app',
      PULL_REQUESTS: JSON.stringify(
        numbers.map((number) => ({ number, title: `it's "${number}"` })),
      ),
    },
  });
  const calls = path.join(dir, 'calls');
  return {
    status,
    out: stdout,
    calls: existsSync(calls) ? readFileSync(calls, 'utf-8').trim().split('\n') : [],
  };
}

const url = (number: number): string => `https://github.test/org/app/pull/${number}`;

describe("gco-release.yml's auto-merge input", () => {
  it('is off by default, and the step runs only for a caller that set it', () => {
    expect(on.workflow_call.inputs['auto-merge']).toMatchObject({
      required: false,
      type: 'boolean',
      default: false,
    });
    expect(step.if).toBe("inputs.auto-merge && steps.release.outputs.prs_created == 'true'");
    expect(steps.indexOf(step)).toBeGreaterThan(steps.findIndex((s) => s.id === 'release'));
    expect(step.env).toStrictEqual({
      GH_TOKEN: '${{ steps.app-token.outputs.token }}',
      PULL_REQUESTS: '${{ steps.release.outputs.prs }}',
    });
  });

  it('asks GitHub to merge each release pull request once its checks pass, and leaves one already set', () => {
    pullRequest(1, ['autorelease: pending'], false);
    pullRequest(2, ['autorelease: pending'], true);
    pullRequest(3, [], false);
    expect(run([1, 2, 3])).toMatchObject({
      status: 0,
      calls: [`pr merge ${url(1)} --auto --squash`, `pr merge ${url(3)} --auto --squash`],
    });
  });

  it('never turns it on for one labelled needs-human, and turns it off where it was on', () => {
    pullRequest(1, ['autorelease: pending', 'needs-human'], false);
    pullRequest(2, ['needs-human'], true);
    expect(run([1, 2])).toMatchObject({ status: 0, calls: [`pr merge ${url(2)} --disable-auto`] });
  });

  it('warns and stays green when GitHub refuses or a pull request cannot be read', () => {
    pullRequest(2, [], false);
    const { status, out, calls } = run([1, 2], 'yes');
    expect(status).toBe(0);
    expect(calls).toEqual([`pr merge ${url(2)} --auto --squash`]);
    expect(out.match(/^::warning title=Auto-merge not set::.*$/gm)).toHaveLength(2);
  });
});
