import { execFileSync } from 'node:child_process';
import { mkdirSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEFAULT_BUDGET, GITHUB_FILE_LIMIT, budgetOf, usage } from '../src/check/budget.js';
import { check, checkGitClass } from '../src/check/index.js';
import { SPEC_FILE, readProduct } from '../src/product.js';
import { copyFixture, lines, readJson, translatedFixture, writeJson } from './helpers.js';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/** `count` one-byte files in `root/<dir>`. */
function plant(root: string, dir: string, count: number): void {
  mkdirSync(path.join(root, dir), { recursive: true });
  for (let i = 0; i < count; i += 1) writeFileSync(path.join(root, dir, `a${String(i).padStart(5, '0')}.md`), 'x');
}

function setBudget(root: string, budget: unknown): void {
  const spec = readJson<{ i18n: Record<string, unknown> }>(root, SPEC_FILE);
  spec.i18n['budget'] = budget;
  writeJson(root, SPEC_FILE, spec);
}

const budget = (root: string): string[] => lines(checkGitClass(root, 'budget'));

describe('budgetOf', () => {
  it('is the default with no budget, and the spec raises a limit with a reason', () => {
    expect(budgetOf({ i18n: { maxTier: 0 } })).toEqual({ budget: DEFAULT_BUDGET, problems: [] });
    expect(budgetOf({ i18n: { budget: { entries: 4000, reason: 'one directory per article' } } }).budget).toEqual({ ...DEFAULT_BUDGET, entries: 4000 });
  });

  it('refuses a raise without a reason, an unknown field or a value that is not a positive integer', () => {
    const problem = (raw: unknown): string | undefined => budgetOf({ i18n: { budget: raw } }).problems[0]?.problem;
    expect(problem({ files: 40000 })).toBe('raises the budget without a reason.');
    expect(problem({ files: 40000, reason: ' ' })).toBe('raises the budget without a reason.');
    expect(problem({ size: 1, reason: 'r' })).toBe('unknown field size.');
    expect(problem({ bytes: 1.5, reason: 'r' })).toBe('bytes must be a positive integer.');
    expect(problem({ files: 0, reason: 'r' })).toBe('files must be a positive integer.');
    expect(problem([])).toBe('must be an object.');
  });

  it('holds one file to 50 MiB by default, and refuses a raise of fileBytes to 100 MiB or more (PD-100)', () => {
    expect(DEFAULT_BUDGET.fileBytes).toBe(52_428_800);
    expect(GITHUB_FILE_LIMIT).toBe(104_857_600);
    const raise = (fileBytes: number) => budgetOf({ i18n: { budget: { fileBytes, reason: 'the lock until gco-devkit#669 splits it' } } });
    expect(raise(GITHUB_FILE_LIMIT - 1)).toEqual({ budget: { ...DEFAULT_BUDGET, fileBytes: GITHUB_FILE_LIMIT - 1 }, problems: [] });
    expect(raise(GITHUB_FILE_LIMIT).problems[0]?.problem).toBe(
      'fileBytes must be under 104857600: GitHub refuses a push that carries a file that large.',
    );
    expect(raise(GITHUB_FILE_LIMIT).budget).toEqual(DEFAULT_BUDGET);
  });
});

describe('check --class budget', () => {
  it('counts tracked files only, and is green on a translated product', () => {
    const root = translatedFixture('web-only');
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'base');
    plant(root, 'i18n/untracked', 3);
    const used = usage(root);
    expect(used.files).toBe(Number(git(root, 'ls-files', 'i18n').trim().split('\n').length));
    expect(used.directories.get('i18n')).toBe(used.files);
    expect(budget(root)).toEqual([]);
  });

  it('is red at 2,501 entries in one directory, and green when the spec raises entries with a reason', () => {
    const root = copyFixture('web-only');
    plant(root, 'i18n/articles', 2501);
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '-A');
    expect(budget(root)).toEqual([
      `i18n/articles: over the repository budget: 2501 entries in one directory, over 2500. | move content out of i18n/, or raise i18n.budget.entries in ${SPEC_FILE} with a reason.`,
    ]);
    setBudget(root, { entries: 3000, reason: 'articles in one directory until the content split' });
    expect(budget(root)).toEqual([]);
  });

  it('is red over the file and byte limits the spec sets', () => {
    const root = copyFixture('web-only');
    plant(root, 'i18n/a/b', 4);
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '-A');
    const { files, bytes, directories } = usage(root);
    expect(directories.get('i18n/a')).toBe(1);
    expect(directories.get('i18n/a/b')).toBe(4);
    setBudget(root, { files: files - 1, bytes: bytes - 1, reason: 'a test lowers it' });
    expect(budget(root)).toEqual([
      `i18n: over the repository budget: ${bytes} bytes tracked, over ${bytes - 1}. | move content out of i18n/, or raise i18n.budget.bytes in ${SPEC_FILE} with a reason.`,
      `i18n: over the repository budget: ${files} files tracked, over ${files - 1}. | move content out of i18n/, or raise i18n.budget.files in ${SPEC_FILE} with a reason.`,
    ]);
  });

  it('is red on one file over 50 MiB, green at 50 MiB, and green over it when the spec raises fileBytes with a reason', () => {
    const root = copyFixture('web-only');
    const lock = path.join(root, 'i18n', 'translate.lock');
    writeFileSync(lock, '');
    truncateSync(lock, DEFAULT_BUDGET.fileBytes);
    expect(budget(root)).toEqual([]);
    truncateSync(lock, DEFAULT_BUDGET.fileBytes + 1);
    expect(budget(root)).toEqual([
      `i18n/translate.lock: over the repository budget: 52428801 bytes in one file, over 52428800. | split the file, or raise i18n.budget.fileBytes in ${SPEC_FILE} with a reason (under 104857600, which GitHub refuses).`,
    ]);
    setBudget(root, { fileBytes: 62_914_560, reason: 'the lock until gco-devkit#669 splits it per language' });
    expect(budget(root)).toEqual([]);
    setBudget(root, { fileBytes: 104_857_600, reason: 'GitHub would refuse the push' });
    expect(budget(root)).toEqual([
      `${SPEC_FILE} i18n.budget: fileBytes must be under 104857600: GitHub refuses a push that carries a file that large. | correct i18n.budget in ${SPEC_FILE}: positive integers for bytes, files, entries or fileBytes (under 104857600), with a non-empty reason.`,
    ]);
  });

  it('counts every file under i18n/ outside a git checkout, and runs in a full check', () => {
    const root = copyFixture('web-only');
    plant(root, 'i18n/articles', 2501);
    expect(budget(root)).toHaveLength(1);
    expect(lines(check(readProduct(root))).filter((line) => line.includes('repository budget'))).toHaveLength(1);
  });
});
