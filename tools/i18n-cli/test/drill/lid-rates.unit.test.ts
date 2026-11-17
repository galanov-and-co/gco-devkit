/** The drill's passage-level language-ID rate (decisions.md PD-125, the S-B ruling). */
import { LANGUAGES } from '@galanov-and-co/i18n/registry';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { lidRates, literalTexts } from '../../drill/lid-rates.js';
import { acceptedLabels, labelled } from '../../src/translate/lid/index.js';
import type { LanguageId } from '../../src/translate/lid/index.js';

const on = LANGUAGES.find((l) => labelled(l.code)) as { code: string };
const off = LANGUAGES.find((l) => l.tier >= 2 && l.lid === 'off') as { code: string };
/** Labels a passage holding "WRONG" as English, any other as the language's first accepted label. */
const fake: LanguageId = {
  label: (texts, tag) => Promise.resolve(texts.map((t) => ({ label: t.includes('WRONG') ? 'eng_Latn' : acceptedLabels(tag)[0]!, p: 0.9 }))),
  close: () => Promise.resolve(undefined),
};
const sentence = (n: number, word = 'palabra'): string => Array.from({ length: 12 }, (_, i) => `${word}${n}${i}`).join(' ');

describe('the passage-level language-ID rate', () => {
  it('counts failed passages over passages, not keys', async () => {
    // Four keys in three passages: the short key b pools with c, and that passage fails.
    const values = [
      { key: 'a', text: sentence(1) },
      { key: 'b', text: 'WRONG short' },
      { key: 'c', text: sentence(2) },
      { key: 'd', text: sentence(3) },
    ];
    const [row] = await lidRates(fake, { [on.code]: values });
    expect(row?.counted).toBe(true);
    expect(row?.passages).toBe(3);
    expect(row?.failed).toBe(1);
    expect(row?.rate).toBeCloseTo(1 / 3);
    expect(row?.labels.map((l) => [l.keys, l.label])).toEqual([[['b', 'c'], 'eng_Latn']]);
    expect(row?.lower).toBeLessThan(1 / 3);
  });

  it('labels only the languages translate labels, unless all are asked for, which are marked not counted', async () => {
    expect(await lidRates(fake, { [off.code]: [{ key: 'a', text: sentence(1) }] })).toEqual([]);
    const [row] = await lidRates(fake, { [off.code]: [{ key: 'a', text: sentence(1) }] }, { all: true });
    expect([row?.counted, row?.passages, row?.failed]).toEqual([false, 1, 0]);
  });

  it('reads the final catalog as literal text in en.json order', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'gco-i18n-lid-rates-'));
    mkdirSync(path.join(root, 'i18n'));
    writeFileSync(path.join(root, 'i18n/en.json'), JSON.stringify({ 'k.two': { message: 'Hi {name}', context: 'c' }, 'k.one': { message: 'Bye', context: 'c' } }));
    writeFileSync(path.join(root, `i18n/${on.code}.json`), JSON.stringify({ 'k.one': 'Adios', 'k.two': 'Hola {name}' }));
    const texts = literalTexts(root, [on.code])[on.code];
    expect(texts?.map((t) => t.key)).toEqual(['k.two', 'k.one']);
    expect(texts?.[1]?.text).toBe('Adios');
    expect(texts?.[0]?.text).not.toContain('{name}');
  });
});
