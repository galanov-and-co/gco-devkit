/**
 * UNIT — `gco-osv-scan.yml` runs the ledger firing check, and its gate, EXECUTED.
 *
 * WHAT IS GUARDED. The reusable calls `.github/actions/ledger-firing@v1` after the scan,
 * on the scan's own log, whenever the scan RAN, and `Gate on ledger firing` re-asserts the
 * step's outcome (gco-devkit#237). What goes wrong here is wiring and branching: an `if:`
 * that drops `failure` stops checking the ledger of a vulnerability-red scan, a gate that
 * passes `failure` makes the check decorative, and a template that stops passing
 * `override-region: hand-authored` turns every fresh scaffold red on baseline entries it
 * does not trip. So the wiring is asserted as whole values, and the gate and summary
 * bodies are executed verbatim once per outcome, as
 * `devkit-scan-gate-outcomes.unit.test.ts` does for the scan's own gate.
 *
 * The action itself is guarded by `devkit-ledger-firing-action.unit.test.ts`.
 *
 * WHY `.unit.test.ts`. It reads devkit's own files and scaffolds nothing, so it gates
 * every PR under the default config.
 */

import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';

const execFileAsync = promisify(execFile);

const REUSABLE = path.join(DEVKIT_ROOT, '.github/workflows/gco-osv-scan.yml');
const TEMPLATE = path.join(PACKAGE_ROOT, 'templates/.github/workflows/common/osv-scan.yml.eta');

interface Step {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
  'continue-on-error'?: boolean;
  'working-directory'?: string;
}

interface Workflow {
  on?: { workflow_call?: { inputs?: Record<string, unknown> } };
  jobs?: Record<string, { steps?: Step[]; with?: Record<string, unknown>; uses?: string }>;
}

let workflow: Workflow;
let steps: Step[];
let scratch: string;

/** The step, or `undefined` — so a missing step fails on the asserted value, not in the extractor. */
const stepNamed = (name: string): Step | undefined => steps.find((step) => step.name === name);

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Run a `run:` body the way GitHub runs a workflow step: `bash --noprofile --norc -e {0}`. */
const runBody = async (body: string, env: Record<string, string>): Promise<RunResult> => {
  const script = path.join(scratch, `body-${Math.random().toString(36).slice(2)}.sh`);
  await writeFile(script, body, 'utf8');
  try {
    const { stdout, stderr } = await execFileAsync('bash', ['--noprofile', '--norc', '-e', script], {
      cwd: scratch,
      env: { PATH: process.env['PATH'] ?? '', ...env },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? -1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
  }
};

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'gco-osv-ledger-'));
  workflow = parseYaml(await readFile(REUSABLE, 'utf8')) as Workflow;
  steps = workflow.jobs?.['osv-scan']?.steps ?? [];
});

afterAll(async () => {
  if (scratch !== undefined) await rm(scratch, { recursive: true, force: true });
});

describe('gco-osv-scan.yml — the ledger check is wired in', () => {
  it('declares override-region, defaulting to all', () => {
    expect(workflow.on?.workflow_call?.inputs?.['override-region']).toEqual({
      description:
        'Which osv-scanner.toml region must fire (check-override-firing --region): `all` for a hand-maintained ledger, `hand-authored` for a generated one',
      required: false,
      type: 'string',
      default: 'all',
    });
  });

  it('runs the check after the scan, on its log, whenever the scan ran', () => {
    expect(steps.map((step) => step.name)).toEqual([
      'Record runner identity',
      'Checkout repository',
      'Install pnpm',
      'Run OSV scan',
      'Check ledger overrides fire',
      'Create Job Summary',
      'Add the ledger check to the Job Summary',
      'Gate on scan result',
      'Gate on ledger firing',
    ]);
    expect(stepNamed('Check ledger overrides fire')).toEqual({
      name: 'Check ledger overrides fire',
      id: 'ledger',
      if: "steps.scan.outcome == 'success' || steps.scan.outcome == 'failure'",
      'continue-on-error': true,
      uses: 'galanov-and-co/gco-devkit/.github/actions/ledger-firing@v1',
      with: { log: 'osv-scan.log', region: '${{ inputs.override-region }}' },
    });
  });

  it('maps the ledger outcome into the summary and the gate through env:', () => {
    for (const name of ['Add the ledger check to the Job Summary', 'Gate on ledger firing']) {
      const step = stepNamed(name);
      expect(step?.if, name).toBe('always()');
      expect(step?.env, name).toEqual({ LEDGER_OUTCOME: '${{ steps.ledger.outcome }}' });
    }
  });
});

