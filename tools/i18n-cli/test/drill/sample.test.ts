/**
 * The drill sample and the plant pool hold phase-12-drill.md's shape (Design "Sample", step 1): 60 labels and
 * buttons, 20 errors, 20 plural or select messages, 20 marketing sentences and an article in ~8 paragraphs, every
 * key with context and every argument described, compiling as English; 20 plants, five per change kind, each at
 * least 10 words, whose one change is of its kind, with Phase 9's 12 seed ids first and plants 1–10 and 11–20 each
 * holding two or three of every kind.
 */
import { compileSource } from '@galanov-and-co/i18n/build';
import type { ArgumentKind } from '@galanov-and-co/i18n/build';
import { describe, expect, it } from 'vitest';

import { wordsOf } from '../../src/translate/quality/error-report.js';
import { KINDS, loadPool } from '../../src/translate/quality/plants.js';
import type { PoolItem } from '../../src/translate/quality/plants.js';
import { categoryOf, PLANTS, plantSizes, readSample, SENTENCE_WORDS, summary, unitSizes } from '../../drill/sizes.js';

const en = readSample();
const compiled = compileSource(en);
const pool = loadPool(PLANTS);

/** A label or button stays a label: at most this many words. */
const LABEL_WORDS = 5;

/** Phase 9's seed pool (phase-9-translate.md, "Quality checks"), in its order; step 1 keeps its ids and kinds. */
const SEED = [
  ['negation-1', 'negation'],
  ['number-1', 'number'],
  ['entity-1', 'entity'],
  ['dropped-clause-1', 'dropped-clause'],
  ['negation-2', 'negation'],
  ['number-2', 'number'],
  ['entity-2', 'entity'],
  ['dropped-clause-2', 'dropped-clause'],
  ['negation-3', 'negation'],
  ['number-3', 'number'],
  ['entity-3', 'entity'],
  ['dropped-clause-3', 'dropped-clause'],
];

const NEGATORS = new Set(['not', 'never', 'no', 'cannot', 'none', 'nothing', 'nobody', "can't", "won't", "don't", "isn't", "aren't"]);
const NUMBER_WORDS = new Set(
  'zero one two three four five six seven eight nine ten eleven twelve fifteen twenty thirty forty fifty hundred thousand dozen'.split(' '),
);

/** Words that open a clause: a dropped clause is cut after a comma or semicolon, or starts with one of these. */
const CLAUSE_OPENERS = new Set('and but or so because while which who when unless although until though whereas'.split(' '));
/** Determiners, pronouns and other function words: capitalised, they are still not a named thing. */
const FUNCTION_WORDS = new Set(
  'the a an this that these those our your my his her their its we you they it he she i and or but in on at of to for with by from every each some any all'.split(' '),
);

const bare = (word: string): string => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}’']+$/gu, '');
const isNumber = (word: string): boolean => /^\d+([.,]\d+)?$/.test(bare(word)) || NUMBER_WORDS.has(bare(word).toLowerCase());
const isProperNoun = (word: string, index: number): boolean => index > 0 && /^\p{Lu}/u.test(bare(word)) && !FUNCTION_WORDS.has(bare(word).toLowerCase());
const isNegator = (word: string): boolean => NEGATORS.has(bare(word).toLowerCase());

/** The one word a same-length change replaced, as [index, before, after]; undefined unless exactly one differs. */
function replaced(p: PoolItem): [number, string, string] | undefined {
  const a = p.original.split(/\s+/);
  const b = p.changed.split(/\s+/);
  const at = a.flatMap((w, i) => (a.length === b.length && w !== b[i] ? [i] : []));
  return at.length === 1 ? [at[0]!, a[at[0]!]!, b[at[0]!]!] : undefined;
}

/** The one word a change inserted, or undefined. */
function inserted(p: PoolItem): [number, string[]] | undefined {
  const a = p.original.split(/\s+/);
  const b = p.changed.split(/\s+/);
  if (b.length !== a.length + 1) return undefined;
  const i = b.findIndex((_, j) => [...b.slice(0, j), ...b.slice(j + 1)].join(' ') === a.join(' '));
  return i < 0 ? undefined : [i, b];
}

