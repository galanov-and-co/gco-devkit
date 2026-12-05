/** UNIT — `test:acceptance:affected`: its arguments, the scaffold lists it reads, the printed plan and the lane split. */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PRIVATE_LANE_FILES } from '../acceptance/harness/lanes.js';
import { acceptanceFile, CATALOG_PATH, CROSS_CUTTING_FILES, PACKAGE, SCAFFOLD_LIST_PATH, selectFiles } from '../acceptance/selection.js';
import { catalogTexts, changedPaths, describeSelection, laneFiles, parseArgs, scaffoldLists } from './acceptance-affected.js';
import { suiteFiles } from './acceptance-shards.mjs';

const suite = suiteFiles();
const scratch = mkdtempSync(path.join(tmpdir(), 'cga-acceptance-affected-unit-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('parseArgs', () => {
  it('defaults to origin/main and a run, and takes --base and --plan', () => {
    expect(parseArgs([])).toEqual({ base: 'origin/main', plan: false });
    expect(parseArgs(['--base', 'HEAD~1', '--plan'])).toEqual({ base: 'HEAD~1', plan: true });
  });

  it('refuses an unknown flag and a --base with no ref', () => {
    for (const args of [['--all'], ['--base'], ['--base', '--plan'], ['run-go-checks']]) {
      expect(parseArgs(args), args.join(' ')).toMatch(/^usage:/);
    }
  });
});

describe('describeSelection', () => {
  it('marks a built-in kind', () => {
    expect(describeSelection(selectFiles([`${PACKAGE}/src/create.test.ts`], { suite }))).toMatch(/\(built-in\): .* -> nothing\n/);
  });

  it('prints each path with its rule and what it selects, then the files', () => {
    const selection = selectFiles(
      [`${PACKAGE}/templates/components/go/Makefile.eta`, `${PACKAGE}/acceptance/inventory/scaffold-list.json`],
      { suite },
    );
    const out = describeSelection(selection);
    expect(out).toContain(`${PACKAGE}/templates/components/go/Makefile.eta\n  ${PACKAGE}/templates/components/go/: `);
    expect(out).toMatch(/acceptance\/inventory\/: .* -> nothing\n/);
    expect(out).toContain(`selected: ${String(selection.files.length)} acceptance files\n`);
    expect(out).toContain(`  ${acceptanceFile('run-go-checks')}\n`);
  });

  it('names an unmatched path and a selection of everything', () => {
    const out = describeSelection(selectFiles([`${PACKAGE}/somewhere/new.ts`], { suite }));
    expect(out).toContain('  (no rule): no rule matches: everything -> everything\n');
    expect(out).toContain('selected: every acceptance file');
  });
});

describe('laneFiles', () => {
  it('splits a selection by lane and leaves out an empty lane', () => {
    const priv = PRIVATE_LANE_FILES[0]!;
    const shared = acceptanceFile('run-go-checks');
    expect(laneFiles([shared, priv])).toEqual([
      ['shared', [shared]],
      ['private', [priv]],
    ]);
    expect(laneFiles([shared])).toEqual([['shared', [shared]]]);
    expect(laneFiles([])).toEqual([]);
  });
});

