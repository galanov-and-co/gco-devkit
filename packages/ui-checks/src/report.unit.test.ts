import type { TestCase, TestResult } from '@playwright/test/reporter';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';

import { findChange, readChanges } from './changes.ts';
import PageReport, { CHECKED, PROBLEMS } from './page-report.ts';
import ComparisonReport, {
  COMPARED,
  MAIN_SIDE,
  note,
  ON_PAGE,
  RESULT,
  type MainSide,
  type Result,
} from './report.ts';

/** Starts a report in an empty folder. `compared` adds an undeclared change, `printed` gives what the report prints. */
function start() {
  const before = process.cwd();
  process.chdir(mkdtempSync(join(tmpdir(), 'ui-checks-report-')));
  onTestFinished(() => process.chdir(before));
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  onTestFinished(() => log.mockRestore());

  const report = new ComparisonReport();
  const ended = (title: string, order: number, result: Result) => {
    const [screen, view] = title.split(': ');
    const attach = (name: string, contentType: string, content: string) => ({
      name,
      contentType,
      body: Buffer.from(content),
    });
    const sides = result.places ? ['main', 'branch', 'red'] : ['whole'];
    const pictures = result.places ?? (result.kind === 'new' ? [title] : []);
    report.onTestEnd(
      { title } as TestCase,
      {
        annotations: [
          note(COMPARED, { screen, view, order, language: view?.split(' ')[1] }),
          note(RESULT, result),
        ],
        attachments: [
          ...pictures.map((picture) => attach(picture, 'image/png', picture)),
          ...pictures.flatMap((picture) =>
            sides.map((side) => attach(ON_PAGE, 'image/webp', `${picture} ${side}`)),
          ),
          // Playwright adds this to every test that fails.
          ...(result.kind === 'undeclared'
            ? [attach('error-context', 'text/markdown', '# Instructions')]
            : []),
        ],
      } as unknown as TestResult,
    );
  };
  const compared = (title: string, places: string[], pixels: number) =>
    ended(title, 0, { kind: 'undeclared', pixels, places });
  const mainIs = (main: MainSide) =>
    report.onTestEnd(
      { title: 'visual/changes' } as TestCase,
      { annotations: [note(MAIN_SIDE, main)] } as TestResult,
    );
  return {
    report,
    ended,
    compared,
    mainIs,
    printed: () => log.mock.calls.map(([line]) => String(line)),
  };
}

const page = () => readFileSync('.visual/ui-checks.html', 'utf8');
/** The headings of the page and its pictures, by what the pictures show. */
const outline = () =>
  [...page().matchAll(/<h[23]>(.+?)<\/h|<img alt="(.+?)"/g)].map(([, heading, alt]) =>
    heading ? `# ${heading}` : alt,
  );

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

it('gives the change file to copy on the page of a GitHub run, with every changed screen in it', () => {
  vi.stubEnv('GITHUB_ACTIONS', 'true');
  onTestFinished(() => void vi.unstubAllEnvs());
  const { report, compared, printed } = start();
  compared('home/default: phone en', ['a'], 10);
  compared('home/default: desktop en', ['b'], 900);
  // YAML needs quotes around the last one.
  const others = ['terms', 'help', 'account', 'sign-in', '@me'].map((name) => `${name}/default`);
  for (const screen of others) compared(`${screen}: phone en`, [screen], 50);
  report.onEnd();

  const errors = printed().filter((line) => line.startsWith('::'));
  expect(errors).toHaveLength(1);
  const [text, file] = errors[0]!.replaceAll('%0A', '\n').split('\n\n');
  expect(text).toBe(
    "::error title=Visual changes::Changed, not declared: 7. Declare what you meant to change in visual/changes/, in a new .yaml file whose name main doesn't have:",
  );
  expect(file).toBe(`- change:
  why:
  screens:
    - home/default
    - terms/default
    - help/default
    - account/default
    - sign-in/default
    - "@me/default"
`);

  const screens = ['home/default', ...others];
  const declare = (content: string) => {
    mkdirSync('changes', { recursive: true });
    writeFileSync('changes/new.yaml', content);
    return readChanges('.', undefined, { screens, languages: ['en'] });
  };
  expect(declare(file!).problems).toEqual([
    'new.yaml: every entry needs a list of screens, change and why',
  ]);
  const filled = declare(
    file!.replace('change:', 'change: Blue button').replace('why:', 'why: Brand'),
  );
  expect(filled.problems).toEqual([]);
  expect(screens.filter((screen) => !findChange(filled.changes, screen, 'en'))).toEqual([]);
});

