/**
 * UNIT — devkit's `Build & Test` caps how many packages test at once, and nothing
 * raises vitest's worker count above 1 by hand (gco-devkit#638).
 *
 * WHAT IS GUARDED. Uncapped, `pnpm -r run test` runs four packages at once on a
 * fleet slot that reports four CPUs, each vitest starts three workers, and cases
 * that take a fraction of a second alone ran past their timeouts on pull requests
 * that did not touch them. T1 reads the cap off the real workflow, T2 proves the
 * real parse path sees the flag removed, T3 bans the worker-count levers that would
 * undo the cap or parallelise the serial integration suites, and T4 holds the
 * negative controls, one per shape that once slipped past the guard.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process signal
 * handlers and would turn this fast PR gate into an acceptance run.
 */

import { execFileSync } from 'node:child_process';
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
  packageTestScriptOverrides,
  recursiveTestRuns,
  workerOverrides,
} from '../harness/test-fanout.js';

const CI = '.github/workflows/devkit-ci.yml';

/** The largest package concurrency `Build & Test` may name (gco-devkit#638). */
const MAX_WORKSPACE_CONCURRENCY = 1;

async function read(file: string): Promise<string> {
  return readFile(path.join(DEVKIT_ROOT, file), 'utf8');
}

/** A workflow of one `ci` job whose last step runs `run`. */
function job(run: string): unknown {
  return { jobs: { ci: { steps: [{ name: 'Checkout' }, { name: 'Run tests', run }] } } };
}

describe('Build & Test — the recursive test run is capped (gco-devkit#638)', () => {
  it('T1: the only recursive test run in devkit-ci.yml names a cap no greater than the maximum', async () => {
    const doc = parseYamlDocument(await read(CI));
    expect(recursiveTestRuns(doc)).toEqual([
      { step: 'ci#Run tests (if test scripts exist)', concurrency: '1', parallel: false },
    ]);
    expect(fanOutProblems(doc, MAX_WORKSPACE_CONCURRENCY)).toEqual([]);
  });

  it('T2: the real file without its flag is caught', async () => {
    const text = await read(CI);
    const stripped = text.replace(/ --workspace-concurrency=\S+/g, '');
    expect(text.length - stripped.length).toBeGreaterThan(0);
    expect(fanOutProblems(parseYamlDocument(stripped), MAX_WORKSPACE_CONCURRENCY)).toEqual([
      'ci#Run tests (if test scripts exist): names no --workspace-concurrency',
    ]);
  });

  it('T3a: no workflow, composite action or template sets a worker count above 1', async () => {
    const files = [
      ...(await workflowFiles(DEVKIT_ROOT)),
      ...(await compositeActionFiles(DEVKIT_ROOT)),
      ...(await templateWorkflowFiles(DEVKIT_ROOT)),
    ];
    expect(files).toContain(CI);
    expect(files.some((f) => f.startsWith('.github/actions/'))).toBe(true);
    expect(files.some((f) => f.startsWith('tools/create-gco-app/templates/'))).toBe(true);
    const found: string[] = [];
    for (const file of files) found.push(...workerOverrides(file, await read(file)));
    expect(found).toEqual([]);
  });

  it('T3b: no tracked package.json test script sets a worker count above 1', async () => {
    const files = execFileSync('git', ['ls-files', '*package.json'], {
      cwd: DEVKIT_ROOT,
      encoding: 'utf8',
    })
      .split('\n')
      .filter((f) => f !== '');
    expect(files).toContain('package.json');
    expect(files).toContain('packages/openapi-toolkit/package.json');
    let scripts = 0;
    const found: string[] = [];
    for (const file of files) {
      const text = await read(file);
      const parsed = JSON.parse(text) as { scripts?: Record<string, unknown> };
      scripts += Object.keys(parsed.scripts ?? {}).filter((k) => k.startsWith('test')).length;
      found.push(...packageTestScriptOverrides(file, text));
    }
    // Non-vacuity: the scan read real test scripts, not an empty set.
    expect(scripts).toBeGreaterThan(10);
    expect(found).toEqual([]);
  });
});

