/**
 * UNIT — the three scan reusables' result gates, EXECUTED rather than read.
 *
 * WHAT IS GUARDED. `gco-osv-scan.yml`, `gco-semgrep.yml` and `gco-secret-scan.yml` each
 * run their scan script with `continue-on-error: true` and re-assert the result in a
 * later step carrying `if: always()`. That step used to test `!= success` and print one
 * fixed message, which collapses four different outcomes into one claim:
 *
 *     success    the script ran and exited 0
 *     failure    the script ran and exited non-zero — findings, OR the script's own
 *                could-not-run guard, OR the invocation itself dying
 *     skipped    the step body NEVER EXECUTED — a job-level failure before it, such as
 *                the fleet runner's job-started admission hook refusing the job
 *     cancelled  the step was cancelled — run cancellation, concurrency supersession
 *
 * Under `!= success` a `skipped` scan was reported as "OSV scan reported findings", and a
 * reviewer was sent to `osv-scanner.toml` to suppress a vulnerability that does not exist
 * instead of to the fleet, as a gco-devkit pull request's run once showed. The gate could not report the cause it named — the vacuity class pointed
 * the other way (`portfolio/rules/devops/security-scanning.md` §1).
 *
 * WHY EXECUTED RATHER THAN STRING-MATCHED. The thing that goes wrong here is what the
 * script PRINTS and what it EXITS, per outcome. A test that grepped the YAML for `case`
 * would pass on a `case` whose arms say the wrong thing, and would reject a correct
 * rewrite. So each step's `run:` body is written to a file and executed under
 * `bash --noprofile --norc -e`, GitHub's own default shell form for a `run:` step, once
 * per outcome, and the COMPLETE stdout and exit code are asserted.
 *
 * WHY THE OUTCOME COMES THROUGH `env:`. For the executed body to be the body that ships,
 * the test must not rewrite it. So each gate step maps `SCAN_OUTCOME: ${{ steps.scan.outcome }}`
 * and the script reads `"$SCAN_OUTCOME"`; the test sets that variable and runs the text
 * verbatim. The mapping itself is asserted separately — without that, a step wired to the
 * wrong expression would still pass every execution row below.
 *
 * WHY `.unit.test.ts`. It reads only `DEVKIT_ROOT` — devkit's own workflows, no generated
 * scaffold — so per `devkit/rules/acceptance-suite.md` §6 it belongs under the
 * DEFAULT `pnpm test` config, where it gates every PR. It imports the leaf `devkit-root`
 * module, never `harness/index.ts`, whose barrel installs process-signal handlers at
 * import time.
 */

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { compileFunction } from 'node:vm';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const execFileAsync = promisify(execFile);

/** The expression every gate step must map into `SCAN_OUTCOME`. */
const OUTCOME_EXPRESSION = '${{ steps.scan.outcome }}';

interface Step {
  name?: string;
  if?: string;
  env?: Record<string, string>;
  run?: string;
  with?: { script?: string };
}

/** One workflow step, located by name, with the two things this file needs from it. */
interface GateStep {
  readonly env: Record<string, string>;
  readonly run: string;
}

const readStep = async (workflow: string, stepName: string): Promise<GateStep> => {
  const file = path.join(DEVKIT_ROOT, '.github/workflows', workflow);
  const doc = parseYaml(await readFile(file, 'utf8')) as {
    jobs?: Record<string, { steps?: Step[] }>;
  };
  const steps = Object.values(doc.jobs ?? {}).flatMap((job) => job.steps ?? []);
  if (steps.length === 0) {
    throw new Error(`${workflow}: no steps parsed — the workflow moved or stopped parsing`);
  }
  const step = steps.find((candidate) => candidate.name === stepName);
  if (step === undefined) {
    throw new Error(
      `${workflow}: no step named ${JSON.stringify(stepName)} — it was renamed or removed, and ` +
        'every row in this file was about to pass vacuously',
    );
  }
  if (typeof step.run !== 'string' || step.run.trim() === '') {
    throw new Error(`${workflow}: step ${JSON.stringify(stepName)} has no \`run:\` body`);
  }
  return { env: step.env ?? {}, run: step.run };
};