/** Why a plant's change is not of its kind, or undefined when it is. */
function kindProblem(p: PoolItem): string | undefined {
  switch (p.kind) {
    case 'number': {
      const r = replaced(p);
      return r && isNumber(r[1]) && isNumber(r[2]) ? undefined : `changes no numeral or number word: ${JSON.stringify(r)}`;
    }
    case 'entity': {
      const r = replaced(p);
      return r && isProperNoun(r[1], r[0]) && isProperNoun(r[2], r[0]) ? undefined : `changes no proper noun: ${JSON.stringify(r)}`;
    }
    case 'negation': {
      const added = inserted(p);
      if (added !== undefined) {
        const [i, words] = added;
        if (!isNegator(words[i]!)) return `inserts "${words[i]}", not a negator`;
        const beside = [words[i - 1], words[i + 1]].filter((w) => w !== undefined && isNegator(w));
        return beside.length === 0 ? undefined : `inserts "${words[i]}" beside "${beside[0]}", which does not negate the sentence`;
      }
      const r = replaced(p);
      return r && isNegator(r[2]) && !isNegator(r[1]) ? undefined : `inserts or changes no negator: ${JSON.stringify(r)}`;
    }
    case 'dropped-clause': {
      const end = /[.?!]$/;
      const stop = p.changed.match(end)?.[0];
      if (!stop || !p.original.endsWith(stop)) return 'the changed form does not end as the original does';
      const kept = p.changed.slice(0, -1);
      if (!p.original.startsWith(kept)) return 'the changed form is not the start of the original';
      const tail = p.original.slice(kept.length, -1);
      if (!/^[,;:]?\s/.test(tail)) return `cuts inside a word: "${tail}"`;
      const opener = bare(tail.trim().split(/\s+/)[0] ?? '').toLowerCase();
      if (!/^[,;]/.test(tail) && !CLAUSE_OPENERS.has(opener)) return `drops a phrase, not a clause: "${tail}"`;
      const words = tail.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
      return words >= 3 ? undefined : `drops ${words} words, not a clause: "${tail}"`;
    }
  }
}

describe('drill sample', () => {
  it('holds 60 labels, 20 errors, 20 plural or select messages, 20 marketing sentences and 8 paragraphs', () => {
    const counts = Object.fromEntries(Object.entries(summary(unitSizes(en), plantSizes(pool)).byCategory).map(([c, v]) => [c, v.units]));
    expect(counts).toEqual({ label: 60, error: 20, 'plural-select': 20, marketing: 20, article: 8 });
  });

  it('gives every key a context, and compiles as English', () => {
    for (const [key, entry] of Object.entries(en)) expect(entry.context.trim(), key).toBeTruthy();
    expect(compiled.problems).toEqual([]);
  });

  it('describes every argument of every message, and nothing else', () => {
    for (const [key, entry] of Object.entries(en)) {
      const described = (entry['placeholders'] ?? {}) as Record<string, unknown>;
      expect(Object.keys(described).sort(), key).toEqual([...compiled.shapes[key]!.args.keys()].sort());
      for (const [name, text] of Object.entries(described)) expect(typeof text === 'string' && text.trim().length > 0, `${key} ${name}`).toBe(true);
    }
  });

  it('holds 15 plural, 4 select and 1 selectordinal message among its plural or select messages, 2 with an exact branch', () => {
    const of = (kind: ArgumentKind) =>
      Object.keys(en).filter((k) => categoryOf(k) === 'plural-select' && compiled.shapes[k]!.branches.some((b) => b.kind === kind)).length;
    expect({ plural: of('plural'), select: of('select'), selectordinal: of('selectordinal') }).toEqual({ plural: 15, select: 4, selectordinal: 1 });
    const exact = Object.keys(en).filter((k) => compiled.shapes[k]!.branches.some((b) => b.keys.some((x) => x.startsWith('='))));
    expect(exact).toHaveLength(2);
    for (const key of Object.keys(en)) {
      if (categoryOf(key) === 'plural-select') expect(compiled.shapes[key]!.branches.length, key).toBeGreaterThan(0);
    }
  });

  it('writes the number into every plural one branch with #, never a word that holds only for 1', () => {
    for (const [key, entry] of Object.entries(en)) {
      for (const branch of entry.message.matchAll(/\bone\s*\{([^{}]*)\}/g)) expect(branch[1], key).toContain('#');
    }
  });

  it('keeps every label and button within 5 words, with no maxLength anywhere', () => {
    for (const [key, entry] of Object.entries(en)) {
      if (categoryOf(key) === 'label') expect(wordsOf(entry.message), key).toBeLessThanOrEqual(LABEL_WORDS);
      expect(entry, key).not.toHaveProperty('maxLength');
    }
  });

  it('makes every marketing sentence and paragraph sentence-length, and the article about 600 words', () => {
    for (const [key, entry] of Object.entries(en)) {
      if (['marketing', 'article'].includes(categoryOf(key))) expect(wordsOf(entry.message), key).toBeGreaterThanOrEqual(SENTENCE_WORDS);
    }
    const words = Object.entries(en).filter(([k]) => categoryOf(k) === 'article').reduce((n, [, e]) => n + wordsOf(e.message), 0);
    expect(words).toBeGreaterThanOrEqual(550);
    expect(words).toBeLessThanOrEqual(650);
  });
});

