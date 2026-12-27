/**
 * The `seo` rule's meta-description checks: the placeholder is reported where a product keeps it (as the message of a
 * key in the English source catalog at the product root, and in a website's own sources), and a written description
 * still flagged `"translate": false` is reported, since it would reach every language in English: a warning, and an
 * error before a production deploy.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readManifest } from '../src/manifest.js';
import { seoRule } from '../src/rules/seo.js';

const roots: string[] = [];
beforeEach(() => {
  vi.stubEnv('GCO_DOCTOR_PRODUCTION', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const TOKEN = '__PLACEHOLDER_SITE_DESCRIPTION__';

interface Component { name: string; type: string; path: string }

/** A product with `components`, whose `i18n/en.json` is `catalog` (a string is written as it stands; `null` writes no `i18n/`). */
function productWith(components: Component[], catalog: Record<string, unknown> | string | null): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-doctor-seo-'));
  roots.push(root);
  const spec = { name: 'demo', org: 'galanov-and-co', domain: 'demo.dev', i18n: { defaultLocale: 'en', maxTier: 1 }, components };
  fs.writeFileSync(path.join(root, '.gco.spec.json'), JSON.stringify(spec));
  for (const component of components) fs.mkdirSync(path.join(root, component.path, 'src'), { recursive: true });
  if (catalog === null) return root;
  fs.mkdirSync(path.join(root, 'i18n'));
  fs.writeFileSync(path.join(root, 'i18n/en.json'), typeof catalog === 'string' ? catalog : `${JSON.stringify(catalog, null, 2)}\n`);
  return root;
}

/** A product with one component of `type`, whose `i18n/en.json` describes the home page as `description`, copied or translated. */
function product(type: string, description: string, copied = true): string {
  const entry = copied ? { message: description, translate: false } : { message: description };
  return productWith([{ name: 'main', type, path: 'app/main' }], { 'web.home.tagline': { message: 'Ready.' }, 'seo.home.description': entry });
}

const WEBSITE: Component[] = [{ name: 'main', type: 'website', path: 'app/main' }];

const COPIED = 'Meta description is copied into every language instead of translated';
const run = async (root: string) => seoRule.run(root, await readManifest(root));

const descriptions = async (root: string) =>
  (await seoRule.run(root, await readManifest(root))).filter((result) => result.message === 'Meta description is placeholder');