/**
 * The result of executing a `run:` body the way GitHub would.
 *
 * BOTH STREAMS, because the job log is both. A step's stderr lands in the log beside its
 * stdout, indistinguishable to the reader the message is written for — and `::error::`
 * annotations are honoured on either. Asserting stdout alone leaves a whole stream
 * unguarded: a false `OSV scan reported findings` echoed to stderr in the `skipped` arm
 * reads exactly like the defect this file exists to close, and survived a mutation of
 * that arm. `stderr` is therefore pinned to `''` on every gate row, and `stdout` to `''`
 * on every Job Summary row (that step's output belongs in `$GITHUB_STEP_SUMMARY`, not in
 * the log).
 */
interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

let scratch: string;

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'gco-scan-gate-'));
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/**
 * Execute a step's `run:` body verbatim.
 *
 * GitHub's default shell for a `run:` step on Linux is `bash -e {0}` — the body is
 * written to a file and executed, never passed as `-c`. Reproduced here so a body that
 * relies on `-e` (or is broken by it) behaves the same way under test as in CI. The cwd
 * is an empty scratch directory: no `osv-scan.log`, no `semgrep.json`, so the
 * presentation branches take their no-report path unless a row writes one.
 */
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

/** One outcome value and the complete stdout plus exit code the gate owes it. */
interface Row {
  readonly outcome: string;
  readonly code: number;
  readonly stdout: string;
}

/**
 * The five cells of the enumeration, per workflow. `''` and `neutral` are two spellings
 * of the same unrecognised cell — the first is what an interpolation of a renamed step id
 * yields, the second stands for a value GitHub might add later.
 */
const gates: readonly { workflow: string; rows: readonly Row[] }[] = [
  {
    workflow: 'gco-osv-scan.yml',
    rows: [
      {
        outcome: 'success',
        code: 0,
        stdout: 'No known vulnerabilities and no licence-allowlist violations.\n',
      },
      {
        outcome: 'failure',
        code: 1,
        stdout:
          '::error::OSV scan step failed. Either the scan reported findings — known vulnerabilities, licence-allowlist violations, or both — or the scan could not run. See the Job Summary for which.\n' +
          'If it reported findings: remediate a vulnerability, or record a licence decision as a [[PackageOverrides]] entry in osv-scanner.toml with a reason.\n',
      },
      {
        outcome: 'skipped',
        code: 1,
        stdout:
          "::error::OSV scan did not run (scan step outcome: 'skipped'). No vulnerability and no licence violation was measured. Look at why the job stopped before the scan, not at osv-scanner.toml.\n",
      },
      {
        outcome: 'cancelled',
        code: 1,
        stdout:
          "::error::OSV scan did not run (scan step outcome: 'cancelled'). No vulnerability and no licence violation was measured. Look at why the job stopped before the scan, not at osv-scanner.toml.\n",
      },
      {
        outcome: '',
        code: 1,
        stdout:
          "::error::OSV scan step outcome was not recognised: ''. The scan result is unknown, so this gate fails closed.\n",
      },
      {
        outcome: 'neutral',
        code: 1,
        stdout:
          "::error::OSV scan step outcome was not recognised: 'neutral'. The scan result is unknown, so this gate fails closed.\n",
      },
    ],
  },
  {
    workflow: 'gco-semgrep.yml',
    rows: [
      { outcome: 'success', code: 0, stdout: 'No high severity security issues found.\n' },
      {
        outcome: 'failure',
        code: 1,
        stdout:
          '::error::Semgrep scan step failed. Either the scan reported high severity (ERROR-level) findings, or the scan could not run. See the Job Summary for which.\n' +
          'If it reported findings: review and fix them before merging.\n',
      },
      {
        outcome: 'skipped',
        code: 1,
        stdout:
          "::error::Semgrep scan did not run (scan step outcome: 'skipped'). No finding of any severity was measured. Look at why the job stopped before the scan.\n",
      },
      {
        outcome: 'cancelled',
        code: 1,
        stdout:
          "::error::Semgrep scan did not run (scan step outcome: 'cancelled'). No finding of any severity was measured. Look at why the job stopped before the scan.\n",
      },
      {
        outcome: '',
        code: 1,
        stdout:
          "::error::Semgrep scan step outcome was not recognised: ''. The scan result is unknown, so this gate fails closed.\n",
      },
      {
        outcome: 'neutral',
        code: 1,
        stdout:
          "::error::Semgrep scan step outcome was not recognised: 'neutral'. The scan result is unknown, so this gate fails closed.\n",
      },
    ],
  },
  {
    workflow: 'gco-secret-scan.yml',
    rows: [
      { outcome: 'success', code: 0, stdout: 'No secrets found.\n' },
      {
        // The `failure` sentence is this workflow's original wording, kept verbatim: it
        // was already a disjunction and already true of every way the script can fail.
        outcome: 'failure',
        code: 1,
        stdout:
          '::error::Secret scan failed. Either a credential was found, or the scan could not run.\n' +
          'If a credential was found: rotate it first — it is already on GitHub — then remove it from history.\n',
      },
      {
        outcome: 'skipped',
        code: 1,
        stdout:
          "::error::Secret scan did not run (scan step outcome: 'skipped'). No credential was searched for. Look at why the job stopped before the scan.\n",
      },
      {
        outcome: 'cancelled',
        code: 1,
        stdout:
          "::error::Secret scan did not run (scan step outcome: 'cancelled'). No credential was searched for. Look at why the job stopped before the scan.\n",
      },
      {
        outcome: '',
        code: 1,
        stdout:
          "::error::Secret scan step outcome was not recognised: ''. The scan result is unknown, so this gate fails closed.\n",
      },
      {
        outcome: 'neutral',
        code: 1,
        stdout:
          "::error::Secret scan step outcome was not recognised: 'neutral'. The scan result is unknown, so this gate fails closed.\n",
      },
    ],
  },
];