describe('the scaffold lists: the merge base against the working tree', () => {
  const ROOT_TEMPLATE = `${PACKAGE}/templates/root/osv-scanner.toml.eta`;
  const LIST = SCAFFOLD_LIST_PATH;
  const entry = (emitted: string, c: string) => `${emitted} 100644 ${c.repeat(64)}`;
  const listText = (osv: string) => `${JSON.stringify({ 'root-only': [entry('compose.yaml', 'a'), entry('osv-scanner.toml', osv)] })}\n`;

  // `maintenance.auto=false`: from git 2.54 a commit starts a detached `git maintenance run --auto` whose repack writes
  // into `.git/objects` after the commit has returned, racing the deletion of the scratch directory.
  function git(cwd: string, args: string[]): void {
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'maintenance.auto=false', ...args], {
      cwd,
      stdio: 'ignore',
    });
  }
  function write(repo: string, file: string, text: string): void {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
  }

  /** A repository whose `main` holds the list and a root template, checked out on a branch with `edits` in the tree. */
  function workingTree(edits: Record<string, string>): string {
    const repo = mkdtempSync(path.join(scratch, 'repo-'));
    git(repo, ['init', '-q', '-b', 'main']);
    write(repo, LIST, listText('a'));
    write(repo, ROOT_TEMPLATE, 'old\n');
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'base']);
    git(repo, ['checkout', '-q', '-b', 'feature']);
    for (const [file, text] of Object.entries(edits)) write(repo, file, text);
    return repo;
  }

  const plan = (repo: string) =>
    selectFiles(changedPaths(repo, 'main'), { suite, lists: () => scaffoldLists(repo, 'main') });

  it('a leaf change with its list rewritten selects the cross-cutting set and prints the emitted path as a leaf', () => {
    const selection = plan(workingTree({ [ROOT_TEMPLATE]: 'new\n', [LIST]: listText('b') }));
    expect(selection.all).toBe(false);
    expect(selection.files).toEqual(CROSS_CUTTING_FILES);
    const out = describeSelection(selection);
    expect(out).toContain(`${ROOT_TEMPLATE}\n  ${PACKAGE}/templates/root/: the root templates: by what they emit -> by the scaffold output\n`);
    expect(out).toContain('  osv-scanner.toml: root leaf file -> the cross-cutting set\n');
  });

  it('a root edit whose working-tree list was not rewritten has an empty emitted change and selects everything', () => {
    const selection = plan(workingTree({ [ROOT_TEMPLATE]: 'new\n' }));
    expect(selection).toMatchObject({ all: true, files: suite });
    expect(describeSelection(selection)).toContain('scaffold output: the emitted change is empty: everything\n');
  });
});

describe('the catalog: the merge base against the working tree', () => {
  const KEY = '@galanov-and-co/i18n-cli';
  const catalog = (version: string) => `catalog:\n  '${KEY}': ${version}\n  msw: 2.15.0\n`;
  const LINKED = [KEY];

  function git(cwd: string, args: string[]): void {
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'maintenance.auto=false', ...args], {
      cwd,
      stdio: 'ignore',
    });
  }

  /** A repository whose `main` holds the catalog, on a branch whose working tree holds `head` (`null`: deleted). */
  function workingTree(head: string | null): string {
    const repo = mkdtempSync(path.join(scratch, 'catalog-'));
    git(repo, ['init', '-q', '-b', 'main']);
    mkdirSync(path.dirname(path.join(repo, CATALOG_PATH)), { recursive: true });
    writeFileSync(path.join(repo, CATALOG_PATH), catalog('7.1.0'));
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'base']);
    git(repo, ['checkout', '-q', '-b', 'feature']);
    if (head === null) rmSync(path.join(repo, CATALOG_PATH));
    else writeFileSync(path.join(repo, CATALOG_PATH), head);
    return repo;
  }

  const plan = (repo: string) =>
    selectFiles(changedPaths(repo, 'main'), { suite, catalogs: () => catalogTexts(repo, 'main', LINKED) });

  it("a first-party pin moved in the working tree selects nothing, and the plan names the key's class", () => {
    const selection = plan(workingTree(catalog('7.1.1')));
    expect(selection).toMatchObject({ all: false, files: [] });
    const out = describeSelection(selection);
    expect(out).toContain('catalog: every changed key is a first-party package the harness links: nothing of its own\n');
    expect(out).toContain(`  ${KEY} (default): first-party linked\n`);
    expect(out).toContain('selected: 0 acceptance files\n');
  });

  it('a third-party key moved selects everything', () => {
    const selection = plan(workingTree(catalog('7.1.0').replace('msw: 2.15.0', 'msw: 3.0.6')));
    expect(selection).toMatchObject({ all: true, files: suite });
    expect(describeSelection(selection)).toContain('  msw (default): other\n');
  });

  it('a catalog deleted in the working tree selects everything', () => {
    const selection = plan(workingTree(null));
    expect(selection).toMatchObject({ all: true, files: suite });
    expect(describeSelection(selection)).toContain('catalog: the catalog is missing at head: everything\n');
  });
});