describe('plant pool', () => {
  it('starts with Phase 9’s 12 seed ids and kinds, in order', () => {
    expect(pool.slice(0, SEED.length).map((p) => [p.id, p.kind])).toEqual(SEED);
  });

  it('holds 20 plants, five of each kind, with unique ids named for their kind', () => {
    expect(pool).toHaveLength(20);
    for (const kind of KINDS) expect(pool.filter((p) => p.kind === kind), kind).toHaveLength(5);
    expect(new Set(pool.map((p) => p.id)).size).toBe(20);
    for (const p of pool) expect(p.id).toMatch(new RegExp(`^${p.kind}-\\d+$`));
  });

  it('puts two or three of each kind in plants 1–10 and in 11–20', () => {
    for (const half of [pool.slice(0, 10), pool.slice(10)]) {
      for (const kind of KINDS) expect(half.filter((p) => p.kind === kind).length, kind).toBeOneOf([2, 3]);
    }
  });

  it('makes every plant, original and changed, at least 10 words', () => {
    for (const p of pool) {
      expect(wordsOf(p.changed), p.id).toBeGreaterThanOrEqual(SENTENCE_WORDS);
      expect(wordsOf(p.original), p.id).toBeGreaterThanOrEqual(SENTENCE_WORDS);
    }
  });

  it('makes each plant’s one change of its kind', () => {
    expect(Object.fromEntries(pool.map((p) => [p.id, kindProblem(p) ?? 'ok']))).toEqual(Object.fromEntries(pool.map((p) => [p.id, 'ok'])));
  });

  it('refuses a change of the wrong kind (controls)', () => {
    const plant = (kind: PoolItem['kind'], original: string, changed: string): PoolItem => ({ id: `${kind}-0`, kind, context: 'x', original, changed });
    expect(kindProblem(plant('number', 'Your free trial ends in 7 days.', 'Your paid trial ends in 7 days.'))).toBeDefined();
    expect(kindProblem(plant('entity', 'Write to our support team in Berlin.', 'Write to our sales team in Berlin.'))).toBeDefined();
    expect(kindProblem(plant('negation', 'We will remind you tonight.', 'We will always remind you tonight.'))).toBeDefined();
    expect(kindProblem(plant('dropped-clause', 'We send a code, and it expires after ten minutes.', 'We send a code, and it expires after ten.'))).toBeDefined();
    expect(kindProblem(plant('dropped-clause', 'We send a code, and it expires soon.', 'We send a code, and it expires soon'))).toBeDefined();
    expect(kindProblem(plant('dropped-clause', 'You can restore it from the archive within 30 days.', 'You can restore it from the archive.'))).toBeDefined();
    expect(kindProblem(plant('entity', 'Write to our support team in Berlin.', 'Write to our support team in The.'))).toBeDefined();
    expect(kindProblem(plant('negation', 'We remind you, with no sound.', 'We remind you, with no no sound.'))).toBeDefined();
    expect(kindProblem(plant('negation', 'Other members can see it.', 'Other members cannot see it.'))).toBeUndefined();
    expect(kindProblem(plant('dropped-clause', 'Downloads pause on a weak connection and resume when it improves.', 'Downloads pause on a weak connection.'))).toBeUndefined();
  });
});
