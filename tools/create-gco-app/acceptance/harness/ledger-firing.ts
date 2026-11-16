/**
 * Run the `ledger-firing` composite action's `run:` bodies VERBATIM against a
 * real scaffold, the way `gco-osv-scan.yml` runs them in CI.
 *
 * The bodies are read from `.github/actions/ledger-firing/action.yml` in this
 * checkout, never restated, so the text under test is the text that ships.
 * They run as GitHub runs a composite `shell: bash` step
 * (`bash --noprofile --norc -eo pipefail {0}`), with `GITHUB_ACTION_PATH` at
 * the action directory and a private `RUNNER_TEMP`. Nothing is written into
 * the scaffold: the check reads `./osv-scanner.toml` from `cwd` and the scan
 * log from an absolute path outside it.
 *
 * A leaf module: it imports no harness barrel, so it installs no signal
 * handlers of its own.
 */

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { DEVKIT_ROOT } from './devkit-root.js';

const execFileAsync = promisify(execFile);

export const LEDGER_FIRING_ACTION_DIR = path.join(DEVKIT_ROOT, '.github/actions/ledger-firing');
const INSTALL_STEP = 'Install the ledger parser (outside every checkout)';
const CHECK_STEP = 'Check every override fired';

export interface LedgerRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface LedgerFiring {
  /** Run the check body in `cwd` against the log at `log`, with `region`. */
  check(opts: { cwd: string; log: string; region: string }): Promise<LedgerRun>;
  /** Write a scan log to a file outside every scaffold and return its absolute path. */
  writeLog(output: string): Promise<string>;
  /** Remove the scratch directory: the installed parser, the logs, `RUNNER_TEMP`. */
  dispose(): Promise<void>;
}

async function runBody(
  body: string,
  cwd: string,
  scratch: string,
  env: Record<string, string>,
): Promise<LedgerRun> {
  const script = path.join(scratch, `body-${Math.random().toString(36).slice(2)}.sh`);
  await writeFile(script, body, 'utf8');
  try {
    const run = execFileAsync(
      'bash',
      ['--noprofile', '--norc', '-eo', 'pipefail', script],
      { cwd, env: { PATH: process.env['PATH'] ?? '', HOME: scratch, ...env } },
    );
    // `execFile` ignores a `stdio` option and leaves stdin an open pipe, so end it:
    // a step that reads stdin sees EOF instead of hanging (gco-devkit#1272).
    run.child.stdin?.end();
    const { stdout, stderr } = await run;
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? -1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
  }
}

/**
 * Install the action's parser once (the real `npm ci` from its committed
 * lockfile) and return a runner for its check body. Throws when a step is
 * missing or the install fails, naming which.
 */
export async function prepareLedgerFiring(): Promise<LedgerFiring> {
  const action = parseYaml(
    await readFile(path.join(LEDGER_FIRING_ACTION_DIR, 'action.yml'), 'utf8'),
  ) as { runs?: { steps?: { name?: string; run?: string }[] } };
  const body = (name: string): string => {
    const run = action.runs?.steps?.find((step) => step.name === name)?.run;
    if (typeof run !== 'string') {
      throw new Error(`ledger-firing action.yml: no step ${JSON.stringify(name)} with a run: body`);
    }
    return run;
  };
  const scratch = await mkdtemp(path.join(tmpdir(), 'gco-ledger-firing-t3-'));
  const runnerTemp = await mkdtemp(path.join(scratch, 'runner-temp-'));
  const base = { RUNNER_TEMP: runnerTemp, GITHUB_ACTION_PATH: LEDGER_FIRING_ACTION_DIR };

  const install = await runBody(body(INSTALL_STEP), scratch, scratch, base);
  if (install.code !== 0) {
    await rm(scratch, { recursive: true, force: true });
    throw new Error(`ledger-firing install step failed:\n${install.stdout}\n${install.stderr}`);
  }
  const checkBody = body(CHECK_STEP);
  return {
    check: ({ cwd, log, region }) =>
      runBody(checkBody, cwd, scratch, { ...base, LOG: log, REGION: region }),
    writeLog: async (output) => {
      const log = path.join(await mkdtemp(path.join(scratch, 'log-')), 'osv-scan.log');
      await writeFile(log, output, 'utf8');
      return log;
    },
    dispose: () => rm(scratch, { recursive: true, force: true }),
  };
}
