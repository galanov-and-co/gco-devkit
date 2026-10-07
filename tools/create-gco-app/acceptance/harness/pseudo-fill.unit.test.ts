/**
 * The pseudo-filled fixture against a real scaffold (`createProject`, no install): what `pseudoFill` does on a tree
 * that is full already, on one emptied of its translations, and what it refuses; and which languages
 * `unfilledLanguages` reads.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { check, readLock, readProduct } from '@galanov-and-co/i18n-cli';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createProject } from '../../src/create.js';
import type { CommandOutcome } from '../../src/scaffold/apply-issue-schema.js';
import { emptyTranslations, pseudoFill, unfilledLanguages } from './pseudo-fill.js';

const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
const scratch = path.join(tmpdir(), `cga-pseudo-fill-${randomUUID()}`);
const root = path.join(scratch, 'app');
/** A product with no component: its shipped set is the spec's, and `sync` resolves no component set for it. */
const bare = path.join(scratch, 'bare');

async function scaffold(targetDir: string, components: Record<string, string[]>): Promise<void> {
  await createProject({
    projectName: 'pseudo-fill',
    org: 'test-org',
    domain: 'pseudo-fill.dev',
    targetDir,
    components,
    databases: {},
    i18n: { defaultLocale: 'en', maxTier: 0 },
    install: false,
    git: false,
    seedWiki: false,
    runIssueSchemaCommand: (): Promise<CommandOutcome> => Promise.resolve({ exitCode: 0, output: '' }),
  });
}

beforeAll(async () => {
  delete process.env['GCO_WIKI_PATH'];
  await mkdir(scratch, { recursive: true });
  await scaffold(root, { worker: ['api'] });
  await scaffold(bare, {});
}, 240_000);

afterAll(async () => {
  if (SAVED_GCO_WIKI_PATH !== undefined) process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
  await rm(scratch, { recursive: true, force: true });
});

const catalog = async (tag: string, project = root): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(path.join(project, 'i18n', `${tag}.json`), 'utf-8')) as Record<string, unknown>;

/** Runs `body` with `project`'s `tag` catalog replaced by `edit`'s result, then puts the catalog back. */
async function withCatalog(
  project: string,
  tag: string,
  edit: (messages: Record<string, unknown>) => Record<string, unknown>,
  body: () => Promise<void>,
): Promise<void> {
  const file = path.join(project, 'i18n', `${tag}.json`);
  const text = await readFile(file, 'utf-8');
  await writeFile(file, `${JSON.stringify(edit(JSON.parse(text) as Record<string, unknown>), null, 2)}\n`, 'utf-8');
  try {
    await body();
  } finally {
    await writeFile(file, text, 'utf-8');
  }
}

