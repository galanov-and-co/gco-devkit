/**
 * A scaffold carries the template's translated catalogs for the languages it ships, and nothing for any other.
 *
 * The root template holds a catalog and lock records for every language the registry has, and a product ships the
 * ones its spec selects (`maxTier`). `gco-i18n check` refuses a catalog no component ships, so a scaffold that kept
 * them all would fail its first `check`. The scaffolds here are real (`createProject`), and the tool's own `check`
 * judges them.
 */

import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { LANGUAGES } from '@galanov-and-co/i18n/registry';
import { check, preflight, readLock, readProduct, recordCatalog, writeLock } from '@galanov-and-co/i18n-cli';

import { addComponent } from '../add.js';
import { createProject } from '../create.js';
import type { CommandOutcome } from '../scaffold/apply-issue-schema.js';
import { dropUnshippedLanguages, syncProduct } from './product.js';

const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
const dirs: string[] = [];

beforeAll(() => {
  delete process.env['GCO_WIKI_PATH'];
});
afterAll(async () => {
  if (SAVED_GCO_WIKI_PATH !== undefined) process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

async function scaffold(maxTier: number, components: Record<string, string[]>): Promise<string> {
  const targetDir = path.join(tmpdir(), `cga-product-set-${randomUUID()}`);
  dirs.push(targetDir);
  await createProject({
    projectName: 'product-set',
    org: 'test-org',
    domain: 'product-set.dev',
    targetDir,
    components,
    databases: {},
    i18n: { defaultLocale: 'en', maxTier },
    install: false,
    git: false,
    seedWiki: false,
    runIssueSchemaCommand: (): Promise<CommandOutcome> => Promise.resolve({ exitCode: 0, output: '' }),
  });
  return targetDir;
}

/** The catalogs in `root`'s `i18n/`, as language tags. */
async function catalogs(root: string): Promise<string[]> {
  const names = await readdir(path.join(root, 'i18n'));
  return names
    .filter((name) => name.endsWith('.json') && name !== 'resolved-sets.json')
    .map((name) => name.slice(0, -'.json'.length))
    .sort();
}

/** What the tool's own `check` reports as an orphan in `root`, with the languages the product ships. */
function orphans(root: string): { orphans: string[]; shipped: Set<string> } {
  const product = readProduct(root);
  const { ready } = preflight(product, 'check');
  if (ready === undefined) throw new Error('the scaffold does not pass the preflight');
  const problems = check(product).filter((problem) => problem.problem.startsWith('orphan:'));
  return { orphans: problems.map((problem) => problem.file), shipped: new Set(ready.languages) };
}

/** The `nth` language of exactly `tier` in the registry this package resolves. */
function languageOfTier(tier: number, nth = 0): string {
  const found = LANGUAGES.filter((language) => language.tier === tier)[nth];
  if (found === undefined) throw new Error(`the registry has no tier ${tier} language number ${nth}`);
  return found.code;
}

/** Give `root` a catalog and lock records for `tag`, as `translate` would have left them: `from`'s, re-recorded. */
async function plant(root: string, tag: string, from: string): Promise<void> {
  const text = await readFile(path.join(root, 'i18n', `${from}.json`), 'utf8');
  await writeFile(path.join(root, 'i18n', `${tag}.json`), text);
  const file = path.join(root, 'i18n', 'translate.lock');
  const lock = readLock(file);
  lock.entries[tag] = { ...lock.entries[from] };
  lock.languages[tag] = { keys: 1, failing: 0 };
  recordCatalog(lock, tag, JSON.parse(text) as Parameters<typeof recordCatalog>[2]);
  writeLock(file, lock);
}

describe('createProject — the template catalogs follow the product set', () => {
  it('a default scaffold passes check: every language it ships is translated, and it holds no other', async () => {
    const root = await scaffold(1, { website: ['web'], worker: ['api'] });
    expect(check(readProduct(root))).toEqual([]);
    const { orphans: found, shipped } = orphans(root);
    expect(found).toEqual([]);
    expect((await catalogs(root)).filter((tag) => !shipped.has(tag))).toEqual([]);
    const lock = readLock(path.join(root, 'i18n', 'translate.lock'));
    expect(Object.keys(lock.entries).filter((tag) => !shipped.has(tag))).toEqual([]);
    expect(Object.keys(lock.languages).filter((tag) => !shipped.has(tag))).toEqual([]);
    const hashed = Object.keys(lock.files).filter((file) => /^i18n\/[^/]+\.json$/.test(file) && file !== 'i18n/resolved-sets.json');
    expect(hashed.filter((file) => !shipped.has(file.slice('i18n/'.length, -'.json'.length)))).toEqual([]);
    expect(lock.ledger).toEqual({});
    // A scaffold before its first install resolves no FormatJS of its own, so the website takes the tool's. The
    // worker carries no i18n by default, so the sync skips it.
    expect(syncProduct(root)).toEqual({ written: [], removed: [], dropped: [], fromTool: ['web'] });
  }, 120_000);

  it('a component added later ships no language the scaffold dropped: check stays clean', async () => {
    const root = await scaffold(1, { worker: ['api'] });
    expect(check(readProduct(root))).toEqual([]);
    await addComponent('website', 'web', { projectRoot: root, skipInstall: true });
    await addComponent('mobile', 'app', { projectRoot: root, skipInstall: true });
    expect(check(readProduct(root))).toEqual([]);
  }, 120_000);

  it('a scaffold with no component keeps the translations of its spec’s languages', async () => {
    const root = await scaffold(0, {});
    // `sync` writes an empty catalog for a shipped language that has none, so "no orphan" would hold with every
    // translation dropped: `check` is what refuses the empty catalog.
    expect(check(readProduct(root))).toEqual([]);
    const { orphans: found, shipped } = orphans(root);
    expect(found).toEqual([]);
    expect(shipped.has(languageOfTier(0))).toBe(true);
    const kept = JSON.parse(await readFile(path.join(root, 'i18n', `${languageOfTier(0)}.json`), 'utf8')) as object;
    const english = JSON.parse(await readFile(path.join(root, 'i18n', 'en.json'), 'utf8')) as object;
    expect(Object.keys(kept).sort()).toEqual(Object.keys(english).sort());
    expect((await catalogs(root)).filter((tag) => !shipped.has(tag))).toEqual([]);
  }, 120_000);
});

describe('dropUnshippedLanguages', () => {
  it('removes the catalog, entries, signals and hash of a language above the product set, a catalog the lock does not know, and nothing else', async () => {
    const root = await scaffold(0, { worker: ['api'] });
    const kept = languageOfTier(0);
    const above = languageOfTier(3);
    await plant(root, kept, 'en-XA');
    const unrecorded = languageOfTier(3, 1);
    await plant(root, above, 'en-XA');
    await writeFile(path.join(root, 'i18n', `${unrecorded}.json`), '{}\n');
    expect(orphans(root).orphans.sort()).toEqual([`i18n/${above}.json`, `i18n/${unrecorded}.json`].sort());
    const keptCatalog = await readFile(path.join(root, 'i18n', `${kept}.json`), 'utf8');
    const before = readLock(path.join(root, 'i18n', 'translate.lock'));

    expect(dropUnshippedLanguages(root)).toEqual([above, unrecorded].sort());

    expect(orphans(root).orphans).toEqual([]);
    expect(await catalogs(root)).not.toContain(above);
    expect(await catalogs(root)).not.toContain(unrecorded);
    expect(await readFile(path.join(root, 'i18n', `${kept}.json`), 'utf8')).toBe(keptCatalog);
    const after = readLock(path.join(root, 'i18n', 'translate.lock'));
    expect(after.entries[above]).toBeUndefined();
    expect(after.languages[above]).toBeUndefined();
    expect(after.files[`i18n/${above}.json`]).toBeUndefined();
    delete before.entries[above];
    delete before.languages[above];
    delete before.files[`i18n/${above}.json`];
    expect(after).toEqual(before);
  }, 120_000);

  it('writes nothing where every catalog is shipped', async () => {
    const root = await scaffold(0, { worker: ['api'] });
    const lockFile = path.join(root, 'i18n', 'translate.lock');
    const before = await readFile(lockFile, 'utf8');
    expect(dropUnshippedLanguages(root)).toEqual([]);
    expect(await readFile(lockFile, 'utf8')).toBe(before);
  }, 120_000);
});