it('names the languages in that file for a screen that changed only in some', () => {
  vi.stubEnv('GITHUB_ACTIONS', 'true');
  onTestFinished(() => void vi.unstubAllEnvs());
  const { report, ended, compared, printed } = start();
  compared('home/default: phone ar-XB', ['a'], 900);
  compared('home/default: desktop ar-XB', ['b'], 800);
  ended('home/default: phone en', 0, { kind: 'same' });
  compared('terms/default: phone ar-XB', ['c'], 700);
  compared('terms/default: phone en', ['d'], 600);
  compared('help/default: phone ar-XB', ['e'], 500);
  ended('help/default: phone en', 0, { kind: 'declared', pixels: 9, places: ['f'], change: 'x' });
  report.onEnd();

  const [error] = printed().filter((line) => line.startsWith('::'));
  expect(error!.replaceAll('%0A', '\n').split('\n\n')[1]).toBe(`- change:
  why:
  languages:
    - ar-XB
  screens:
    - home/default
    - help/default
- change:
  why:
  screens:
    - terms/default
`);
});

it('counts the language of a picture that could not be taken as not changed', () => {
  vi.stubEnv('GITHUB_ACTIONS', 'true');
  onTestFinished(() => void vi.unstubAllEnvs());
  const { report, compared, printed } = start();
  compared('home/default: phone ar-XB', ['a'], 900);
  report.onTestEnd(
    { title: 'home/default: phone en' } as TestCase,
    {
      annotations: [
        note(COMPARED, { screen: 'home/default', view: 'phone en', order: 1, language: 'en' }),
      ],
      attachments: [],
      error: { message: 'Error: answers 404' },
    } as unknown as TestResult,
  );
  report.onEnd();
  expect(printed().find((line) => line.startsWith('::'))).toContain('languages:%0A    - ar-XB');
});

it('says nothing about declaring when a page only failed to open', () => {
  vi.stubEnv('GITHUB_ACTIONS', 'true');
  onTestFinished(() => void vi.unstubAllEnvs());
  const { report, printed } = start();
  report.onError({ message: 'Error: the server stopped' });
  report.onEnd();
  expect(printed().filter((line) => line.startsWith('::'))).toEqual([
    '::error title=Visual changes::Not compared: 1',
  ]);
});

it('puts everything on one page: what to repair, then the biggest change, then the new screens in their own order', () => {
  const { report, ended, mainIs } = start();
  const findings = new PageReport();
  findings.onTestEnd(
    { title: 'home/default: phone en' } as TestCase,
    {
      status: 'failed',
      annotations: [
        note(CHECKED, { screen: 'home/default', view: 'phone en' }),
        note(PROBLEMS, ['small target: 9x9 <a.next>, needs 44x44']),
      ],
    } as TestResult,
  );
  findings.onEnd();
  expect(page()).toContain('The comparison with main has not run.');

  // As they finish on a busy machine.
  mainIs({ commit: '0123456789abcdef', hasChecks: true });
  ended('terms/default: desktop en', 9, { kind: 'new' });
  ended('help/default: phone en', 4, { kind: 'undeclared', pixels: 5, places: ['title'] });
  ended('terms/default: phone ar-XB', 8, { kind: 'new' });
  ended('sign-in/default: phone en', 3, { kind: 'undeclared', pixels: 900, places: ['button'] });
  ended('terms/default: phone en', 7, { kind: 'new' });
  ended('about/default: phone en', 6, { kind: 'new' });
  ended('home/default: phone en', 0, { kind: 'same' });
  report.onEnd();

  expect(outline()).toEqual([
    '# Page check: to repair (1)',
    '# Changed, not declared (2)',
    '# sign-in/default, up to 900 pixels',
    'sign-in/default, phone en: main',
    'sign-in/default, phone en: This branch',
    'sign-in/default, phone en: Changed pixels, in red',
    '# help/default, up to 5 pixels',
    'help/default, phone en: main',
    'help/default, phone en: This branch',
    'help/default, phone en: Changed pixels, in red',
    '# New: look at each (4)',
    '# about/default',
    'about/default, phone en',
    '# terms/default',
    'terms/default, phone en',
    'terms/default, phone ar-XB',
    'terms/default, desktop en',
  ]);
  expect(page()).toContain(
    'Compared 7 pictures of this branch with main (commit 0123456): 2 changed, 4 new, 1 the same.',
  );
  expect(page()).toContain('<code>small target: 9x9 &lt;a.next&gt;, needs 44x44</code>');
  expect(page()).toContain(
    `data:image/webp;base64,${Buffer.from('button branch').toString('base64')}`,
  );
  // Nothing on the page loads from anywhere else.
  expect(page().match(/(?:src|href)="(?!data:image\/|#)[^"]*"|<script|url\(/g)).toBeNull();
  // Every link leads somewhere.
  for (const [, target] of page().matchAll(/href="#([^"]+)"/g))
    expect(page()).toContain(`id="${target}"`);
});

it('says why everything is new when main has no checks yet', () => {
  const { report, ended, mainIs } = start();
  mainIs({ commit: '0123456789abcdef', hasChecks: false });
  ended('home/default: phone en', 0, { kind: 'new' });
  ended('home/default: desktop en', 1, { kind: 'new' });
  report.onEnd();
  expect(page()).toContain(
    "main (commit 0123456) doesn't have these checks yet, so there is nothing to compare with: all 2 pictures of this branch are new.",
  );
});
