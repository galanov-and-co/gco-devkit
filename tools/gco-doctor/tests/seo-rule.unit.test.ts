/**
 * The `seo` rule's meta-description check: the placeholder is reported where a product keeps it, in the English
 * source catalog at the product root, and in a frontend's own sources.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readManifest } from '../src/manifest.js';
import { seoRule } from '../src/rules/seo.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const TOKEN = '__PLACEHOLDER_SITE_DESCRIPTION__';

/** A product with one component of `type`, whose `i18n/en.json` describes the home page as `description`. */
function product(type: string, description: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-doctor-seo-'));
  roots.push(root);
  const spec = {
    name: 'demo',
    org: 'galanov-and-co',
    domain: 'demo.dev',
    i18n: { defaultLocale: 'en', maxTier: 1 },
    components: [{ name: 'main', type, path: 'app/main' }],
  };
  fs.writeFileSync(path.join(root, '.gco.spec.json'), JSON.stringify(spec));
  fs.mkdirSync(path.join(root, 'app/main/src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'i18n'));
  const catalog = { 'web.home.tagline': { message: 'Ready.' }, 'seo.home.description': { message: description, translate: false } };
  fs.writeFileSync(path.join(root, 'i18n/en.json'), `${JSON.stringify(catalog, null, 2)}\n`);
  return root;
}

const descriptions = async (root: string) =>
  (await seoRule.run(root, await readManifest(root))).filter((result) => result.message === 'Meta description is placeholder');

describe('seo rule: placeholder meta description', () => {
  it('reports the placeholder in the English source catalog, by file and line', async () => {
    const found = await descriptions(product('frontend', TOKEN));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ resource: 'project', file: 'i18n/en.json', line: 6 });
    expect(found[0]?.action).toContain(TOKEN);
  });

  it('reports nothing once the description is written', async () => {
    expect(await descriptions(product('frontend', 'Recipes for a small kitchen.'))).toEqual([]);
  });

  it('does not ask a product with no frontend for a meta description', async () => {
    expect(await descriptions(product('mobile', TOKEN))).toEqual([]);
  });

  it('still reports the placeholder in a frontend source file', async () => {
    const root = product('frontend', 'Recipes for a small kitchen.');
    fs.writeFileSync(path.join(root, 'app/main/src/Layout.astro'), `---\nconst description = '${TOKEN}';\n---\n`);
    const found = await descriptions(root);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ resource: 'app/main', file: 'src/Layout.astro', line: 2 });
  });
});