describe.each(gates)('$workflow — Gate on scan result', ({ workflow, rows }) => {
  it('reads the scan outcome through SCAN_OUTCOME, mapped to the step outcome itself', async () => {
    const step = await readStep(workflow, 'Gate on scan result');
    expect(step.env['SCAN_OUTCOME']).toBe(OUTCOME_EXPRESSION);
  });

  it('never tests the outcome with a bare `!= "success"` collapse', async () => {
    const step = await readStep(workflow, 'Gate on scan result');
    expect(step.run).not.toMatch(/!=\s*"success"/);
  });

  it.each(rows)('outcome $outcome -> exit $code, with the message that cell owes', async (row) => {
    const step = await readStep(workflow, 'Gate on scan result');
    const result = await runBody(step.run, { SCAN_OUTCOME: row.outcome });
    expect(result.stdout).toBe(row.stdout);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(row.code);
  });
});

/**
 * The Job Summary step carried the same collapse: its `else` arm printed "Findings
 * reported — review the scan output below" for a scan that never ran, directly above
 * "Scan produced no output." It is presentation rather than a gate, so it always exits 0;
 * what is asserted is the whole summary it appends.
 */
describe('gco-osv-scan.yml — Create Job Summary', () => {
  const heading = '## OSV Dependency Scan — vulnerabilities and licences\n\n';
  const fence = '\n```\nScan produced no output.\n```\n';

  const summaries: readonly { outcome: string; body: string }[] = [
    { outcome: 'success', body: 'No known vulnerabilities and no licence-allowlist violations.\n' },
    {
      outcome: 'failure',
      body:
        'The scan step failed. Either findings were reported — known vulnerabilities,\n' +
        'licence-allowlist violations, or both; either one fails the scan on its own, so\n' +
        'check which table is populated below — or the scan could not run.\n',
    },
    {
      outcome: 'skipped',
      body:
        "The scan did not run (scan step outcome: 'skipped'). Nothing below was measured.\n",
    },
    {
      outcome: 'cancelled',
      body:
        "The scan did not run (scan step outcome: 'cancelled'). Nothing below was measured.\n",
    },
    // Both spellings of the unrecognised cell, matching the gate rows above: `''` is what
    // an interpolation of a renamed step id yields, `neutral` stands for a value GitHub
    // might add later.
    {
      outcome: '',
      body: "The scan step outcome was not recognised: ''. The scan result is unknown.\n",
    },
    {
      outcome: 'neutral',
      body:
        "The scan step outcome was not recognised: 'neutral'. The scan result is unknown.\n",
    },
  ];

  it('reads the scan outcome through SCAN_OUTCOME, mapped to the step outcome itself', async () => {
    const step = await readStep('gco-osv-scan.yml', 'Create Job Summary');
    expect(step.env['SCAN_OUTCOME']).toBe(OUTCOME_EXPRESSION);
  });

  it.each(summaries)('outcome $outcome -> the summary that cell owes', async ({ outcome, body }) => {
    const step = await readStep('gco-osv-scan.yml', 'Create Job Summary');
    const summaryFile = path.join(scratch, `summary-${outcome === '' ? 'empty' : outcome}.md`);
    await writeFile(summaryFile, '', 'utf8');
    const result = await runBody(step.run, {
      SCAN_OUTCOME: outcome,
      GITHUB_STEP_SUMMARY: summaryFile,
    });
    expect(result.code).toBe(0);
    // The whole point of this step is that it writes to the summary FILE. Anything it
    // puts in the job log instead is a claim nobody asked it to make — the old
    // "Findings reported" sentence on stdout survived a mutation here.
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
    expect(await readFile(summaryFile, 'utf8')).toBe(heading + body + fence);
  });
});

