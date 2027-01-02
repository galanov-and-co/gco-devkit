/**
 * UNIT — writing a workflow file's generated part by its marks: a missing file is written, a
 * marked file has its generated part rewritten, and an existing file without its marks is
 * refused, naming it.
 */
import { describe, expect, it } from 'vitest';

import { RELEASE_BEGIN_MARK, RELEASE_END_MARK, WHOLE_FILE_MARK } from './marks.js';
import { mergeWorkflow, workflowMarkProblem } from './workflow.js';

const CI = '.github/workflows/worker-api-ci.yml';
const RELEASE = '.github/workflows/release.yml';
const RENDERED_RELEASE = `${RELEASE_BEGIN_MARK}\nname: Release\njobs:\n  a:\n    runs-on: x\n${RELEASE_END_MARK}\n`;
const PRODUCT_JOB = '  notify:\n    needs: [a]\n    permissions:\n      contents: read\n    runs-on: x\n';

describe('mergeWorkflow', () => {
  it('writes a missing whole file with its mark on line 1', () => {
    expect(mergeWorkflow(CI, undefined, 'name: CI\n')).toBe(`${WHOLE_FILE_MARK}\nname: CI\n`);
  });

  it('rewrites a marked whole file', () => {
    expect(mergeWorkflow(CI, `${WHOLE_FILE_MARK}\nname: old\n`, 'name: CI\n')).toBe(`${WHOLE_FILE_MARK}\nname: CI\n`);
  });

  it.each([
    ['newer', '45.36.0', '45.36.0'],
    ['older', '45.9.0', '45.20.3'],
    ['of another major', '46.0.0', '46.0.0'],
  ])("keeps the product's renovate-version only when it is newer: %s", (_label, held, kept) => {
    const file = '.github/workflows/renovate.yml';
    const text = (version: string): string => `with:\n          renovate-version: "${version}"\n          token: x\n`;

    expect(mergeWorkflow(file, `${WHOLE_FILE_MARK}\n${text(held)}`, text('45.20.3'))).toBe(
      `${WHOLE_FILE_MARK}\n${text(kept)}`,
    );
  });

  it('refuses an existing whole file without its mark, naming it', () => {
    expect(() => mergeWorkflow(CI, 'name: hand-written\n', 'name: CI\n')).toThrow(/worker-api-ci\.yml/);
  });

  it('writes a missing release.yml as rendered', () => {
    expect(mergeWorkflow(RELEASE, undefined, RENDERED_RELEASE)).toBe(RENDERED_RELEASE);
  });

  it("keeps a product's jobs after release.yml's end mark", () => {
    const existing = `${RELEASE_BEGIN_MARK}\nname: old\n${RELEASE_END_MARK}\n${PRODUCT_JOB}`;

    expect(mergeWorkflow(RELEASE, existing, RENDERED_RELEASE)).toBe(RENDERED_RELEASE + PRODUCT_JOB);
  });

  it.each([
    ['no marks', 'name: hand-written\n'],
    ['no end mark', `${RELEASE_BEGIN_MARK}\nname: old\n${PRODUCT_JOB}`],
    ['an indented end mark', `${RELEASE_BEGIN_MARK}\nname: old\n  ${RELEASE_END_MARK}\n${PRODUCT_JOB}`],
    ['no begin mark on line 1', `name: old\n${RELEASE_END_MARK}\n`],
  ])('refuses a release.yml with %s, naming it', (_label, existing) => {
    expect(() => mergeWorkflow(RELEASE, existing, RENDERED_RELEASE)).toThrow(/release\.yml/);
  });
});

describe('workflowMarkProblem', () => {
  it('passes a marked file of either kind', () => {
    expect(workflowMarkProblem(CI, `${WHOLE_FILE_MARK}\nname: CI\n`)).toBeUndefined();
    expect(workflowMarkProblem(RELEASE, RENDERED_RELEASE + PRODUCT_JOB)).toBeUndefined();
  });

  it('reads marks with a CRLF ending', () => {
    expect(workflowMarkProblem(RELEASE, RENDERED_RELEASE.replaceAll('\n', '\r\n'))).toBeUndefined();
  });

  it('names what an unmarked file lacks', () => {
    expect(workflowMarkProblem(CI, 'name: CI\n')).toContain(WHOLE_FILE_MARK);
    expect(workflowMarkProblem(RELEASE, `${RELEASE_BEGIN_MARK}\n`)).toBe(`no line reads "${RELEASE_END_MARK}"`);
    expect(workflowMarkProblem(RELEASE, `name: old\n${RELEASE_END_MARK}\n`)).toBe(`line 1 is not "${RELEASE_BEGIN_MARK}"`);
    expect(workflowMarkProblem(RELEASE, 'name: old\n')).toBe(
      `line 1 is not "${RELEASE_BEGIN_MARK}", and no line reads "${RELEASE_END_MARK}"`,
    );
  });
});
