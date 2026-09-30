/**
 * UNIT — devkit's `Build & Test` caps how many packages test at once, and nothing
 * sets `VITEST_MAX_WORKERS` (gco-devkit#638).
 *
 * WHAT IS GUARDED. Uncapped, `pnpm -r run test` runs four packages at once on a
 * fleet slot that reports four CPUs, each vitest starts three workers, and cases
 * that take a fraction of a second alone ran past their timeouts on pull requests
 * that did not touch them. T1 reads the cap off the real job, T2 proves the real
 * parse path sees the flag removed, T3 bans the env lever that would silently
 * parallelise the serial integration suites, and T4 holds the negative controls.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process signal
 * handlers and would turn this fast PR gate into an acceptance run.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  compositeActionFiles,
  parseYamlDocument,
  templateWorkflowFiles,
  workflowFiles,
} from '../harness/continue-on-error.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import {
  fanOutProblems,
  recursiveTestSteps,
  vitestMaxWorkersSettings,
} from '../harness/test-fanout.js';

const CI = '.github/workflows/devkit-ci.yml';

/** The largest package concurrency `Build & Test` may name (gco-devkit#638). */
const MAX_WORKSPACE_CONCURRENCY = 1;

async function read(file: string): Promise<string> {
  return readFile(path.join(DEVKIT_ROOT, file), 'utf8');
}

describe('Build & Test — the recursive test run is capped (gco-devkit#638)', () => {
  it('T1: the ci job names a --workspace-concurrency no greater than the cap', async () => {
    const doc = parseYamlDocument(await read(CI));
    expect(recursiveTestSteps(doc, 'ci').map((s) => s.step)).toEqual([
      'ci#Run tests (if test scripts exist)',
    ]);
    expect(fanOutProblems(doc, 'ci', MAX_WORKSPACE_CONCURRENCY)).toEqual([]);
  });

  it('T2: the real file without its flag is caught', async () => {
    const text = await read(CI);
    const stripped = text.replace(/ --workspace-concurrency=\S+/g, '');
    expect(text.length - stripped.length).toBeGreaterThan(0);
    expect(fanOutProblems(parseYamlDocument(stripped), 'ci', MAX_WORKSPACE_CONCURRENCY)).toEqual([
      'ci#Run tests (if test scripts exist): names no --workspace-concurrency',
    ]);
  });

  it('T3: no workflow, composite action or template sets VITEST_MAX_WORKERS', async () => {
    const files = [
      ...(await workflowFiles(DEVKIT_ROOT)),
      ...(await compositeActionFiles(DEVKIT_ROOT)),
      ...(await templateWorkflowFiles(DEVKIT_ROOT)),
    ];
    expect(files).toContain(CI);
    expect(files.some((f) => f.startsWith('.github/actions/'))).toBe(true);
    expect(files.some((f) => f.startsWith('tools/create-gco-app/templates/'))).toBe(true);
    const settings: string[] = [];
    for (const file of files) settings.push(...vitestMaxWorkersSettings(file, await read(file)));
    expect(settings).toEqual([]);
  });

  it('T4: negative controls', () => {
    const job = (run: string): unknown => ({
      jobs: { ci: { steps: [{ name: 'Checkout' }, { name: 'Run tests', run }] } },
    });

    expect(fanOutProblems({ jobs: { ci: { steps: [] } } }, 'ci', 1)).toEqual([
      'ci: no step runs a recursive pnpm test',
    ]);
    expect(fanOutProblems(job('pnpm -r --if-present run test'), 'ci', 1)).toEqual([
      'ci#Run tests: names no --workspace-concurrency',
    ]);
    // After `run test` the flag goes to the package's script, not to pnpm.
    expect(
      fanOutProblems(job('pnpm -r --if-present run test --workspace-concurrency=1'), 'ci', 1),
    ).toEqual(['ci#Run tests: names no --workspace-concurrency']);
    for (const value of ['2', '0', '-1', '"$N"', '1.5']) {
      expect(
        fanOutProblems(
          job(`pnpm -r --workspace-concurrency=${value} --if-present run test`),
          'ci',
          1,
        ),
      ).toEqual([
        `ci#Run tests: --workspace-concurrency must be a positive integer literal <= 1, got ${value}`,
      ]);
    }
    expect(
      fanOutProblems(job('pnpm -r --workspace-concurrency=1 --if-present run test'), 'ci', 1),
    ).toEqual([]);
    expect(
      fanOutProblems(job('pnpm --recursive --workspace-concurrency 1 run test'), 'ci', 1),
    ).toEqual([]);
    expect(fanOutProblems(job('pnpm -r --workspace-concurrency=2 run test'), 'ci', 2)).toEqual([]);
    // A second recursive test step is judged too, not only the first.
    expect(
      fanOutProblems(
        {
          jobs: {
            ci: {
              steps: [
                { name: 'a', run: 'pnpm -r --workspace-concurrency=1 run test' },
                { name: 'b', run: 'pnpm -r run test' },
              ],
            },
          },
        },
        'ci',
        1,
      ),
    ).toEqual(['ci#b: names no --workspace-concurrency']);

    expect(vitestMaxWorkersSettings('x.yml', '# VITEST_MAX_WORKERS is not the lever')).toEqual([]);
    expect(
      vitestMaxWorkersSettings(
        'x.yml',
        [
          'env:',
          '  VITEST_MAX_WORKERS: 2',
          'run: |',
          '  echo "VITEST_MAX_WORKERS=2" >> "$GITHUB_ENV"',
        ].join('\n'),
      ),
    ).toEqual(['x.yml:2', 'x.yml:4']);
  });
});
