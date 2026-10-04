/**
 * The drill sample and the plant pool hold phase-12-drill.md's shape (Design "Sample", step 1): 60 labels and
 * buttons, 20 errors, 20 plural or select messages, 20 marketing sentences and an article in ~8 paragraphs, every
 * key with context, compiling as English; 20 plants, five per change kind, each at least 10 words, with plants 1–10
 * and 11–20 each holding two or three of every kind.
 */
import { readFileSync } from 'node:fs';

import { compileSource } from '@galanov-and-co/i18n/build';
import { describe, expect, it } from 'vitest';

import { wordsOf } from '../../src/translate/quality/error-report.js';
import { KINDS, loadPool } from '../../src/translate/quality/plants.js';
import { categoryOf, PLANTS, plantSizes, readSample, SAMPLE, SENTENCE_WORDS, summary, unitSizes } from '../../drill/sizes.js';

const en = readSample();
const pool = loadPool(PLANTS);

describe('drill sample', () => {
  it('holds 60 labels, 20 errors, 20 plural or select messages, 20 marketing sentences and 8 paragraphs', () => {
    const counts = Object.fromEntries(Object.entries(summary(unitSizes(en), plantSizes(pool)).byCategory).map(([c, v]) => [c, v.units]));
    expect(counts).toEqual({ label: 60, error: 20, 'plural-select': 20, marketing: 20, article: 8 });
  });

  it('gives every key a context, and compiles as English', () => {
    for (const [key, entry] of Object.entries(en)) expect(entry.context?.trim(), key).toBeTruthy();
    expect(compileSource(en).problems).toEqual([]);
  });

  it('makes every plural or select message branch, and every marketing sentence and paragraph sentence-length', () => {
    for (const [key, entry] of Object.entries(en)) {
      if (categoryOf(key) === 'plural-select') expect(entry.message, key).toMatch(/,\s*(plural|select|selectordinal)\s*,/);
      if (['marketing', 'article'].includes(categoryOf(key))) expect(wordsOf(entry.message), key).toBeGreaterThanOrEqual(SENTENCE_WORDS);
    }
  });

  it('has an article of about 600 words', () => {
    const words = Object.entries(en).filter(([k]) => categoryOf(k) === 'article').reduce((n, [, e]) => n + wordsOf(e.message), 0);
    expect(words).toBeGreaterThanOrEqual(550);
    expect(words).toBeLessThanOrEqual(650);
  });

  it('reads the sample the runner reads', () => {
    expect(JSON.parse(readFileSync(SAMPLE, 'utf8'))).toEqual(en);
  });
});

describe('plant pool', () => {
  it('holds 20 plants, five of each kind, with unique ids', () => {
    expect(pool).toHaveLength(20);
    for (const kind of KINDS) expect(pool.filter((p) => p.kind === kind), kind).toHaveLength(5);
    expect(new Set(pool.map((p) => p.id)).size).toBe(20);
  });

  it('puts two or three of each kind in plants 1–10 and in 11–20', () => {
    for (const half of [pool.slice(0, 10), pool.slice(10)]) {
      for (const kind of KINDS) expect(half.filter((p) => p.kind === kind).length, kind).toBeOneOf([2, 3]);
    }
  });

  it('makes every plant, original and changed, at least 10 words, and changes it', () => {
    for (const p of pool) {
      expect(wordsOf(p.changed), p.id).toBeGreaterThanOrEqual(SENTENCE_WORDS);
      expect(wordsOf(p.original), p.id).toBeGreaterThanOrEqual(SENTENCE_WORDS);
      expect(p.changed, p.id).not.toBe(p.original);
    }
  });

  it('drops a dropped clause from the end, keeping the rest verbatim', () => {
    for (const p of pool.filter((x) => x.kind === 'dropped-clause')) {
      const kept = p.changed.replace(/[.?!]$/, '');
      expect(p.original.startsWith(kept), p.id).toBe(true);
    }
  });

  it('changes one word in a number, entity or negation plant (a negation may add one)', () => {
    for (const p of pool.filter((x) => x.kind !== 'dropped-clause')) {
      const a = p.original.split(/\s+/);
      const b = p.changed.split(/\s+/);
      if (a.length === b.length) expect(a.filter((w, i) => w !== b[i]).length, p.id).toBe(1);
      else expect(p.kind === 'negation' && b.length === a.length + 1 && b.some((_, i) => [...b.slice(0, i), ...b.slice(i + 1)].join(' ') === p.original), p.id).toBe(true);
    }
  });
});
