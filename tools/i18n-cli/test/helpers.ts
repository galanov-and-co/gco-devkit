import { LANGUAGES } from '@galanov-and-co/i18n/registry';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll } from 'vitest';

import { check } from '../src/check/index.js';
import { readLock, writeLock } from '../src/lock/format.js';
import { recordCatalog, valueHash } from '../src/lock/hash.js';
import { preflight } from '../src/preflight/index.js';
import type { Command } from '../src/preflight/index.js';
import { DATA_PACKAGES } from '../src/preflight/versions.js';
import type { Problem } from '../src/problem.js';
import { LOCK_FILE, readProduct } from '../src/product.js';
import { sync } from '../src/sync/index.js';
import type { SyncResult } from '../src/sync/index.js';
import { fill } from './fill.js';
import type { FillOptions } from './fill.js';

export const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'products');
export const FIXTURE_NAMES = readdirSync(FIXTURES).sort();

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// From git 2.54 a commit, merge or fetch starts a detached `git maintenance run --auto` whose geometric repack writes
// packs and a multi-pack-index into `.git/objects` after the command has returned, so `afterEach` deleting a fixture
// races it and fails with ENOTEMPTY. Git that inherits this process's environment, the tests' and the product's, reads
// the config file GIT_CONFIG_GLOBAL names, and that file turns it off, so no git process outlives the test.
let gitConfigDir = '';
let savedGitConfig: string | undefined;
beforeAll(() => {
  gitConfigDir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-gitconfig-'));
  writeFileSync(path.join(gitConfigDir, 'gitconfig'), '[maintenance]\n\tauto = false\n');
  savedGitConfig = process.env['GIT_CONFIG_GLOBAL'];
  process.env['GIT_CONFIG_GLOBAL'] = path.join(gitConfigDir, 'gitconfig');
});
afterAll(() => {
  if (savedGitConfig === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
  else process.env['GIT_CONFIG_GLOBAL'] = savedGitConfig;
  rmSync(gitConfigDir, { recursive: true, force: true });
});

/** Every `gitignore` under `dir`, as the scaffolder renames a template's to `.gitignore`. */
function renameGitignores(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name === 'gitignore') {
      renameSync(path.join(entry.parentPath, entry.name), path.join(entry.parentPath, '.gitignore'));
    }
  }
}

/** Records `pkg` at `version` as installed in `dir` of `root`: the package.json the Versions row reads. */
export function install(root: string, dir: string, pkg: string, version: string): void {
  mkdirSync(path.join(root, dir, 'node_modules', pkg), { recursive: true });
  writeFileSync(path.join(root, dir, 'node_modules', pkg, 'package.json'), JSON.stringify({ name: pkg, version }));
}

/**
 * A scratch copy of a fixture product, removed after the test. It has the FormatJS packages a web page or a Worker
 * gets data for installed at its root, at the release sync writes with, unless `formatJs` is false.
 */
export function copyFixture(name: string, options: { formatJs?: boolean } = {}): string {
  const root = mkdtempSync(path.join(tmpdir(), `gco-i18n-${name}-`));
  roots.push(root);
  cpSync(path.join(FIXTURES, name), root, { recursive: true });
  renameGitignores(root);
  if (options.formatJs !== false) for (const { pkg, version } of DATA_PACKAGES) install(root, '.', pkg, version);
  return root;
}

/** Every language of tiers 1 to `maxTier` but `keep`. */
export const omitAllBut = (maxTier: number, ...keep: string[]): string[] =>
  LANGUAGES.filter((l) => l.tier > 0 && l.tier <= maxTier && !keep.includes(l.code)).map((l) => l.code);

/** Appends `tags` to the `omit` of `root`'s spec. */
export function omitFrom(root: string, tags: readonly string[]): void {
  const spec = readJson<{ i18n: { omit?: string[] } }>(root, '.gco.spec.json');
  writeJson(root, '.gco.spec.json', { ...spec, i18n: { ...spec.i18n, omit: [...(spec.i18n.omit ?? []), ...tags] } });
}

/**
 * The line sync prints for a component that resolves no FormatJS install of its own. A fixture's installs are
 * package.json files alone, so each component that gets FormatJS data takes the tool's.
 */
export const FROM_TOOL = (one: string): string => `i18n sync: ${one} resolves no FormatJS install of its own; the data came from gco-i18n's.\n`;

export function runSync(root: string): SyncResult {
  const product = readProduct(root);
  const { problems, ready } = preflight(product, 'sync');
  if (ready === undefined) throw new Error(`sync refused: ${JSON.stringify(problems, null, 2)}`);
  return sync(product, ready);
}

export const runPreflight = (root: string, command: Command = 'check'): readonly Problem[] =>
  preflight(readProduct(root), command).problems;

export const runCheck = (root: string): Problem[] => check(readProduct(root));