describe('gco-osv-scan.yml — Gate on ledger firing, per outcome', () => {
  const rows: readonly { outcome: string; code: number; stdout: string }[] = [
    { outcome: 'success', code: 0, stdout: 'Ledger check passed.\n' },
    {
      outcome: 'failure',
      code: 1,
      stdout:
        "::error::Licence ledger check failed: an osv-scanner.toml [[PackageOverrides]] entry fired no line, or the check could not run. See the Job Summary for the tool's report.\n" +
        'Correct the entry\'s name or delete it; never narrow override-region to make the check pass.\n',
    },
    {
      outcome: 'skipped',
      code: 0,
      stdout: 'Ledger check did not run because the scan did not run; Gate on scan result fails this job.\n',
    },
    {
      outcome: 'cancelled',
      code: 1,
      stdout:
        "::error::Ledger check outcome was not recognised: 'cancelled'. The ledger result is unknown, so this gate fails closed.\n",
    },
    {
      outcome: '',
      code: 1,
      stdout:
        "::error::Ledger check outcome was not recognised: ''. The ledger result is unknown, so this gate fails closed.\n",
    },
    {
      outcome: 'neutral',
      code: 1,
      stdout:
        "::error::Ledger check outcome was not recognised: 'neutral'. The ledger result is unknown, so this gate fails closed.\n",
    },
  ];

  for (const row of rows) {
    it(`${JSON.stringify(row.outcome)} → exit ${row.code}`, async () => {
      const body = stepNamed('Gate on ledger firing')?.run;
      expect(typeof body, 'Gate on ledger firing has no run: body').toBe('string');
      const run = await runBody(body!, { LEDGER_OUTCOME: row.outcome });
      expect(run).toEqual({ code: row.code, stdout: row.stdout, stderr: '' });
    });
  }
});

describe('gco-osv-scan.yml — the ledger section of the Job Summary', () => {
  const HEADER = '\n## Licence ledger — every override fired\n\n';
  const lines: Record<string, string> = {
    success:
      'Every checked [[PackageOverrides]] entry fired its line, or the checked region is empty (the step log carries a notice).\n',
    failure:
      "The ledger check failed: an override fired nothing, the ledger is malformed, or the check could not run. The tool's output is below.\n",
    skipped: 'The ledger check did not run, because the scan did not run. Nothing below was measured.\n',
    cancelled: "The ledger check outcome was not recognised: 'cancelled'. The ledger result is unknown.\n",
  };

  const summarise = async (outcome: string, resultLog: string | undefined): Promise<RunResult & { summary: string }> => {
    const body = stepNamed('Add the ledger check to the Job Summary')?.run;
    expect(typeof body, 'the ledger summary step has no run: body').toBe('string');
    const runnerTemp = await mkdtemp(path.join(scratch, 'rt-'));
    if (resultLog !== undefined) {
      await mkdir(path.join(runnerTemp, 'gco-ledger-firing'), { recursive: true });
      await writeFile(path.join(runnerTemp, 'gco-ledger-firing', 'result.log'), resultLog, 'utf8');
    }
    const summaryFile = path.join(runnerTemp, 'summary.md');
    const run = await runBody(body!, {
      LEDGER_OUTCOME: outcome,
      RUNNER_TEMP: runnerTemp,
      GITHUB_STEP_SUMMARY: summaryFile,
    });
    return { ...run, summary: await readFile(summaryFile, 'utf8') };
  };

  for (const [outcome, line] of Object.entries(lines)) {
    it(`${outcome}: names the outcome and prints the tool's output`, async () => {
      const report = 'Checked 1 override(s) …\nEvery checked override produced its matching line.\n';
      const run = await summarise(outcome, report);
      expect(run).toEqual({
        code: 0,
        stdout: '',
        stderr: '',
        summary: HEADER + line + '\n```\n' + report + '```\n',
      });
    });
  }

  it('says so when the check left no output', async () => {
    const run = await summarise('skipped', undefined);
    expect(run.summary).toBe(HEADER + lines['skipped'] + '\n```\nThe check produced no output.\n```\n');
  });
});

describe('the scaffold template passes override-region: hand-authored', () => {
  it('emits the region for a generated ledger', async () => {
    const raw = await readFile(TEMPLATE, 'utf8');
    // No unit test renders templates. With no template tag in the file, the raw text IS
    // the rendered output; if a tag is ever added this fails instead of parsing an
    // unrendered template.
    expect(raw.includes('<%'), `${TEMPLATE} carries a template tag`).toBe(false);
    const caller = parseYaml(raw) as Workflow;
    expect(caller.jobs?.['osv-scan']?.uses).toBe('galanov-and-co/gco-devkit/.github/workflows/gco-osv-scan.yml@v1');
    expect(caller.jobs?.['osv-scan']?.with).toEqual({
      'config-path': 'osv-scanner.toml',
      'override-region': 'hand-authored',
    });
  });
});