/** Semgrep's two presentation steps, for a scan that left no `semgrep.json`. */
describe('gco-semgrep.yml — a scan with no results', () => {
  const rows = [
    { outcome: 'success', summary: 'The scan step succeeded but left no readable results. The scan result is unknown.', comment: '**No scan results** - The scan step succeeded' },
    { outcome: 'failure', summary: 'The scan step failed and left no readable results. See its log.', comment: '**Scan failed** - The scan step failed' },
    { outcome: 'skipped', summary: "The scan did not run (scan step outcome: 'skipped'). Nothing was measured.", comment: '**Scan did not run** - Nothing was measured.' },
    { outcome: 'cancelled', summary: "The scan did not run (scan step outcome: 'cancelled'). Nothing was measured.", comment: '**Scan cancelled** - Nothing was measured.' },
    { outcome: 'neutral', summary: "The scan step outcome was not recognised: 'neutral'. The scan result is unknown.", comment: "not recognised: 'neutral'" },
  ] as const;

  const commentStep = async (): Promise<Step> => {
    const file = path.join(DEVKIT_ROOT, '.github/workflows/gco-semgrep.yml');
    const doc = parseYaml(await readFile(file, 'utf8')) as { jobs: Record<string, { steps: Step[] }> };
    const step = Object.values(doc.jobs)
      .flatMap((job) => job.steps)
      .find((candidate) => candidate.name === 'Comment on PR');
    if (step?.with?.script === undefined) throw new Error('gco-semgrep.yml has no comment script');
    return step;
  };

  /** The comment the step's script posts, `results` being what `semgrep.json` holds, if it exists. */
  const commentFor = async (outcome: string, results?: unknown): Promise<string> => {
    const { with: inputs } = await commentStep();
    const bodies: string[] = [];
    const readFileSync = (): string => {
      if (results === undefined) throw new Error('ENOENT');
      return JSON.stringify({ results });
    };
    const script = compileFunction(inputs?.script ?? '', ['require', 'process', 'console', 'context', 'github']) as (
      ...args: unknown[]
    ) => void;
    script(
      () => ({ readFileSync }),
      { env: { SCAN_OUTCOME: outcome } },
      { log: () => undefined },
      { payload: { repository: { html_url: 'https://example.com/r' } }, runId: 1, issue: { number: 1 }, repo: {} },
      { rest: { issues: { createComment: ({ body }: { body: string }) => bodies.push(body) } } },
    );
    expect(bodies).toHaveLength(1);
    return bodies[0]!;
  };

  it('both steps read the scan outcome through SCAN_OUTCOME', async () => {
    expect((await readStep('gco-semgrep.yml', 'Create Job Summary')).env['SCAN_OUTCOME']).toBe(OUTCOME_EXPRESSION);
    expect((await commentStep()).env?.['SCAN_OUTCOME']).toBe(OUTCOME_EXPRESSION);
  });

  it.each(rows)('outcome $outcome -> a summary and a comment that say what happened', async ({ outcome, summary, comment }) => {
    const step = await readStep('gco-semgrep.yml', 'Create Job Summary');
    const summaryFile = path.join(scratch, `semgrep-${outcome}.md`);
    await writeFile(summaryFile, '', 'utf8');
    const result = await runBody(step.run, { SCAN_OUTCOME: outcome, GITHUB_STEP_SUMMARY: summaryFile });
    expect(result).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(await readFile(summaryFile, 'utf8')).toBe(`## Semgrep Security Scan Results\n${summary}\n`);

    const posted = await commentFor(outcome);
    expect(posted).toContain(comment);
    // There is no report to point at.
    expect(posted).not.toContain('JSON report');
  });

  const finding = (severity: string): object => ({ check_id: 'rule', path: 'a.ts', start: { line: 1 }, extra: { severity } });
  const summaryOf = async (outcome: string, report: string): Promise<string> => {
    const step = await readStep('gco-semgrep.yml', 'Create Job Summary');
    const summaryFile = path.join(scratch, 'semgrep-report.md');
    const reportFile = path.join(scratch, 'semgrep.json');
    await writeFile(summaryFile, '', 'utf8');
    await writeFile(reportFile, report, 'utf8');
    try {
      const result = await runBody(step.run, { SCAN_OUTCOME: outcome, GITHUB_STEP_SUMMARY: summaryFile });
      expect(result).toEqual({ code: 0, stdout: '', stderr: '' });
      return await readFile(summaryFile, 'utf8');
    } finally {
      await rm(reportFile);
    }
  };

  it.each([
    { outcome: 'success', severities: [], says: ['No Issues Found', 'No security issues found!'] },
    { outcome: 'success', severities: ['WARNING'], says: ['No Blocking Issues', 'Found **1**'] },
    { outcome: 'failure', severities: [], says: ['### Scan Failed', '**Scan failed**'] },
    { outcome: 'failure', severities: ['WARNING'], says: ['### Scan Failed', '**Scan failed**'] },
    { outcome: 'failure', severities: ['ERROR'], says: ['### Action Required', 'High Severity Issues (Action Required)'] },
  ])('a report with $severities and outcome $outcome -> $says', async ({ outcome, severities, says }) => {
    const results = severities.map(finding);
    const summary = await summaryOf(outcome, JSON.stringify({ results }));
    const comment = await commentFor(outcome, results);
    expect(summary).toContain(says[0]);
    expect(comment).toContain(says[1]);
    const failed = says[0] === '### Scan Failed';
    for (const text of [summary, comment]) {
      expect(text.includes('the scan result is unknown')).toBe(failed);
      if (failed) expect(text).not.toMatch(/passed security checks|No Blocking Issues/);
    }
  });

  it.each(['not json', '{}', ''])('an unreadable report (%j) is no readable result', async (report) => {
    expect(await summaryOf('failure', report)).toContain('The scan step failed and left no readable results.');
    expect(await commentFor('failure', null)).toContain('The scan step failed and left no readable results.');
  });

  it('a scan with results keeps its comment and the link to the report', async () => {
    const posted = await commentFor('success', []);
    expect(posted).toContain('**No security issues found!**');
    expect(posted).toContain('JSON report');
  });
});

describe('gco-website-ci.yml — the Lighthouse host class step, with no reports', () => {
  const STEP = 'Report Lighthouse host class (benchmarkIndex band, warn-only)';

  it('reads the outcome through its environment', async () => {
    expect((await readStep('gco-website-ci.yml', STEP)).env['LIGHTHOUSE_OUTCOME']).toBe('${{ steps.lighthouse.outcome }}');
  });

  it.each([
    ['success', 1],
    ['failure', 0],
    ['skipped', 0],
  ])('outcome %s -> exit %i', async (outcome, code) => {
    const { run } = await readStep('gco-website-ci.yml', STEP);
    expect((await runBody(run, { LIGHTHOUSE_OUTCOME: outcome })).code).toBe(code);
  });
});
