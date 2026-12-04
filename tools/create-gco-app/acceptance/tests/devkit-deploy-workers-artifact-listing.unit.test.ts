/**
 * UNIT — the `deploy-workers` artifact check, EXECUTED under the shell GitHub gives a
 * composite `shell: bash` step: `bash --noprofile --norc -e -o pipefail`.
 *
 * The step prints the first lines of `dist/`. It piped `ls` into `head`, which closes the
 * pipe after its last line, so `ls` failed on a long listing and pipefail failed a healthy
 * deploy (gco-devkit#1463). How `ls` fails depends on the SIGPIPE disposition it inherits:
 * at the default it is killed (141). Ignored, as on the CI job that reported this, the
 * write fails with EPIPE and GNU `ls` exits 2. The long listing runs under both.
 *
 * Every state the step can occupy: `dist/` missing, empty, short or longer than the
 * listing, and `ls` failing while it lists.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const ACTION = path.join(DEVKIT_ROOT, '.github/actions/deploy-workers/action.yml');
const STEP_NAME = 'Verify build artifacts exist';
const MISSING = '::error::dist/ is missing or empty';
const LISTED_LINES = 20;
// Enough listing to outlast the pipe buffer, so the writer is still running when a reader
// that stops early exits.
const LONG_DIST_ENTRIES = 5000;

interface Step {
  name?: string;
  shell?: string;
  run?: string;
}

function artifactStep(): Step & { run: string } {
  const action = parseYaml(readFileSync(ACTION, 'utf-8')) as { runs: { steps: Step[] } };
  const step = action.runs.steps.find((s) => s.name === STEP_NAME);
  if (step?.run === undefined) throw new Error(`${ACTION}: no "${STEP_NAME}" step`);
  return { ...step, run: step.run };
}

let work = '';
beforeEach(() => {
  work = mkdtempSync(path.join(tmpdir(), 'gco-deploy-listing-'));
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

function fillDist(entries: number): void {
  const dist = path.join(work, 'dist');
  mkdirSync(dist);
  for (let i = 0; i < entries; i += 1)
    writeFileSync(path.join(dist, `asset-with-a-long-file-name-${i}.js`), '');
}

const GITHUB_SHELL = ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c'];

function runStep(env: NodeJS.ProcessEnv = process.env, sigpipe: 'default' | 'ignored' = 'default') {
  const run = artifactStep().run;
  // An ignored signal stays ignored across exec, so the step's shell and its `ls` inherit it.
  const args =
    sigpipe === 'ignored'
      ? ['-c', `trap '' PIPE; exec bash ${GITHUB_SHELL.join(' ')} "$1"`, 'step', run]
      : [...GITHUB_SHELL, run];
  const result = spawnSync('bash', args, {
    cwd: work,
    encoding: 'utf-8',
    env,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const listingLines = (stdout: string) =>
  stdout.split('\n').filter((line) => line.includes('asset-with-a-long-file-name-'));

describe('deploy-workers: the artifact check', () => {
  it('is a bash step, which is what turns pipefail on', () => {
    expect(artifactStep().shell).toBe('bash');
  });

  it.each(['default', 'ignored'] as const)(
    'passes on a dist/ longer than the listing and prints only the first lines (SIGPIPE %s)',
    (sigpipe) => {
      fillDist(LONG_DIST_ENTRIES);
      const { status, stdout, stderr } = runStep(process.env, sigpipe);
      expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
      // `ls -la` prints a total line and the two dot entries first.
      expect(listingLines(stdout)).toHaveLength(LISTED_LINES - 3);
    },
  );

  it('passes on a short dist/ and lists all of it', () => {
    fillDist(3);
    const { status, stdout } = runStep();
    expect(status).toBe(0);
    expect(listingLines(stdout)).toHaveLength(3);
  });

  it('fails when dist/ is missing', () => {
    const { status, stdout } = runStep();
    expect(status).toBe(1);
    expect(stdout).toContain(MISSING);
  });

  it('fails when dist/ is empty', () => {
    fillDist(0);
    const { status, stdout } = runStep();
    expect(status).toBe(1);
    expect(stdout).toContain(MISSING);
  });

  it('still fails when ls itself fails while listing', () => {
    fillDist(3);
    const bin = path.join(work, 'bin');
    mkdirSync(bin);
    const stub = path.join(bin, 'ls');
    writeFileSync(
      stub,
      '#!/bin/bash\nif [ "$1" = "-la" ]; then echo "ls: read error" >&2; exit 2; fi\nexec /bin/ls "$@"\n',
    );
    chmodSync(stub, 0o755);
    const { status, stderr } = runStep({
      ...process.env,
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    });
    expect(status).toBe(2);
    expect(stderr).toContain('ls: read error');
  });
});