/** A fixture synced, filled as translate would fill it, and synced again: `check` passes on it. */
export function translatedFixture(name: string, options?: FillOptions, omit: readonly string[] = []): string {
  const root = copyFixture(name);
  if (omit.length > 0) omitFrom(root, omit);
  runSync(root);
  fill(root, options);
  runSync(root);
  return root;
}

export const read = (root: string, file: string): string => readFileSync(path.join(root, file), 'utf8');
export const write = (root: string, file: string, content: string): void => writeFileSync(path.join(root, file), content);
export const readJson = <T = Record<string, unknown>>(root: string, file: string): T => JSON.parse(read(root, file)) as T;
export const writeJson = (root: string, file: string, value: unknown): void =>
  write(root, file, `${JSON.stringify(value, null, 2)}\n`);

/** How a refusal a merge may have caused ends, and how a file holding conflict markers is fixed. */
export const SEE_RECOVERY = 'If this follows a merge, see the merge recovery below.';
export const TAKE_ONE_SIDE = 'take one side of the merge: see the merge recovery below.';
export const RESOLVE_ENGLISH = "resolve the conflict in i18n/en.json by hand, keeping both sides' keys, then see the merge recovery below.";

/**
 * The merge recovery entry as `lines` prints it, with every path `root`'s lock records (`paths` when the lock cannot
 * be read), staging the `unmerged` ones first. Spelled out here, not imported, so a change to the printed text fails a
 * test.
 */
export function recoveryLine(root: string, paths?: readonly string[], unmerged: readonly string[] = []): string {
  const recorded = paths ?? Object.keys(readLock(path.join(root, LOCK_FILE)).files);
  const stage = unmerged.length === 0 ? '' : `git add -- ${unmerged.join(' ')} && `;
  return (
    `${LOCK_FILE}: merge recovery, for each refusal above that follows a merge: take every file the lock records from one side, ` +
    `keeping the merged i18n/en.json. | run ${stage}git restore --source=<side> --staged --worktree -- ${[LOCK_FILE, ...[...recorded].sort()].join(' ')}, ` +
    'then gco-i18n sync and gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>, where <side> is HEAD^1 for yours or HEAD^2 for theirs once the merge is committed, HEAD or MERGE_HEAD before.'
  );
}

/** The refusal of a hand-edited sync output. */
export const syncEditAdvice = (file: string): string =>
  `restore it (git checkout -- ${file}), make the change in .gco.spec.json, then run sync. ${SEE_RECOVERY}`;

/** A compact view of problems for assertions: `file [key] problem | fix`. */
export const lines = (problems: readonly Problem[]): string[] =>
  problems.map((p) => `${p.file}${p.key === undefined ? '' : ` ${p.key}`}: ${p.problem} | ${p.fix}`);

/**
 * Writes one value as translate would: the catalog, the lock entry (reviewed unless `review` is false) and the
 * catalog's hash. A value written this way is a bad translation, not a hand edit.
 */
export function translateWrite(root: string, tag: string, key: string, message: string | undefined, review = true): void {
  const file = `i18n/${tag}.json`;
  const catalog = readJson<Record<string, unknown>>(root, file);
  const lock = readLock(path.join(root, LOCK_FILE));
  const entries = (lock.entries[tag] ??= {});
  const previous = entries[key];
  if (message === undefined) {
    delete catalog[key];
    delete entries[key];
    writeJson(root, file, catalog);
    recordCatalog(lock, tag, catalog as Record<string, string>);
    writeLock(path.join(root, LOCK_FILE), lock);
    return;
  }
  catalog[key] = message;
  writeJson(root, file, catalog);
  const cell = { model: 'fake-1', provider: 'fake', row: 'balanced' };
  entries[key] = {
    source: previous?.source ?? 'none',
    value: valueHash(message),
    kind: 'model',
    translator: cell,
    ...(review ? { review: { ...cell, provider: 'fake-other', result: 'pass' as const } } : {}),
  };
  recordCatalog(lock, tag, catalog as Record<string, string>);
  writeLock(path.join(root, LOCK_FILE), lock);
}

/**
 * Leaves `tag` in `root` as a language translate once wrote: `from`'s catalog, entries, signals and catalog hash
 * copied under it. With a `tag` the registry has since excluded, this is a product that upgraded past the exclusion.
 */
export function leaveLanguage(root: string, from: string, tag: string): void {
  write(root, `i18n/${tag}.json`, read(root, `i18n/${from}.json`));
  const file = path.join(root, LOCK_FILE);
  const lock = readLock(file);
  lock.entries[tag] = structuredClone(lock.entries[from] ?? {});
  const record = lock.languages[from];
  if (record !== undefined) lock.languages[tag] = structuredClone(record);
  lock.files[`i18n/${tag}.json`] = lock.files[`i18n/${from}.json`]!;
  writeLock(file, lock);
}
