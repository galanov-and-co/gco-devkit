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

  it('judges a passage of short values only as translate does: it fails only when read as English', async () => {
    const short = Array.from({ length: 6 }, (_, i) => ({ key: `s${i}`, text: `palabra${i} corta` }));
    const sibling: LanguageId = { label: (texts) => Promise.resolve(texts.map(() => ({ label: 'xxx_Latn', p: 0.9 }))), close: () => Promise.resolve(undefined) };
    const [read] = await lidRates(sibling, { [on.code]: short });
    expect([read?.passages, read?.failed]).toEqual([1, 0]);
    const [english] = await lidRates(fake, { [on.code]: short.map((v) => ({ ...v, text: `${v.text} WRONG` })) });
    expect([english?.passages, english?.failed]).toEqual([2, 2]);
  });

  it('reads the final catalog as translate does, in en.json order: literal text without the keep terms', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'gco-i18n-lid-rates-'));
    mkdirSync(path.join(root, 'i18n'));
    writeFileSync(path.join(root, '.gco.spec.json'), JSON.stringify({ i18n: { keep: ['Nightale'] } }));
    writeFileSync(path.join(root, 'i18n/en.json'), JSON.stringify({ 'k.two': { message: 'Hi {name}', context: 'c' }, 'k.one': { message: 'Bye Nightale', context: 'c' } }));
    writeFileSync(path.join(root, `i18n/${on.code}.json`), JSON.stringify({ 'k.one': 'Adios Nightale', 'k.two': 'Hola {name}' }));
    const texts = literalTexts(root, [on.code])[on.code];
    expect(texts?.map((t) => t.key)).toEqual(['k.two', 'k.one']);
    expect(texts?.[1]?.text).toBe('Adios');
    expect(texts?.[0]?.text).not.toContain('{name}');
  });
});
