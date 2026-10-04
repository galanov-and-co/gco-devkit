/**
 * Phase 12 step 6 (phase-12-drill.md; decisions.md PD-22): the transliterated locales against native text.
 *
 * - `uz-Cyrl`: the native Latin Uzbek text through `transliterate(…, 'uz-Cyrl')`, against the native Cyrillic text.
 * - `sr-Latn`: the native Cyrillic Serbian text through `transliterate(…, 'sr-Latn')`, against the native Latin text;
 *   and the round trip, that Latin back to Cyrillic by the inverse table (digraphs first), against the Cyrillic.
 *
 * The texts are the Universal Declaration of Human Rights' parallel editions (the UDHR in Unicode project's XML), read
 * element by element (title, para, listitem) in document order. Words are compared case-folded with punctuation
 * stripped, aligned by word-level edit distance per element; the error rate is the edit distance per 1,000 reference
 * words. Every differing word pair is listed, so a difference in the reference editions themselves (another wording,
 * a typo) can be told from a table error by reading it.
 *
 * `pnpm exec tsx drill/translit.ts <udhr dir> <out.json>`
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { transliterate } from '@galanov-and-co/i18n/build';

/** The text elements of a UDHR XML edition, in document order. */
export function udhrElements(xml: string): string[] {
  return [...xml.matchAll(/<(title|para|listitem)\b[^>]*>([\s\S]*?)<\/\1>/g)]
    .map((m) => (m[2] as string).replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim())
    .filter((t) => t !== '');
}

/** Words for comparison: case-folded, apostrophe variants unified, other punctuation and digits dropped. */
export const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[ʻʼ‘’`']/g, 'ʼ')
    .split(/[^\p{L}\p{M}ʼ-]+/u)
    .map((w) => w.replace(/^[-ʼ]+|[-ʼ]+$/g, ''))
    .filter((w) => w !== '');

export interface Edit {
  readonly ref: string | null;
  readonly hyp: string | null;
}

/** Word-level edit distance of `hyp` from `ref`, with the substitutions, insertions and deletions it takes. */
export function align(ref: readonly string[], hyp: readonly string[]): { distance: number; edits: Edit[] } {
  const n = ref.length;
  const m = hyp.length;
  const d: number[][] = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const row = d[i] as number[];
      const up = d[i - 1] as number[];
      row[j] = Math.min((up[j] as number) + 1, (row[j - 1] as number) + 1, (up[j - 1] as number) + (ref[i - 1] === hyp[j - 1] ? 0 : 1));
    }
  }
  const edits: Edit[] = [];
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const here = (d[i] as number[])[j] as number;
    if (i > 0 && j > 0 && here === ((d[i - 1] as number[])[j - 1] as number) + (ref[i - 1] === hyp[j - 1] ? 0 : 1)) {
      if (ref[i - 1] !== hyp[j - 1]) edits.push({ ref: ref[i - 1] as string, hyp: hyp[j - 1] as string });
      i -= 1;
      j -= 1;
    } else if (i > 0 && here === ((d[i - 1] as number[])[j] as number) + 1) {
      edits.push({ ref: ref[i - 1] as string, hyp: null });
      i -= 1;
    } else {
      edits.push({ ref: null, hyp: hyp[j - 1] as string });
      j -= 1;
    }
  }
  return { distance: (d[n] as number[])[m] as number, edits: edits.reverse() };
}

/** Serbian Latin back to Cyrillic, the inverse table: the digraphs first. */
export function serbianToCyrillic(text: string): string {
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

/** ICU literal text for `transliterate`: an apostrophe doubled, a brace or other syntax character quoted. */
const icu = (text: string): string => text.replace(/'/g, "''").replace(/[{}#<>|]/g, (c) => `'${c}'`);
/** Back from ICU literal text. */
const plain = (text: string): string => text.replace(/'([{}#<>|])'/g, '$1').replace(/''/g, "'");

export interface Comparison {
  readonly name: string;
  readonly elements: number;
  readonly referenceWords: number;
  readonly distance: number;
  readonly perThousand: number;
  /** Each differing word pair with its count, most frequent first. */
  readonly differences: readonly { ref: string | null; hyp: string | null; count: number }[];
}

/** Compares `hyp` with `ref` element by element. @throws when the editions differ in element count. */
export function compare(name: string, ref: readonly string[], hyp: readonly string[]): Comparison {
  if (ref.length !== hyp.length) throw new Error(`${name}: ${ref.length} reference elements against ${hyp.length}`);
  let referenceWords = 0;
  let distance = 0;
  const counts = new Map<string, { ref: string | null; hyp: string | null; count: number }>();
  ref.forEach((r, i) => {
    const rw = words(r);
    const a = align(rw, words(hyp[i] as string));
    referenceWords += rw.length;
    distance += a.distance;
    for (const e of a.edits) {
      const k = `${e.ref ?? ''}\u0000${e.hyp ?? ''}`;
      const c = counts.get(k) ?? { ...e, count: 0 };
      counts.set(k, { ...c, count: c.count + 1 });
    }
  });
  return { name, elements: ref.length, referenceWords, distance, perThousand: referenceWords === 0 ? 0 : (1000 * distance) / referenceWords, differences: [...counts.values()].sort((a, b) => b.count - a.count) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir, out] = process.argv.slice(2);
  if (dir === undefined || out === undefined) throw new Error('usage: tsx drill/translit.ts <udhr dir> <out.json>');
  const read = (key: string): string[] => udhrElements(readFileSync(path.join(dir, `udhr_${key}.xml`), 'utf8'));
  const uzLatn = read('uzn_latn');
  const uzCyrl = read('uzn_cyrl');
  const srCyrl = read('srp_cyrl');
  const srLatn = read('srp_latn');
  const uz = uzLatn.map((t) => plain(transliterate(icu(t), 'uz-Cyrl')));
  const sr = srCyrl.map((t) => plain(transliterate(icu(t), 'sr-Latn')));
  const back = sr.map(serbianToCyrillic);
  const results = [
    compare('uz-Cyrl: Latin transliterated against native Cyrillic', uzCyrl, uz),
    compare('sr-Latn: Cyrillic transliterated against native Latin', srLatn, sr),
    compare('sr-Latn round trip: Cyrillic to Latin and back, against the Cyrillic', srCyrl, back),
    compare('control: native uz Cyrillic against itself', uzCyrl, uzCyrl),
  ];
  writeFileSync(out, `${JSON.stringify({ at: new Date().toISOString(), results, samples: { uz: uz.slice(0, 3), sr: sr.slice(0, 3) } }, null, 1)}\n`);
  for (const r of results) process.stdout.write(`${r.name}: ${r.elements} elements, ${r.referenceWords} words, distance ${r.distance}, ${r.perThousand.toFixed(1)} per 1,000\n`);
}
