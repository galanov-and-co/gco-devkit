/**
 * The pseudo-filled fixture against a real scaffold (`createProject`, no install): what `pseudoFill` does on a tree
 * that is full already, on one emptied of its translations, and what it refuses.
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

beforeAll(async () => {
  delete process.env['GCO_WIKI_PATH'];
  await mkdir(scratch, { recursive: true });
  await createProject({
    projectName: 'pseudo-fill',
    org: 'test-org',
    domain: 'pseudo-fill.dev',
    targetDir: root,
    components: { worker: ['api'] },
    databases: {},
    i18n: { defaultLocale: 'en', maxTier: 0 },
    install: false,
    git: false,
    seedWiki: false,
    runIssueSchemaCommand: (): Promise<CommandOutcome> => Promise.resolve({ exitCode: 0, output: '' }),
  });
}, 120_000);

afterAll(async () => {
  if (SAVED_GCO_WIKI_PATH !== undefined) process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
  await rm(scratch, { recursive: true, force: true });
});

const catalog = async (tag: string): Promise<Record<string, unknown>> =>
  JSON.parse(await readFile(path.join(root, 'i18n', `${tag}.json`), 'utf-8')) as Record<string, unknown>;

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
    const file = path.join(root, 'i18n', 'fr.json');
    const text = await readFile(file, 'utf-8');
    const rest = Object.fromEntries(Object.entries(JSON.parse(text) as Record<string, unknown>).slice(1));
    await writeFile(file, `${JSON.stringify(rest, null, 2)}\n`, 'utf-8');
    const keys = Object.keys(await catalog('en')).length;
    expect(await unfilledLanguages(root)).toEqual([`fr: ${keys - 1} of ${keys} keys`]);
    await writeFile(file, text, 'utf-8');
  });
});
