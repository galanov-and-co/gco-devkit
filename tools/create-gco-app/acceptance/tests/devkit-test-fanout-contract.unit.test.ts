/**
 * UNIT — devkit's `Build & Test` caps how many packages test at once, and nothing
 * raises vitest's worker count above 1 by hand (gco-devkit#638).
 *
 * WHAT IS GUARDED. Uncapped, `pnpm -r run test` runs four packages at once on a
 * fleet slot that reports four CPUs, each vitest starts three workers, and cases
 * that take a fraction of a second alone ran past their timeouts on pull requests
 * that did not touch them. T1 reads the cap off the real workflow, T1b holds every
 * other workflow and composite action to it, T2 proves the real parse path sees the
 * flag removed, T3 bans the worker-count levers that would undo the cap or
 * parallelise the serial integration suites, and T4 holds the negative controls, one
 * per shape that once slipped past the guard (gco-devkit#656 added the prefix,
 * wrapper, exec, repeated-flag, substitution and other-workflow shapes). T5 holds the
 * same job's recursive `type-check` step after its build (gco-devkit#239).
 *
 * T3a flags any line that names `VITEST_MAX_WORKERS` without setting it to 1, so a
 * line that only reads it is flagged too: a false alarm on the safe side.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process signal
 * handlers and would turn this fast PR gate into an acceptance run.
 */

import { execFileSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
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
  uncappedProblems,
  workerOverrides,
} from '../harness/test-fanout.js';

