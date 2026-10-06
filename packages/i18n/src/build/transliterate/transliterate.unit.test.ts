import { describe, expect, it } from 'vitest';

import { compileSource, compileTranslation } from '../compile.js';
import { TRANSLITERATED, transliterate, transliterationId } from './index.js';

/** Serbian Latin back to Cyrillic, for the round trip: the digraphs first. */
function serbianToCyrillic(text: string): string {
  const pairs: [string, string][] = [
    ['dž', 'џ'], ['Dž', 'Џ'], ['DŽ', 'Џ'], ['lj', 'љ'], ['Lj', 'Љ'], ['LJ', 'Љ'], ['nj', 'њ'], ['Nj', 'Њ'], ['NJ', 'Њ'],
  ];
  const single: Record<string, string> = {
    a: 'а', b: 'б', v: 'в', g: 'г', d: 'д', đ: 'ђ', e: 'е', ž: 'ж', z: 'з', i: 'и', j: 'ј', k: 'к', l: 'л', m: 'м',
    n: 'н', o: 'о', p: 'п', r: 'р', s: 'с', t: 'т', ć: 'ћ', u: 'у', f: 'ф', h: 'х', c: 'ц', č: 'ч', š: 'ш',
  };
  let out = '';
  for (let i = 0; i < text.length; ) {
    const pair = pairs.find(([latin]) => text.startsWith(latin, i));
    if (pair !== undefined) {
      out += pair[1];
      i += 2;
      continue;
    }
    const ch = text[i] as string;
    const cyrillic = single[ch.toLowerCase()];
    out += cyrillic === undefined ? ch : ch === ch.toLowerCase() ? cyrillic : cyrillic.toUpperCase();
    i += 1;
  }
  return out;
}

const SERBIAN = [
  'Добро дошли у Nightale, {name}!',
  'Љубав, њега, џак, ђак, ћуприја, шума, жаба, чаша, хлеб, фењер.',
  'ЉУБАВ И ЊЕГА: Џеп',
  '{count, plural, one {# прича} few {# приче} other {# прича}}',
  'Прочитај <link>услове</link> на https://example.com/uslovi пре почетка.',
];

describe('transliterate: sr-Latn from sr', () => {
  it('writes Gaj\'s Latin letter for letter, digraphs cased by their neighbours', () => {
    expect(transliterate(SERBIAN[1] as string, 'sr-Latn')).toBe('Ljubav, njega, džak, đak, ćuprija, šuma, žaba, čaša, hleb, fenjer.');
    expect(transliterate(SERBIAN[2] as string, 'sr-Latn')).toBe('LJUBAV I NJEGA: Džep');
  });

  it('round-trips: Latin back to Cyrillic gives the Cyrillic (text with no Latin, placeholders or tags)', () => {
    for (const text of [SERBIAN[1] as string, SERBIAN[2] as string, 'Шта је ово? Ђурђевдан у Нишу, 12. маја.']) {
      expect(serbianToCyrillic(transliterate(text, 'sr-Latn'))).toBe(text);
    }
  });

  it('protects placeholders, tags, plural keywords, URLs and keep terms', () => {
    expect(transliterate(SERBIAN[0] as string, 'sr-Latn', { keep: ['Nightale'] })).toBe('Dobro došli u Nightale, {name}!');
    expect(transliterate(SERBIAN[4] as string, 'sr-Latn')).toBe('Pročitaj <link>uslove</link> na https://example.com/uslovi pre početka.');
    expect(transliterate(SERBIAN[3] as string, 'sr-Latn')).toBe('{count, plural, one {# priča} few {# priče} other {# priča}}');
  });
});

// Native Uzbek words and their Cyrillic spelling; each pair exercises a context rule.
const UZBEK: readonly (readonly [latin: string, cyrillic: string])[] = [
  ['Oʻzbekiston', 'Ўзбекистон'],
  ["O'zbekiston", 'Ўзбекистон'],
  ["yo''q", 'йўқ'],
  ['yoʻl', 'йўл'],
  ['gʻisht', 'ғишт'],
  ['qoʻshiq', 'қўшиқ'],
  ['shahar', 'шаҳар'],
  ['Choy', 'Чой'],
  ['SHAHAR', 'ШАҲАР'],
  ['yangi', 'янги'],
  ['yulduz', 'юлдуз'],
  ['yoshlik', 'ёшлик'],
  ['yer', 'ер'],
  ['ekran', 'экран'],
  ['poeziya', 'поэзия'],
  ['kelajak', 'келажак'],
  ['taʼlim', 'таълим'],
  ["ma''no", 'маъно'],
  ['tsement', 'цемент'],
  ['kontsert', 'концерт'],
  ['ketsa', 'кетса'],
  ['ketsin', 'кетсин'],
  ['Deklaratsiyada', 'Декларацияда'],
  ['revolyutsion', 'революцион'],
  ['mening', 'менинг'],
  ['Salom, {name}!', 'Салом, {name}!'],
  ['{count, plural, other {# ta hikoya}}', '{count, plural, other {# та ҳикоя}}'],
  ["Bu '{'belgi'}' qoladi", "Бу '{'белги'}' қолади"],
];

describe('transliterate: uz-Cyrl from uz', () => {
  it.each(UZBEK)('%s → %s', (latin, cyrillic) => {
    expect(transliterate(latin, 'uz-Cyrl')).toBe(cyrillic);
  });

  it('protects keep terms, URLs and email addresses', () => {
    expect(transliterate('Nightale ilovasi: https://nightale.app yoki help@nightale.app', 'uz-Cyrl', { keep: ['Nightale'] })).toBe(
      'Nightale иловаси: https://nightale.app ёки help@nightale.app',
    );
  });
});

describe('transliterate', () => {
  it('writes catalogs the compiler accepts for the transliterated locale', () => {
    const source = compileSource({
      greeting: { message: 'Hello, {name}!', context: 'c' },
      count: { message: '{count, plural, one {# story} other {# stories}}', context: 'c' },
    });
    const sr = { greeting: 'Здраво, {name}!', count: '{count, plural, one {# прича} few {# приче} other {# прича}}' };
    const latin = Object.fromEntries(Object.entries(sr).map(([k, v]) => [k, transliterate(v, 'sr-Latn')]));
    expect(compileTranslation(latin, { locale: 'sr-Latn', source }).problems).toEqual([]);
  });

  it('names each locale\'s source, refuses any other tag, and has a stable identity per table', () => {
    expect(TRANSLITERATED).toEqual({ 'sr-Latn': 'sr', 'uz-Cyrl': 'uz' });
    expect(() => transliterate('x', 'fr')).toThrow('"fr" is not a transliterated locale');
    expect(transliterationId('sr-Latn')).toBe(transliterationId('sr-Latn'));
    expect(transliterationId('sr-Latn')).not.toBe(transliterationId('uz-Cyrl'));
  });
});
