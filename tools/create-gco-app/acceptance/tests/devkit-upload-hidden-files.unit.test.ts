/**
 * UNIT — every `actions/upload-artifact` step in devkit's own workflows and composite actions whose `path` names a
 * hidden segment (`.out/`, `.vrt/`, `.maestro/`) sets `include-hidden-files: true`.
 *
 * WHAT IS GUARDED. Since v4.4 the action skips hidden files and directories unless `include-hidden-files` is true,
 * so such a step uploads nothing. With `if-no-files-found: warn` or `ignore` the job stays green. The Phase 7 sizing
 * run (gco-devkit#1301, run 44068909591) uploaded none of `acceptance/.out/`'s times and ledgers that way.
 *
 * A segment written as an expression (`${{ inputs.frontend-path }}`) cannot be judged here and counts as visible;
 * the rule reads the literal text of each `path` line.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process signal handlers and would turn this
 * fast PR gate into an acceptance run.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  compositeActionFiles,
  parseYamlDocument,
  workflowFiles,
} from '../harness/continue-on-error.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

interface UploadStep {
  /** `<file>#<job>#<step name>`, or `<file>#<step name>` in a composite action. */
  readonly location: string;
  readonly with: Readonly<Record<string, unknown>>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The upload-artifact steps of one parsed workflow or composite action. */
export function uploadSteps(file: string, doc: unknown): UploadStep[] {
  const root = asRecord(doc) ?? {};
  const groups: [string, unknown][] = [];
  const jobs = asRecord(root['jobs']);
  if (jobs !== undefined) {
    for (const [id, job] of Object.entries(jobs))
      groups.push([`${file}#${id}`, asRecord(job)?.['steps']]);
  } else {
    groups.push([file, asRecord(root['runs'])?.['steps']]);
  }
  const out: UploadStep[] = [];
  for (const [prefix, steps] of groups) {
    if (!Array.isArray(steps)) continue;
    steps.forEach((raw, index) => {
      const step = asRecord(raw) ?? {};
      if (typeof step['uses'] !== 'string' || !step['uses'].startsWith('actions/upload-artifact@'))
        return;
      const name = typeof step['name'] === 'string' ? step['name'] : `[${String(index)}]`;
      out.push({ location: `${prefix}#${name}`, with: asRecord(step['with']) ?? {} });
    });
  }
  return out;
}

/** The hidden segments one `path` line names: a segment starting with `.` that is not `.` or `..`. */
export function hiddenSegments(line: string): string[] {
  const literal = line.trim().replace(/^!/, '');
  return literal.split('/').filter((segment) => /^\.[^./]/.test(segment));
}

/** Every way a step departs from the rule. */
export function uploadProblems(step: UploadStep): string[] {
  const paths = typeof step.with['path'] === 'string' ? step.with['path'].split('\n') : [];
  const hidden = [...new Set(paths.flatMap(hiddenSegments))];
  if (hidden.length === 0 || step.with['include-hidden-files'] === true) return [];
  return [
    `${step.location}: uploads under ${hidden.join(', ')} without include-hidden-files: true`,
  ];
}

async function allUploadSteps(): Promise<UploadStep[]> {
  const files = [
    ...(await workflowFiles(DEVKIT_ROOT)),
    ...(await compositeActionFiles(DEVKIT_ROOT)),
  ];
  const steps: UploadStep[] = [];
  for (const file of files) {
    const text = await readFile(path.join(DEVKIT_ROOT, file), 'utf8');
    steps.push(...uploadSteps(file, parseYamlDocument(text)));
  }
  return steps;
}

describe('devkit .github — an upload of a hidden path includes hidden files', () => {
  it('every upload-artifact step under a hidden segment sets include-hidden-files: true', async () => {
    expect((await allUploadSteps()).flatMap(uploadProblems)).toEqual([]);
  });

  it('the scan is not vacuous: it reaches the acceptance uploads and a composite action', async () => {
    const locations = (await allUploadSteps()).map((s) => s.location);
    expect(locations).toContain(
      '.github/workflows/devkit-ci.yml#acceptance#Upload the times and the ledger',
    );
    expect(locations).toContain(
      '.github/workflows/gco-mobile-e2e-android.yml#android-e2e#Upload Maestro artifacts',
    );
    expect(locations).toContain(
      '.github/actions/build-frontend/action.yml#Upload Astro types artifact',
    );
  });

  it('negative control: the acceptance upload without the key is named', async () => {
    const text = await readFile(path.join(DEVKIT_ROOT, '.github/workflows/devkit-ci.yml'), 'utf8');
    const step = uploadSteps('devkit-ci.yml', parseYamlDocument(text)).find(
      (s) => s.location === 'devkit-ci.yml#acceptance#Upload the times and the ledger',
    )!;
    const rest = Object.fromEntries(
      Object.entries(step.with).filter(([key]) => key !== 'include-hidden-files'),
    );
    expect(uploadProblems({ ...step, with: rest })).toEqual([
      'devkit-ci.yml#acceptance#Upload the times and the ledger: uploads under .out without include-hidden-files: true',
    ]);
    expect(
      uploadProblems({ ...step, with: { ...rest, 'include-hidden-files': 'true' } }),
    ).toHaveLength(1);
  });

  it('reads hidden segments as the action does', () => {
    expect(hiddenSegments('tools/create-gco-app/acceptance/.out/times-*.json')).toEqual(['.out']);
    expect(hiddenSegments('!${{ inputs.path }}/.e2e/**')).toEqual(['.e2e']);
    expect(hiddenSegments('./dist/../coverage.out')).toEqual([]);
    expect(hiddenSegments('${{ runner.temp }}/production-server.log')).toEqual([]);
  });

  it('reads the steps of a workflow job and of a composite action', () => {
    const upload = { uses: 'actions/upload-artifact@v7', with: { path: '.x/' } };
    expect(
      uploadSteps('w.yml', { jobs: { j: { steps: [{ name: 'U', ...upload }, { run: 'true' }] } } }),
    ).toEqual([{ location: 'w.yml#j#U', with: { path: '.x/' } }]);
    expect(uploadSteps('a.yml', { runs: { using: 'composite', steps: [upload] } })).toEqual([
      { location: 'a.yml#[0]', with: { path: '.x/' } },
    ]);
  });
});
