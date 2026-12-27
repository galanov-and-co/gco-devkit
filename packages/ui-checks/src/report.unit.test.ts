import type { TestCase, TestResult } from '@playwright/test/reporter';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';

import ComparisonReport, { COMPARED, RESULT } from './report.ts';

it('shows every place once, and skips only a place it already showed', () => {
  const before = process.cwd();
  process.chdir(mkdtempSync(join(tmpdir(), 'ui-checks-report-')));
  onTestFinished(() => process.chdir(before));
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  onTestFinished(() => log.mockRestore());

  const report = new ComparisonReport();
  const compared = (screen: string, places: string[], pixels: number) =>
    report.onTestEnd(
      { title: `${screen}: phone en` } as TestCase,
      {
        annotations: [
          { type: COMPARED, description: JSON.stringify({ screen, view: 'phone en' }) },
          { type: RESULT, description: JSON.stringify({ kind: 'undeclared', pixels, places }) },
        ],
        attachments: places.map((key) => ({
          name: key,
          contentType: 'image/png',
          body: Buffer.from(key),
        })),
      } as unknown as TestResult,
    );
  compared('home/default', ['button', 'footer'], 900);
  compared('terms/default', ['footer'], 100);
  compared('help/default', ['title', 'footer'], 50);
  report.onEnd();

  const folder = '.visual/report';
  expect(readFileSync(join(folder, 'summary.md'), 'utf8')).toContain(
    `- home/default, up to 900 pixels
  - phone en: home-default-phone-en.png, home-default-phone-en-2.png
- help/default, up to 50 pixels
  - phone en: help-default-phone-en.png
- only changes already listed: terms/default
`,
  );
  expect(readdirSync(folder)).toHaveLength(4);
  expect(readFileSync(join(folder, 'home-default-phone-en-2.png'), 'utf8')).toBe('footer');
});
