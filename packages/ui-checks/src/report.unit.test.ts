import type { TestCase, TestResult } from '@playwright/test/reporter';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';

import ComparisonReport, { COMPARED, RESULT } from './report.ts';

/** Starts a report in an empty folder. `compared` adds an undeclared change, `printed` gives what the report prints. */
function start() {
  const before = process.cwd();
  process.chdir(mkdtempSync(join(tmpdir(), 'ui-checks-report-')));
  onTestFinished(() => process.chdir(before));
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  onTestFinished(() => log.mockRestore());

  const report = new ComparisonReport();
  const compared = (title: string, places: string[], pixels: number) => {
    const [screen, view] = title.split(': ');
    report.onTestEnd(
      { title } as TestCase,
      {
        annotations: [
          { type: COMPARED, description: JSON.stringify({ screen, view }) },
          { type: RESULT, description: JSON.stringify({ kind: 'undeclared', pixels, places }) },
        ],
        attachments: places.map((key) => ({
          name: key,
          contentType: 'image/png',
          body: Buffer.from(key),
        })),
      } as unknown as TestResult,
    );
  };
  return { report, compared, printed: () => log.mock.calls.map(([line]) => String(line)) };
}

it('shows every place once, and skips only a place it already showed', () => {
  const { report, compared } = start();
  compared('home/default: phone en', ['button', 'footer'], 900);
  compared('home/default: phone en-XA', ['button'], 800);
  compared('home/default: desktop en-XA', ['footer'], 700);
  compared('terms/default: phone en', ['footer'], 100);
  compared('help/default: phone en', ['title', 'footer'], 50);
  report.onEnd();

  const folder = '.visual/report';
  expect(readFileSync(join(folder, 'summary.md'), 'utf8')).toContain(
    `- home/default, up to 900 pixels
  - phone en: home-default-phone-en.png, home-default-phone-en-2.png
  - only changes already listed: phone en-XA, desktop en-XA
- help/default, up to 50 pixels
  - phone en: help-default-phone-en.png
- only changes already listed: terms/default
`,
  );
  expect(readdirSync(folder)).toHaveLength(4);
  expect(readFileSync(join(folder, 'home-default-phone-en-2.png'), 'utf8')).toBe('footer');
});

it('names the changed screens on the page of a GitHub run, and where to declare them', () => {
  vi.stubEnv('GITHUB_ACTIONS', 'true');
  onTestFinished(() => void vi.unstubAllEnvs());
  const { report, compared, printed } = start();
  compared('home/default: phone en', ['a'], 10);
  compared('home/default: desktop en', ['b'], 900);
  for (const screen of ['terms', 'help', 'account', 'sign-in', 'imprint'])
    compared(`${screen}/default: phone en`, [screen], 50);
  report.onEnd();

  expect(printed().filter((line) => line.startsWith('::'))).toEqual([
    '::error title=Visual changes::Changed, not declared: 7, in home/default, terms/default, help/default, account/default, sign-in/default, and 1 more. Declare what you meant to change in visual/changes/',
  ]);
});
