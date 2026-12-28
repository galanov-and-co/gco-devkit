/**
 * `add website` in a product whose catalogs lack the messages a website's files use: it adds each with the template's
 * translations and lock entries, keeps what the product holds, and names a language the template has no translation
 * for. The products are real scaffolds with those keys taken out, and the tool's own `check` judges the result.
 */
import { existsSync } from 'node:fs';
import { cp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { check, formatReport, preflight, readLock, readProduct, recordCatalog, writeLock } from '@galanov-and-co/i18n-cli';

import { addComponent } from '../add.js';
import { createProject } from '../create.js';
import type { CommandOutcome } from '../scaffold/apply-issue-schema.js';
import { TEMPLATES_DIR } from '../scaffold/templates-dir.js';
import { addWebsiteMessages, isWebsiteKey } from './website-messages.js';

type Catalog = Record<string, string | { message: string; manual?: boolean }>;

const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
const dirs: string[] = [];
const newDir = (): string => {
  const dir = path.join(tmpdir(), `cga-website-messages-${randomUUID()}`);
  dirs.push(dir);
  return dir;
};
let without: string;

const read = async (root: string, tag: string): Promise<Catalog> =>
  JSON.parse(await readFile(path.join(root, 'i18n', `${tag}.json`), 'utf8')) as Catalog;
const write = (root: string, tag: string, catalog: object): Promise<void> =>
  writeFile(path.join(root, 'i18n', `${tag}.json`), `${JSON.stringify(catalog, null, 2)}\n`);
const lockOf = (root: string) => path.join(root, 'i18n', 'translate.lock');

/** A copy of the product without a website and without a website's messages. */
async function product(): Promise<string> {
  const root = newDir();
  await cp(without, root, { recursive: true });
  return root;
}

beforeAll(async () => {
  delete process.env['GCO_WIKI_PATH'];
  without = newDir();
  await createProject({
    projectName: 'website-messages',
    org: 'test-org',
    domain: 'website-messages.dev',
    targetDir: without,
    components: { worker: ['api'] },
    databases: {},
    i18n: { defaultLocale: 'en', maxTier: 1 },
    install: false,
    git: false,
    seedWiki: false,
    runIssueSchemaCommand: (): Promise<CommandOutcome> => Promise.resolve({ exitCode: 0, output: '' }),
  });
  const lock = readLock(lockOf(without));
  for (const name of await readdir(path.join(without, 'i18n'))) {
    if (!name.endsWith('.json') || name === 'resolved-sets.json') continue;
    const tag = name.slice(0, -'.json'.length);
    const rest = Object.fromEntries(Object.entries(await read(without, tag)).filter(([key]) => !isWebsiteKey(key)));
    await write(without, tag, rest);
    if (tag === 'en') continue;
    lock.entries[tag] = Object.fromEntries(Object.entries(lock.entries[tag] ?? {}).filter(([key]) => !isWebsiteKey(key)));
    recordCatalog(lock, tag, rest);
  }
  writeLock(lockOf(without), lock);
}, 120_000);

afterAll(async () => {
  if (SAVED_GCO_WIKI_PATH !== undefined) process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('the messages a website needs', () => {
  it("are exactly the template's keys that the website's and the UI library's files, or the sync, name", async () => {
    const named = new Set<string>();
    for (const part of ['website', 'ui-library']) {
      const dir = path.join(TEMPLATES_DIR, 'components', part);
      for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !/\.(?:astro|svelte|ts|eta)$/.test(entry.name)) continue;
        if (entry.parentPath.includes('node_modules') || entry.name.includes('.test.ts')) continue;
        const text = await readFile(path.join(entry.parentPath, entry.name), 'utf8');
        for (const [, key] of text.matchAll(/['"`]([a-z]+(?:\.\w+)+)['"`]/g)) named.add(key!);
      }
    }
    // `gco-i18n sync` writes the offer's files from these; no website file names them.
    for (const key of ['web.offer.line', 'web.offer.link', 'web.offer.close']) named.add(key);
    const shipped = Object.keys(await read(path.join(TEMPLATES_DIR, 'root'), 'en'));
    expect(shipped.filter((key) => named.has(key))).toEqual(shipped.filter(isWebsiteKey));
    expect([...named].filter((key) => isWebsiteKey(key) && !key.endsWith('.ts') && !shipped.includes(key))).toEqual([]);
  });
});

describe('add website in a product without the messages', () => {
  it('adds each with its translations, says which, and leaves a product that passes check', async () => {
    const root = await product();
    const before = await readFile(path.join(root, 'i18n', 'en.json'), 'utf8');

    const { addedMessages } = await addComponent('website', 'main', { projectRoot: root, skipInstall: true });

    const template = await read(path.join(TEMPLATES_DIR, 'root'), 'en');
    expect(addedMessages).toEqual({ keys: Object.keys(template).filter(isWebsiteKey), untranslated: [] });
    expect(addedMessages!.keys).toContain('web.picker.label');
    expect(existsSync(path.join(root, 'website/main/src/i18n/picker-table.ts'))).toBe(true);
    // The product's own lines stay as they are, and the new ones follow them.
    expect((await readFile(path.join(root, 'i18n', 'en.json'), 'utf8')).startsWith(before.trimEnd().slice(0, -2))).toBe(true);
    expect((await read(root, 'de'))['web.picker.label']).toBe((await read(path.join(TEMPLATES_DIR, 'root'), 'de'))['web.picker.label']);
    for (const tag of ['en-XA', 'ar-XB']) expect(Object.keys(await read(root, tag))).toEqual(Object.keys(await read(root, 'en')));
    expect(check(readProduct(root))).toEqual([]);
  }, 120_000);

  it("leaves a catalog whose values the lock doesn't record, as `lock import` leaves the pseudo-locales, and names it", async () => {
    const root = await product();
    const lock = readLock(lockOf(root));
    delete lock.entries['en-XA'];
    delete lock.files['i18n/en-XA.json'];
    writeLock(lockOf(root), lock);
    const before = await read(root, 'en-XA');

    const { addedMessages } = await addComponent('website', 'main', { projectRoot: root, skipInstall: true });

    expect(addedMessages?.untranslated).toEqual(['en-XA']);
    expect(await read(root, 'en-XA')).toMatchObject(before);
    expect((await read(root, 'en-XA'))['web.picker.label']).toBeUndefined();
    expect((await read(root, 'ar-XB'))['web.picker.label']).toBeDefined();
    // Only that language is left to do.
    const { ready } = preflight(readProduct(root), 'check');
    expect(ready).toBeDefined();
    expect([...new Set(check(readProduct(root)).map(({ file }) => file))]).toEqual(['i18n/en-XA.json']);
  }, 120_000);

  it("keeps the product's own text and translations", async () => {
    const root = await product();
    const own = { message: 'Pick a language', context: 'The picker.' };
    await write(root, 'en', { ...(await read(root, 'en')), 'web.picker.label': own });
    await write(root, 'de', { ...(await read(root, 'de')), 'web.picker.label': { message: 'Sprache wählen', manual: true } });

    const added = addWebsiteMessages(root, { formatReport, preflight, readProduct });

    expect(added.keys).not.toContain('web.picker.label');
    expect(added.keys).toContain('web.picker.search');
    expect((await read(root, 'en'))['web.picker.label']).toEqual(own);
    expect((await read(root, 'de'))['web.picker.label']).toEqual({ message: 'Sprache wählen', manual: true });
    expect((await read(root, 'fr'))['web.picker.label']).toBeUndefined();
  });

  it('writes nothing into a product that has every message', async () => {
    const root = await product();
    const tool = { formatReport, preflight, readProduct };
    addWebsiteMessages(root, tool);
    const files = ['en.json', 'de.json', 'translate.lock'].map((name) => path.join(root, 'i18n', name));
    const before = await Promise.all(files.map((file) => readFile(file, 'utf8')));

    expect(addWebsiteMessages(root, tool)).toEqual({ keys: [], untranslated: [] });
    expect(await Promise.all(files.map((file) => readFile(file, 'utf8')))).toEqual(before);
  });

  it('names a language the template has no translation for, and leaves its catalog alone', async () => {
    const root = await product();
    const before = await read(root, 'de');
    const newer = {
      formatReport,
      readProduct,
      // A project's newer i18n-cli can know a language this template does not.
      preflight: (...args: Parameters<typeof preflight>): ReturnType<typeof preflight> => {
        const result = preflight(...args);
        return result.ready === undefined ? result : { ...result, ready: { ...result.ready, languages: ['en', 'de', 'xx'] } };
      },
    };

    expect(addWebsiteMessages(root, newer).untranslated).toEqual(['xx']);
    expect(existsSync(path.join(root, 'i18n', 'xx.json'))).toBe(false);
    expect(await read(root, 'de')).toMatchObject(before);
  });
});