describe('pseudoFill on a scaffold', () => {
  it('writes nothing on a fresh scaffold, which ships its languages translated', async () => {
    expect(await unfilledLanguages(root)).toEqual([]);
    expect(await pseudoFill(root, scratch)).toEqual({ calls: 0, written: 0 });
    expect(check(readProduct(root))).toEqual([]);
  }, 120_000);

  it('fills a tree emptied of its translations, and check passes it again', async () => {
    const emptied = await emptyTranslations(root);
    expect(emptied).toContain('fr');
    expect(emptied).not.toContain('en');
    expect(emptied).not.toContain('en-XA');
    const keys = Object.keys(await catalog('en')).length;
    expect(await unfilledLanguages(root)).toEqual(emptied.map((tag) => `${tag}: 0 of ${keys} keys`));
    const lock = readLock(path.join(root, 'i18n', 'translate.lock'));
    expect(Object.keys(lock.entries).sort()).toEqual(['ar-XB', 'en-XA']);
    expect(lock.languages).toEqual({});
    const refused = check(readProduct(root));
    expect(emptied.filter((tag) => !refused.some((problem) => problem.file === `i18n/${tag}.json`))).toEqual([]);

    const fill = await pseudoFill(root, scratch);
    expect(fill.calls).toBeGreaterThan(0);
    expect(fill.written).toBeGreaterThanOrEqual(emptied.length);
    expect(await unfilledLanguages(root)).toEqual([]);
    expect(check(readProduct(root))).toEqual([]);
  }, 300_000);

  it('names a shipped language that lacks one key', async () => {
    const keys = Object.keys(await catalog('en')).length;
    await withCatalog(
      root,
      'fr',
      (messages) => Object.fromEntries(Object.entries(messages).slice(1)),
      async () => expect(await unfilledLanguages(root)).toEqual([`fr: ${keys - 1} of ${keys} keys`]),
    );
    expect(await unfilledLanguages(root)).toEqual([]);
  });

  it('names a shipped language whose key holds no text', async () => {
    const keys = Object.keys(await catalog('en')).length;
    const blank = (messages: Record<string, unknown>): Record<string, unknown> => {
      const [first, ...rest] = Object.entries(messages);
      return Object.fromEntries([[first![0], ''], ...rest]);
    };
    await withCatalog(root, 'fr', blank, async () =>
      expect(await unfilledLanguages(root)).toEqual([`fr: ${keys - 1} of ${keys} keys`]),
    );
  });

  it('names an emptied pseudo-locale, which a product ships in no production set', async () => {
    const keys = Object.keys(await catalog('en')).length;
    await withCatalog(
      root,
      'en-XA',
      () => ({}),
      async () => expect(await unfilledLanguages(root)).toEqual([`en-XA: 0 of ${keys} keys`]),
    );
  });

  it('throws where the run leaves a shipped language without text for a key', async () => {
    // A value a person owns: `translate` never writes over it, so the run cannot repair this one.
    const own = (messages: Record<string, unknown>): Record<string, unknown> => ({
      ...messages,
      'app.home.title': { message: '', manual: true },
    });
    const keys = Object.keys(await catalog('en')).length;
    const lockFile = path.join(root, 'i18n', 'translate.lock');
    const lock = await readFile(lockFile, 'utf-8');
    await withCatalog(root, 'fr', own, async () => {
      await expect(pseudoFill(root, scratch)).rejects.toThrow(
        `left 1 shipped language(s) short of a key: fr: ${keys - 1} of ${keys} keys`,
      );
    });
    await writeFile(lockFile, lock, 'utf-8');
    expect(check(readProduct(root))).toEqual([]);
  }, 120_000);

  it('reads the spec’s languages where the product has no component', async () => {
    const keys = Object.keys(await catalog('en', bare)).length;
    expect(await unfilledLanguages(bare)).toEqual([]);
    await withCatalog(
      bare,
      'fr',
      () => ({}),
      async () => expect(await unfilledLanguages(bare)).toEqual([`fr: 0 of ${keys} keys`]),
    );
    const text = await readFile(path.join(bare, 'i18n', 'fr.json'), 'utf-8');
    const lockText = await readFile(path.join(bare, 'i18n', 'translate.lock'), 'utf-8');
    const emptied = await emptyTranslations(bare);
    expect(emptied).toContain('fr');
    expect(emptied).not.toContain('en-XA');
    expect(await unfilledLanguages(bare)).toEqual(emptied.map((tag) => `${tag}: 0 of ${keys} keys`));
    expect(text).not.toBe('{}\n');
    expect(lockText).not.toBe(await readFile(path.join(bare, 'i18n', 'translate.lock'), 'utf-8'));
    // Every language the spec ships was emptied, not some of them: nothing but the pseudo-locales is left in the
    // lock, and `check` refuses each emptied catalog.
    const lock = readLock(path.join(bare, 'i18n', 'translate.lock'));
    expect(Object.keys(lock.entries).sort()).toEqual(['ar-XB', 'en-XA']);
    expect(lock.languages).toEqual({});
    const refused = check(readProduct(bare));
    expect(emptied.filter((tag) => !refused.some((problem) => problem.file === `i18n/${tag}.json`))).toEqual([]);
  });
});
