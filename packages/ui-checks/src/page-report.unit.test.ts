import type { TestCase, TestResult } from '@playwright/test/reporter';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import PageReport, { CHECKED, PROBLEMS } from './page-report.ts';
import { note } from './report.ts';

const before = process.cwd();
const log = vi.spyOn(console, 'log');
beforeEach(() => {
  process.chdir(mkdtempSync(join(tmpdir(), 'ui-checks-pages-')));
  log.mockReset();
  vi.stubEnv('GITHUB_ACTIONS', 'true');
});
afterEach(() => {
  process.chdir(before);
  vi.unstubAllEnvs();
});

const page = (report: PageReport, title: string, problems?: string[]) => {
  const [screen, view] = title.split(': ');
  const annotations = [note(CHECKED, { screen, view })];
  if (problems) annotations.push(note(PROBLEMS, problems));
  report.onTestEnd(
    { title } as TestCase,
    {
      status: problems?.length === 0 ? 'passed' : 'failed',
      annotations,
      error: { message: 'Error: Test timeout of 60000ms exceeded.' },
    } as TestResult,
  );
};
const written = () => readFileSync('.visual/report/page-check.md', 'utf8');
const annotations = () =>
  log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith('::'));

it('lists each cause once, the one on the most pages first', () => {
  const report = new PageReport();
  page(report, 'home/default: phone ar-XB', [
    'small target: 30x30 <button.retry> "[Retry]", needs 44x44',
  ]);
  page(report, 'home/default: phone ja', [
    'small target: 18x18 <button.retry> "再試行", needs 24x24',
  ]);
  for (const screen of ['a', 'b', 'c', 'd', 'e', 'f'])
    page(report, `${screen}/default: phone en`, ['font never shipped: Arial <span.add> "Add"']);
  page(report, 'home/default: tablet en', ['small target: 20x20 <a.next> "Next", needs 44x44']);
  page(report, 'help/default: phone en');
  page(report, 'help/default: tablet en', []);
  report.onEnd();

  expect(written()).toBe(`# Page check

Checks: 11, failed: 10

- \`font never shipped: Arial <span.add> "Add"\`, 6 pages
  - a/default: phone en
  - b/default: phone en
  - c/default: phone en
  - d/default: phone en
  - e/default: phone en
  - and 1 more
- \`small target: 30x30 <button.retry> "[Retry]", needs 44x44\`, 1 page
  - home/default: phone ar-XB, phone ja
- \`small target: 20x20 <a.next> "Next", needs 44x44\`, 1 page
  - home/default: tablet en
- \`Test timeout of 60000ms exceeded.\`, 1 page
  - help/default: phone en
`);
  expect(annotations()).toHaveLength(4);
  expect(annotations()[0]).toBe(
    '::error title=font never shipped%3A Arial <span.add> "Add"::6 pages: a/default, b/default, c/default, d/default, e/default, and 1 more',
  );
});

it('lists large and small text of one element as one cause', () => {
  const report = new PageReport();
  page(report, 'home/default: phone en', ['contrast 2.10 at .title, needs 4.5']);
  page(report, 'home/default: tablet en', ['contrast 2.30 at .title, needs 3']);
  report.onEnd();

  expect(written()).toContain(`- \`contrast 2.10 at .title, needs 4.5\`, 1 page
  - home/default: phone en, tablet en
`);
});

it('says so when nothing is wrong, and keeps that when a later run cannot start', () => {
  const report = new PageReport();
  page(report, 'home/default: phone en', []);
  report.onEnd();
  const good = '# Page check\n\nChecks: 1, failed: 0\n';
  expect(written()).toBe(good);

  const stopped = new PageReport();
  stopped.onError({ message: 'Error: the server does not start' });
  stopped.onEnd();
  expect(written()).toBe(good);
});