describe('seo rule: placeholder meta description', () => {
  it('reports the placeholder in the English source catalog, by file and line', async () => {
    const found = await descriptions(product('website', TOKEN));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ resource: 'project', file: 'i18n/en.json', line: 6 });
    expect(found[0]?.action).toContain(TOKEN);
  });

  it('tells the developer to remove "translate": false in the edit that replaces the placeholder', async () => {
    const found = await descriptions(product('website', TOKEN));
    expect(found[0]?.action).toBe(`Replace ${TOKEN} with your site description and remove "translate": false from that key, then run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>`);
  });

  it.each([undefined, 'true'])('reports nothing once the description is translated, with GCO_DOCTOR_PRODUCTION=%s', async (production) => {
    vi.stubEnv('GCO_DOCTOR_PRODUCTION', production);
    expect(await run(product('website', 'Recipes for a small kitchen.', false))).toEqual([]);
  });

  it('warns about a written description that still carries "translate": false, and says what it will stop', async () => {
    const found = await run(product('website', 'Recipes for a small kitchen.'));
    expect(found).toEqual([
      {
        resource: 'project',
        file: 'i18n/en.json',
        line: 7,
        severity: 'warn',
        message: `${COPIED}: this will stop the production deploy`,
        action: 'Remove "translate": false from seo.home.description in i18n/en.json, then run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>',
      },
    ]);
  });

  it('reports the same description as an error before a production deploy', async () => {
    vi.stubEnv('GCO_DOCTOR_PRODUCTION', 'true');
    const found = await run(product('website', 'Recipes for a small kitchen.'));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'error', message: COPIED, line: 7 });
  });

  it('does not report the flag while the message is the placeholder: that is the scaffolded state', async () => {
    expect((await run(product('website', TOKEN))).map((result) => result.message)).toEqual(['Meta description is placeholder']);
  });

  it('reports the placeholder only as the message of a key, never a line that merely holds it', async () => {
    const catalog = {
      'seo.home.description': { message: 'Recipes for a small kitchen.', context: `Was ${TOKEN} when the product was scaffolded.` },
      'web.home.note': { message: `The token ${TOKEN} appears in prose here.` },
    };
    expect(await run(productWith([{ name: 'main', type: 'website', path: 'app/main' }], catalog))).toEqual([]);
  });

  it('reports nothing, and does not throw, with no i18n directory', async () => {
    expect(await run(productWith([{ name: 'main', type: 'website', path: 'app/main' }], null))).toEqual([]);
  });

  it('reports nothing, and does not throw, on an en.json that is not JSON', async () => {
    const broken = `{\n  "seo.home.description": { "message": "${TOKEN}", \n`;
    expect(await run(productWith([{ name: 'main', type: 'website', path: 'app/main' }], broken))).toEqual([]);
  });

  it('finds the line of a key written with a space before its colon', async () => {
    const catalog = `{\n  "web.home.tagline" : { "message": "Ready." },\n  "seo.home.description" : {\n    "message" : "${TOKEN}",\n    "translate": false\n  }\n}\n`;
    const found = await run(productWith([{ name: 'main', type: 'website', path: 'app/main' }], catalog));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'i18n/en.json', line: 4 });
  });

  it('finds the line of a key written on the line of the opening brace', async () => {
    const catalog = `{ "seo.home.description": {\n    "translate": false,\n    "message": "${TOKEN}"\n  }\n}\n`;
    const found = await run(productWith(WEBSITE, catalog));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'i18n/en.json', line: 3 });
  });

  it('reports the last entry of a duplicated key, the one JSON keeps', async () => {
    const catalog = `{\n  "seo.home.description": { "message": "Recipes for a small kitchen." },\n  "seo.home.description": {\n    "message": "${TOKEN}"\n  }\n}\n`;
    const found = await run(productWith(WEBSITE, catalog));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'i18n/en.json', line: 4 });
  });

  it('does not take the text of the key, written as a string value, for the key itself', async () => {
    const catalog = `{\n  "seo.home.description": {\n    "message": "${TOKEN}"\n  },\n  "web.home.note": {\n    "context": "seo.home.description",\n    "message": "Ready."\n  }\n}\n`;
    const found = await run(productWith(WEBSITE, catalog));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'i18n/en.json', line: 3 });
  });

  it('falls back to line 1 for a key the file spells with an escape', async () => {
    const catalog = `{\n  "seo.home.descriptio\\u006e": {\n    "message": "${TOKEN}"\n  }\n}\n`;
    const found = await run(productWith(WEBSITE, catalog));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'i18n/en.json', line: 1 });
  });

  it('does not take a context that reads "message" for the message field', async () => {
    const catalog = `{\n  "seo.home.description": {\n    "context": "message",\n    "message": "${TOKEN}"\n  }\n}\n`;
    const found = await run(productWith(WEBSITE, catalog));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'i18n/en.json', line: 4, message: 'Meta description is placeholder' });
  });

  it('does not take a context that reads "translate" for the translate flag', async () => {
    const catalog = `{\n  "seo.home.description": {\n    "message": "Recipes for a small kitchen.",\n    "context": "translate",\n    "translate": false\n  }\n}\n`;
    const found = await run(productWith(WEBSITE, catalog));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'i18n/en.json', line: 5 });
    expect(found[0]?.message).toContain('copied into every language');
  });

  it('falls back to the line of the key for a field the file spells with an escape', async () => {
    const catalog = `{\n  "seo.home.description": {\n    "mess\\u0061ge": "${TOKEN}"\n  }\n}\n`;
    const found = await run(productWith(WEBSITE, catalog));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'i18n/en.json', line: 2 });
  });

  it('reports the placeholder written with a space around it, as the placeholder', async () => {
    for (const copied of [true, false]) {
      const found = await run(product('website', ` ${TOKEN} `, copied));
      expect(found.map((result) => result.message), `translate: false ${copied ? 'present' : 'absent'}`).toEqual(['Meta description is placeholder']);
    }
  });

  it('leaves alone another key that is written and deliberately not translated', async () => {
    const catalog = {
      'seo.home.description': { message: 'Recipes for a small kitchen.' },
      'web.brand.name': { message: 'Small Kitchen', translate: false },
    };
    expect(await run(productWith(WEBSITE, catalog))).toEqual([]);
  });

  it('skips an entry that is null, and still reports the placeholder beside it', async () => {
    const catalog = { 'web.home.note': null, 'seo.home.description': { message: TOKEN, translate: false } };
    const found = await run(productWith(WEBSITE, catalog));
    expect(found.map((result) => result.message)).toEqual(['Meta description is placeholder']);
  });

  it('reports nothing on an en.json whose root is an array', async () => {
    expect(await run(productWith(WEBSITE, `[\n  { "message": "${TOKEN}" }\n]\n`))).toEqual([]);
  });

  it('reports the catalog once for a product with two websites', async () => {
    const components = [
      { name: 'main', type: 'website', path: 'app/main' },
      { name: 'docs', type: 'website', path: 'app/docs' },
    ];
    const found = await run(productWith(components, { 'seo.home.description': { message: TOKEN, translate: false } }));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ resource: 'project', file: 'i18n/en.json', line: 3 });
  });

  it('does not ask a product with no website for a meta description', async () => {
    expect(await descriptions(product('mobile', TOKEN))).toEqual([]);
  });

  it('still reports the placeholder in a website source file', async () => {
    const root = product('website', 'Recipes for a small kitchen.', false);
    fs.writeFileSync(path.join(root, 'app/main/src/Layout.astro'), `---\nconst description = '${TOKEN}';\n---\n`);
    const found = await descriptions(root);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ resource: 'app/main', file: 'src/Layout.astro', line: 2 });
  });
});
