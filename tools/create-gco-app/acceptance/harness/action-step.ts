/**
 * One `run:` step of a composite action under `.github/actions`, run as the Actions runner runs it: the step's own
 * text from `action.yml`, under the runner's bash flags, with a `GITHUB_OUTPUT` of its own.
 *
 * `actionsDir` is where the actions lie, so a test can run them through a symlink or from a copy it has changed.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { parse as parseYaml } from 'yaml';

import { DEVKIT_ROOT } from './devkit-root.js';

/** `shell: bash` on GitHub: https://docs.github.com/actions/reference/workflow-syntax-for-github-actions#jobsjob_idstepsshell */
const RUNNER_BASH = ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c'];

/**
 * What the output file holds before the step, unless a test says otherwise: a line without its end, as a program that
 * a script starts may leave it. The script's own output must not end up on that line.
 */
const UNFINISHED = 'earlier=unfinished';

export interface ActionStep {
  name?: string;
  id?: string;
  run?: string;
}

export interface StepResult {
  status: number;
  /** stdout and stderr. */
  out: string;
  /** What the step wrote to `GITHUB_OUTPUT`: the lines after `before`, or all of the file when it went on with that line. */
  outputs: string;
}

/** The checkout's actions by a path one folder of which is a symlink, made in `dir`. */
export function linkedActions(dir: string): string {
  const link = path.join(mkdtempSync(path.join(dir, 'linked-')), 'devkit');
  symlinkSync(DEVKIT_ROOT, link);
  return path.join(link, '.github/actions');
}

export function actionSteps(actionsDir: string, action: string): ActionStep[] {
  const text = readFileSync(path.join(actionsDir, action, 'action.yml'), 'utf-8');
  return (parseYaml(text) as { runs: { steps?: ActionStep[] } }).runs.steps ?? [];
}

/** Asynchronous: a test's stand-in server answers from this process. */
export function runActionStep(
  actionsDir: string,
  action: string,
  stepName: string,
  { cwd, env = {}, before = UNFINISHED }: { cwd: string; env?: Record<string, string>; before?: string },
): Promise<StepResult> {
  const step = actionSteps(actionsDir, action).find(({ name }) => name === stepName);
  if (step?.run === undefined) throw new Error(`${action}/action.yml has no \`run:\` step named "${stepName}"`);
  const files = mkdtempSync(path.join(tmpdir(), 'gco-action-step-'));
  const outputFile = path.join(files, 'output');
  writeFileSync(outputFile, before);
  // No GitHub or Cloudflare state of the host, so a run in CI and a local one read the same.
  const inherited = Object.entries(process.env).filter(([key]) => !/^(GITHUB_|CLOUDFLARE_)/.test(key));
  return new Promise((resolve) => {
    execFile(
      'bash',
      [...RUNNER_BASH, step.run ?? ''],
      {
        cwd,
        env: {
          ...Object.fromEntries(inherited),
          GITHUB_ACTION_PATH: path.join(actionsDir, action),
          GITHUB_OUTPUT: outputFile,
          ...env,
        },
      },
      (error, stdout, stderr) => {
        const text = readFileSync(outputFile, 'utf-8');
        const outputs = text === before ? '' : text.startsWith(`${before}\n`) ? text.slice(before.length + 1) : text;
        rmSync(files, { recursive: true, force: true });
        resolve({ status: error === null ? 0 : typeof error.code === 'number' ? error.code : 1, out: stdout + stderr, outputs });
      },
    );
  });
}
