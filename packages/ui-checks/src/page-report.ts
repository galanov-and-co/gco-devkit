import type { Reporter, TestCase, TestError, TestResult } from '@playwright/test/reporter';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { firstLine, githubError, PAGE_REPORT, read, REPORTS, type Compared } from './report.ts';

/** On every test of the page check, and what it found. Annotations also reach the joined report of several machines. */
export const CHECKED = 'ui-checks: checked';
export const PROBLEMS = 'ui-checks: problems';

interface Cause {
  /** As the first page has it. */
  problem: string;
  /** The views by page. */
  pages: Map<string, string[]>;
}

/** Pages and views to name before "and 3 more". */
const MOST_NAMES = 5;
/** GitHub shows ten per step. One is left for the comparison. */
const MOST_ANNOTATIONS = 9;

/** Writes `.visual/report/page-check.md`: each cause once, the one on the most pages first. */
export default class PageReport implements Reporter {
  private checked = 0;
  private failed = 0;
  private causes = new Map<string, Cause>();
  private file = join(REPORTS, PAGE_REPORT);

  onTestEnd(_: TestCase, { annotations, status, error }: TestResult): void {
    const page = read<Compared>(annotations, CHECKED);
    if (!page || status === 'skipped') return;
    this.checked++;
    if (status === 'passed') return;
    this.failed++;
    // Without a list, the test itself broke off.
    const problems = read<string[]>(annotations, PROBLEMS) ?? [];
    for (const problem of problems.length ? problems : [firstLine(error?.message)])
      this.add(problem, page);
  }

  onError({ message, value }: TestError): void {
    this.add(firstLine(message ?? value));
  }

  onEnd(): void {
    // An error before the first test may be the comparison's, which must not replace what the page check found.
    if (!this.checked && (!this.causes.size || existsSync(this.file))) return;
    const causes = [...this.causes.values()].sort(
      (a, b) => b.pages.size - a.pages.size || views(b) - views(a),
    );
    mkdirSync(REPORTS, { recursive: true });
    writeFileSync(
      this.file,
      `# Page check\n\nChecks: ${this.checked}, failed: ${this.failed}\n${causes.length ? '\n' : ''}${causes.map(entry).join('')}`,
    );
    console.log(`Report: ${this.file}`);
    const shown = causes.length > MOST_ANNOTATIONS ? MOST_ANNOTATIONS - 1 : causes.length;
    for (const { problem, pages } of causes.slice(0, shown))
      githubError(
        problem,
        pages.size ? `${count(pages)}: ${shorten([...pages.keys()]).join(', ')}` : 'On no page',
      );
    if (causes.length > shown)
      githubError('More problems', `${causes.length - shown} more, in ${PAGE_REPORT}`);
  }

  private add(problem: string, page?: Compared): void {
    const key = causeOf(problem);
    const cause = this.causes.get(key) ?? { problem, pages: new Map<string, string[]>() };
    this.causes.set(key, cause);
    if (!page) return;
    const seen = cause.pages.get(page.screen) ?? [];
    if (!seen.includes(page.view)) cause.pages.set(page.screen, [...seen, page.view]);
  }
}

/** The kind of problem and its element. The measure and the quoted text differ by page and language. */
const causeOf = (problem: string) =>
  problem.replaceAll(/ "[^"]*"/g, '').replaceAll(/ \d+(\.\d{4}|px|x\d+)(?=\s|$)/g, '');

const views = ({ pages }: Cause) => [...pages.values()].flat().length;
const count = ({ size }: Cause['pages']) => `${size} page${size === 1 ? '' : 's'}`;

const shorten = (lines: string[]) =>
  lines.length > MOST_NAMES
    ? [...lines.slice(0, MOST_NAMES), `and ${lines.length - MOST_NAMES} more`]
    : lines;

function entry({ problem, pages }: Cause): string {
  const lines = [...pages].map(([page, seen]) =>
    [page, shorten(seen).join(', ')].filter(Boolean).join(': '),
  );
  return [
    `- \`${problem.replaceAll(/\s+/g, ' ').replaceAll('`', "'")}\`${pages.size ? `, ${count(pages)}` : ''}\n`,
    ...shorten(lines).map((line) => `  - ${line}\n`),
  ].join('');
}