describe('T4: negative controls', () => {
  it('a workflow with no recursive test run is a problem, not a pass', () => {
    expect(fanOutProblems({ jobs: { ci: { steps: [] } } }, 1)).toEqual([
      'no step runs a recursive pnpm test',
    ]);
  });

  it('an uncapped run names no --workspace-concurrency', () => {
    expect(fanOutProblems(job('pnpm -r --if-present run test'), 1)).toEqual([
      'ci#Run tests: names no --workspace-concurrency',
    ]);
  });

  it('a flag after the script name goes to the script, not to pnpm', () => {
    expect(fanOutProblems(job('pnpm -r --if-present run test --workspace-concurrency=1'), 1)).toEqual(
      ['ci#Run tests: names no --workspace-concurrency'],
    );
  });

  it.each(['2', '0', '-1', '"$N"', '1.5'])('--workspace-concurrency=%s is refused', (value) => {
    expect(
      fanOutProblems(job(`pnpm -r --workspace-concurrency=${value} --if-present run test`), 1),
    ).toEqual([
      `ci#Run tests: --workspace-concurrency must be a positive integer literal <= 1, got ${value}`,
    ]);
  });

  it('--parallel is refused even beside a cap (it means unlimited)', () => {
    expect(fanOutProblems(job('pnpm -r --workspace-concurrency=1 --parallel run test'), 1)).toEqual([
      'ci#Run tests: --parallel runs every package at once',
    ]);
  });

  it('pnpm test without run is judged', () => {
    expect(fanOutProblems(job('pnpm -r --if-present test'), 1)).toEqual([
      'ci#Run tests: names no --workspace-concurrency',
    ]);
  });

  it('a test:* script is judged', () => {
    expect(fanOutProblems(job('pnpm --recursive run test:unit'), 1)).toEqual([
      'ci#Run tests: names no --workspace-concurrency',
    ]);
  });

  it('every line of a multi-line run is judged', () => {
    expect(
      fanOutProblems(job('pnpm -r --workspace-concurrency=1 run test\npnpm -r run test:unit\n'), 1),
    ).toEqual(['ci#Run tests: names no --workspace-concurrency']);
  });

  it.each(['&&', '||', ';', '|'])('a flag on the command before %s is not borrowed', (sep) => {
    expect(
      fanOutProblems(job(`pnpm -r --workspace-concurrency=1 run lint ${sep} pnpm -r run test`), 1),
    ).toEqual(['ci#Run tests: names no --workspace-concurrency']);
  });

  it('a job other than ci is judged', () => {
    const doc = {
      jobs: {
        ci: { steps: [{ name: 'a', run: 'pnpm -r --workspace-concurrency=1 run test' }] },
        other: { steps: [{ name: 'b', run: 'pnpm -r run test' }] },
      },
    };
    expect(fanOutProblems(doc, 1)).toEqual(['other#b: names no --workspace-concurrency']);
  });

  it('a second recursive test step in one job is judged', () => {
    const doc = {
      jobs: {
        ci: {
          steps: [
            { name: 'a', run: 'pnpm -r --workspace-concurrency=1 run test' },
            { name: 'b', run: 'pnpm -r run test' },
          ],
        },
      },
    };
    expect(fanOutProblems(doc, 1)).toEqual(['ci#b: names no --workspace-concurrency']);
  });

  it('accepts the capped shapes', () => {
    for (const run of [
      'pnpm -r --workspace-concurrency=1 --if-present run test',
      'pnpm --recursive --workspace-concurrency 1 run test',
      'pnpm -r run --workspace-concurrency=1 test',
      'pnpm -r --workspace-concurrency=1 --filter ./packages/x test -- --reporter=dot',
    ]) {
      expect(fanOutProblems(job(run), 1)).toEqual([]);
    }
    expect(fanOutProblems(job('pnpm -r --workspace-concurrency=2 run test'), 2)).toEqual([]);
    // Neither recursive nor a test script: not judged.
    expect(
      recursiveTestRuns(job('pnpm run test && pnpm -r run build && echo pnpm -r run test')),
    ).toEqual([]);
  });

  it('VITEST_MAX_WORKERS: 1 stays allowed; comments are not settings', () => {
    expect(
      workerOverrides(
        'x.yml',
        [
          '# VITEST_MAX_WORKERS is not the lever',
          'env:',
          '  VITEST_MAX_WORKERS: 1',
          "  VITEST_MAX_WORKERS: '1'",
          'run: VITEST_MAX_WORKERS=1 pnpm test',
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('VITEST_MAX_WORKERS above 1 or non-literal is refused, in every form', () => {
    expect(
      workerOverrides(
        'x.yml',
        [
          'env:',
          '  VITEST_MAX_WORKERS: 2',
          'run: |',
          '  echo "VITEST_MAX_WORKERS=2" >> "$GITHUB_ENV"',
          '  VITEST_MAX_WORKERS: ${{ vars.N }}',
          '  export VITEST_MAX_WORKERS',
        ].join('\n'),
      ),
    ).toEqual(['x.yml:2', 'x.yml:4', 'x.yml:5', 'x.yml:6']);
  });

  it('a --maxWorkers passthrough above 1 is refused; 1 is allowed', () => {
    expect(
      workerOverrides(
        'x.yml',
        [
          'run: pnpm -r --workspace-concurrency=1 run test -- --maxWorkers=3',
          'run: pnpm -r --workspace-concurrency=1 run test -- --maxWorkers 50%',
          'run: pnpm -r --workspace-concurrency=1 run test -- --max-workers=2',
          'run: pnpm -r --workspace-concurrency=1 run test -- --maxWorkers=1',
        ].join('\n'),
      ),
    ).toEqual(['x.yml:1', 'x.yml:2', 'x.yml:3']);
  });

  it('package.json: only test* scripts are judged, by the same rule', () => {
    const pkg = JSON.stringify({
      scripts: {
        test: 'vitest run --maxWorkers=4',
        'test:unit': 'VITEST_MAX_WORKERS=2 vitest run',
        'test:serial': 'vitest run --maxWorkers=1',
        bench: 'vitest bench --maxWorkers=8',
      },
    });
    expect(packageTestScriptOverrides('p/package.json', pkg)).toEqual([
      'p/package.json#scripts.test',
      'p/package.json#scripts.test:unit',
    ]);
  });
});