const CI = '.github/workflows/devkit-ci.yml';
const RELEASE = '.github/workflows/devkit-release.yml';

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
      { step: 'test#Run tests (if test scripts exist)', concurrency: '1', parallel: false },
    ]);
    expect(fanOutProblems(doc, MAX_WORKSPACE_CONCURRENCY)).toEqual([]);
  });

  it('T1b: no workflow or composite action runs an uncapped recursive test command', async () => {
    const files = [
      ...(await workflowFiles(DEVKIT_ROOT)),
      ...(await compositeActionFiles(DEVKIT_ROOT)),
    ];
    expect(files).toContain(CI);
    expect(files).toContain(RELEASE);
    expect(files.some((f) => f.startsWith('.github/actions/'))).toBe(true);
    let runs = 0;
    const found: string[] = [];
    for (const file of files) {
      const doc = parseYamlDocument(await read(file));
      runs += recursiveTestRuns(doc).length;
      found.push(...uncappedProblems(doc, MAX_WORKSPACE_CONCURRENCY).map((p) => `${file}: ${p}`));
    }
    // Non-vacuity: the scan reached at least devkit-ci.yml's own run.
    expect(runs).toBeGreaterThan(0);
    expect(found).toEqual([]);
  });

  it('T2: the real file without its flag is caught', async () => {
    const text = await read(CI);
    const stripped = text.replace(/ --workspace-concurrency=\S+/g, '');
    expect(text.length - stripped.length).toBeGreaterThan(0);
    expect(fanOutProblems(parseYamlDocument(stripped), MAX_WORKSPACE_CONCURRENCY)).toEqual([
      'test#Run tests (if test scripts exist): names no --workspace-concurrency',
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

/** A job's steps, in order, as `{ name, run }`: Build & Test type-checks in `setup` and tests in `test` (gco-devkit#1149). */
function jobSteps(doc: unknown, id: 'setup' | 'test'): { name?: string; run?: string }[] {
  const steps = (doc as { jobs?: Record<string, { steps?: unknown } | undefined> }).jobs?.[id]
    ?.steps;
  return Array.isArray(steps) ? (steps as { name?: string; run?: string }[]) : [];
}

const TYPE_CHECK_RUN = 'pnpm -r --if-present run type-check';
const INSTALL_RUN = 'node ci-install.mjs --frozen-lockfile';

/**
 * A package with no `build` (packages/openapi-toolkit) is type-checked in CI by
 * this step alone, so its removal, or a move before the build its imports need,
 * leaves the package's type errors unreported (gco-devkit#239). The build is the
 * install: every package's `prepare` runs its `build`, so an install that skips
 * scripts would leave the type-check and the shards' tests without the `dist/`
 * they import.
 */
describe('Build & Test — every package type-check runs after the build (gco-devkit#239)', () => {
  it('T5: devkit-ci.yml runs the recursive type-check after the install that builds through prepare', async () => {
    const steps = jobSteps(parseYamlDocument(await read(CI)), 'setup');
    const install = steps.findIndex((s) => s.run?.trim() === INSTALL_RUN);
    const typeCheck = steps.findIndex((s) => s.run?.trim() === TYPE_CHECK_RUN);
    // Non-vacuity: the install this one must follow is still there.
    expect(install).toBeGreaterThanOrEqual(0);
    expect(typeCheck).toBeGreaterThan(install);
    expect(steps[typeCheck]?.name).toBe('Type-check packages (if type-check scripts exist)');
  });

  it('T6: setup and every shard install with scripts on, so prepare builds the workspace', async () => {
    const doc = parseYamlDocument(await read(CI));
    for (const id of ['setup', 'test'] as const) {
      const installs = jobSteps(doc, id).filter((s) => /pnpm install|ci-install\.mjs/.test(s.run ?? ''));
      expect(installs.map((s) => s.run?.trim())).toEqual([INSTALL_RUN]);
    }
  });

  it('T7: every workspace package with a build script runs it in prepare, so install is the build', async () => {
    const built: string[] = [];
    const unbuilt: string[] = [];
    for (const parent of ['configs', 'packages', 'tools']) {
      for (const entry of await readdir(path.join(DEVKIT_ROOT, parent), { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const file = path.join(parent, entry.name, 'package.json');
        const text = await read(file).catch(() => undefined);
        if (text === undefined) continue;
        const scripts = (JSON.parse(text) as { scripts?: Record<string, string> }).scripts ?? {};
        if (scripts['build'] === undefined) continue;
        (scripts['prepare'] === 'pnpm build' ? built : unbuilt).push(file);
      }
    }
    // Non-vacuity: the scan reached the packages the shards import.
    expect(built.length).toBeGreaterThan(15);
    expect(unbuilt).toEqual([]);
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
    expect(
      fanOutProblems(job('pnpm -r --if-present run test --workspace-concurrency=1'), 1),
    ).toEqual(['ci#Run tests: names no --workspace-concurrency']);
  });

  it.each(['2', '0', '-1', '"$N"', '1.5'])('--workspace-concurrency=%s is refused', (value) => {
    expect(
      fanOutProblems(job(`pnpm -r --workspace-concurrency=${value} --if-present run test`), 1),
    ).toEqual([
      `ci#Run tests: --workspace-concurrency must be a positive integer literal <= 1, got ${value}`,
    ]);
  });

  it('--parallel is refused even beside a cap (it means unlimited)', () => {
    expect(fanOutProblems(job('pnpm -r --workspace-concurrency=1 --parallel run test'), 1)).toEqual(
      ['ci#Run tests: --parallel runs every package at once'],
    );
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

  it('a repeated --workspace-concurrency is read as pnpm reads it: the last one wins', () => {
    expect(
      fanOutProblems(
        job('pnpm -r --workspace-concurrency=1 --workspace-concurrency=4 run test'),
        1,
      ),
    ).toEqual([
      'ci#Run tests: --workspace-concurrency must be a positive integer literal <= 1, got 4',
    ]);
    expect(
      fanOutProblems(
        job('pnpm -r --workspace-concurrency=4 --workspace-concurrency 1 run test'),
        1,
      ),
    ).toEqual([]);
  });

  it.each([
    'env X=1 pnpm -r test',
    'env pnpm -r test',
    'env -u HOME X=1 pnpm -r test',
    'time pnpm -r test',
    'time -p pnpm -r test',
    'timeout 600 pnpm -r test',
    'timeout -k 5 10m pnpm -r test',
    'X=1 time env Y=2 pnpm -r test',
    'if pnpm -r test; then echo ok; fi',
    'if true; then pnpm -r test; fi',
    'if false; then :; elif pnpm -r test; then :; fi',
    'if false; then :; else pnpm -r test; fi',
    'while pnpm -r test; do break; done',
    'until false; do pnpm -r test; done',
    '! pnpm -r test',
    '{ pnpm -r test; }',
    '( pnpm -r test )',
    '(pnpm -r test)',
  ])('a prefix word does not hide the command: %s', (run) => {
    expect(fanOutProblems(job(run), 1)).toEqual(['ci#Run tests: names no --workspace-concurrency']);
  });

  it.each([
    ['pnpm -r --workspace-concurrency=$(nproc) run test', '$(nproc)'],
    ['pnpm -r --workspace-concurrency="$(nproc)" run test', '"$(nproc)"'],
    ['pnpm -r --workspace-concurrency=$((2*2)) test', '$((2*2))'],
    ['( pnpm -r --workspace-concurrency=$(nproc) test )', '$(nproc)'],
  ])('a substitution inside an option stays one word: %s', (run, value) => {
    expect(fanOutProblems(job(run), 1)).toEqual([
      `ci#Run tests: --workspace-concurrency must be a positive integer literal <= 1, got ${value}`,
    ]);
  });

  it.each([
    ['pnpm -r --workspace-concurrency=$(nproc --all) test', '$(nproc --all)'],
    ['pnpm -r --workspace-concurrency=$(( 2*2 )) test', '$(( 2*2 ))'],
    [
      'pnpm -r --workspace-concurrency=$(node -p "os.cpus().length") test',
      '$(node -p "os.cpus().length")',
    ],
    [
      'pnpm -r --workspace-concurrency=$(getconf _NPROCESSORS_ONLN) test',
      '$(getconf _NPROCESSORS_ONLN)',
    ],
    ['( pnpm -r --workspace-concurrency=$(nproc --all) test )', '$(nproc --all)'],
  ])('a substitution with spaces stays one word: %s', (run, value) => {
    expect(fanOutProblems(job(run), 1)).toEqual([
      `ci#Run tests: --workspace-concurrency must be a positive integer literal <= 1, got ${value}`,
    ]);
  });

  it('a recursive command whose script word cannot be read is refused, not ignored', () => {
    expect(fanOutProblems(job('pnpm -r --filter "a b" test'), 1)).toEqual([
      'ci#Run tests: cannot read the script name in a recursive pnpm command (got b"); write it so this guard can judge it',
    ]);
    expect(fanOutProblems(job('pnpm -r --workspace-concurrency=1 "test"'), 1)).toEqual([
      'ci#Run tests: cannot read the script name in a recursive pnpm command (got "test"); write it so this guard can judge it',
    ]);
    // Readable script words are judged as before; non-test ones are not judged.
    expect(recursiveTestRuns(job('pnpm -r run build && pnpm -r exec tsc --noEmit'))).toEqual([]);
  });

  it.each([
    // `||` splits the command before the substitution closes, leaving `…=$(nproc`.
    'pnpm -r --workspace-concurrency=$(nproc || echo 4) test',
    // The quoted `(` never closes, so the rest of the command joins the filter value.
    'pnpm -r --filter "(" test',
  ])('a recursive command that ends before its script name is refused: %s', (run) => {
    expect(fanOutProblems(job(run), 1)).toEqual([
      'ci#Run tests: a recursive pnpm command ends before its script name; write it so this guard can judge it',
    ]);
  });

  it('a glob pattern inside an option stays one word', () => {
    expect(fanOutProblems(job('pnpm -r --filter "!(foo)" test'), 1)).toEqual([
      'ci#Run tests: names no --workspace-concurrency',
    ]);
  });

  it.each([
    'xvfb-run pnpm -r test',
    'xvfb-run -a -n 99 pnpm -r test',
    'nice pnpm -r test',
    'nice -n 10 pnpm -r test',
    'nohup pnpm -r test',
    'stdbuf -oL pnpm -r test',
    'stdbuf -o L -e 0 pnpm -r test',
    'command pnpm -r test',
    'exec pnpm -r test',
    'exec -a runner pnpm -r test',
  ])('a wrapper does not hide the command: %s', (run) => {
    expect(fanOutProblems(job(run), 1)).toEqual(['ci#Run tests: names no --workspace-concurrency']);
  });

  it("a composite action's runs.steps are judged", () => {
    const action = {
      runs: {
        using: 'composite',
        steps: [{ name: 'Test', run: 'pnpm -r run test', shell: 'bash' }],
      },
    };
    expect(uncappedProblems(action, 1)).toEqual(['runs#Test: names no --workspace-concurrency']);
  });

  it.each([
    'pnpm -r exec vitest run',
    'pnpm --recursive exec vitest',
    'pnpm -r exec node --test',
    'pnpm -r exec jest',
    'pnpm -r exec playwright test',
  ])('a recursive exec of a test runner is judged: %s', (run) => {
    expect(fanOutProblems(job(run), 1)).toEqual(['ci#Run tests: names no --workspace-concurrency']);
  });

  it('an uncapped recursive test command in another workflow is caught', async () => {
    const text = await read(RELEASE);
    const mutated = text.replace(
      '    steps:\n',
      '    steps:\n      - run: pnpm -r --if-present run test\n',
    );
    expect(mutated).not.toBe(text);
    expect(uncappedProblems(parseYamlDocument(text), 1)).toEqual([]);
    expect(uncappedProblems(parseYamlDocument(mutated), 1)).toHaveLength(1);
  });

  it('a line that only reads VITEST_MAX_WORKERS is flagged (a safe false alarm)', () => {
    expect(workerOverrides('x.yml', '[ -z "${VITEST_MAX_WORKERS:-}" ] || exit 1')).toEqual([
      'x.yml:1',
    ]);
  });

  it('accepts the capped shapes', () => {
    for (const run of [
      'pnpm -r --workspace-concurrency=1 --if-present run test',
      'pnpm --recursive --workspace-concurrency 1 run test',
      'pnpm -r run --workspace-concurrency=1 test',
      'pnpm -r --workspace-concurrency=1 --filter ./packages/x test -- --reporter=dot',
      'env X=1 time pnpm -r --workspace-concurrency=1 test',
      'pnpm -r --workspace-concurrency=1 exec vitest run',
    ]) {
      expect(fanOutProblems(job(run), 1)).toEqual([]);
    }
    expect(fanOutProblems(job('pnpm -r --workspace-concurrency=2 run test'), 2)).toEqual([]);
    // Neither recursive nor a test script: not judged.
    expect(
      recursiveTestRuns(job('pnpm run test && pnpm -r run build && echo pnpm -r run test')),
    ).toEqual([]);
    // Not a test runner, or not recursive: not judged.
    expect(recursiveTestRuns(job('pnpm -r exec tsc --noEmit && pnpm exec vitest run'))).toEqual([]);
    // An uncapped run is still a problem to uncappedProblems; no run at all is not.
    expect(uncappedProblems({ jobs: { ci: { steps: [] } } }, 1)).toEqual([]);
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
