import path from 'node:path';

import { PSEUDO_SENTINEL, pseudoLocalize } from '@galanov-and-co/i18n/build';
import { describe, expect, it } from 'vitest';

import { readLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import { fakeClient } from '../../src/translate/client.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, lines, readJson, runCheck, runSync, translateWrite, writeJson } from '../helpers.js';
import { CELLS, KEEP } from './prompts.js';

function synced(): string {
  const root = copyFixture('web-only');
  runSync(root);
  return root;
}

describe('translate: the pseudo-locales by transform', () => {
  it('writes en-XA and ar-XB by transform, no model call for them, kind pseudo; the product then passes check', async () => {
    const root = synced();
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS });
    expect(new Set(client.requests.map((r) => r.language))).toEqual(new Set(['fr', 'ru']));
    const en = readJson<Record<string, { message: string; translate?: boolean }>>(root, 'i18n/en.json');
    for (const tag of ['en-XA', 'ar-XB'] as const) {
      const catalog = readJson<Record<string, string>>(root, `i18n/${tag}.json`);
      const entries = readLock(path.join(root, LOCK_FILE)).entries[tag] ?? {};
      for (const [key, english] of Object.entries(en)) {
        if (english.translate === false) continue;
        expect(catalog[key]).toBe(pseudoLocalize(english.message, tag, { keep: KEEP }));
        expect(catalog[key]?.startsWith(PSEUDO_SENTINEL)).toBe(true);
        expect(entries[key]?.kind).toBe('pseudo');
      }
    }
    runSync(root);
    expect(lines(runCheck(root))).toEqual([]);
  });

  it('rewrites only the pseudo values whose English changed', async () => {
    const root = synced();
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    const before = readJson<Record<string, string>>(root, 'i18n/en-XA.json');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
    const after = readJson<Record<string, string>>(root, 'i18n/en-XA.json');
    expect(Object.keys(after).filter((key) => after[key] !== before[key])).toEqual(['home.title']);
  });

  it('counts as written only a pseudo value that differs: a key whose context alone changed is transformed to the text the catalog held, unchanged', async () => {
    const root = synced();
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['en-XA'] });
    const en = readJson<Record<string, { message: string; context: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    (en['home.greeting'] as { context: string }).context = 'Greeting under the heading.';
    writeJson(root, 'i18n/en.json', en);
    const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['en-XA'] });
    expect(result.languages['en-XA']).toMatchObject({ translated: 1, unchanged: ['home.greeting'] });
  });

  it('the sentinel in a real language\'s value fails check (the script validator)', async () => {
    const root = synced();
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS });
    translateWrite(root, 'fr', 'home.greeting', `${PSEUDO_SENTINEL}Bonjour, {name} !`);
    expect(lines(runCheck(root)).filter((l) => l.includes('sentinel'))).toEqual([
      'i18n/fr.json home.greeting: invalid: has the pseudo-locale sentinel (U+2063 U+2063), which only en-XA and ar-XB text carries. | correct it, marking it "manual": true, or run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.',
    ]);
  });
});
