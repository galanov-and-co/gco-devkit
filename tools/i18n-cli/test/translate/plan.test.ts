import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readLock, writeLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';

import { preflight } from '../../src/preflight/index.js';
import { readProduct } from '../../src/product.js';
import { plan } from '../../src/translate/plan.js';
import type { LanguagePlan, PlanOptions } from '../../src/translate/plan.js';
import { copyFixture, readJson, runSync, translatedFixture, writeJson } from '../helpers.js';

function planOf(root: string, options: PlanOptions = {}): LanguagePlan[] {
  const product = readProduct(root);
  const { ready, problems } = preflight(product, 'translate');
  if (ready === undefined) throw new Error(JSON.stringify(problems));
  return plan(product, ready, options);
}

const summary = (plans: readonly LanguagePlan[]): Record<string, unknown> =>
  Object.fromEntries(plans.map((p) => [p.tag, { mode: p.mode, needed: p.needed.map((u) => u.key), copies: p.copies, manual: p.manual, orphans: p.orphans }]));

const ALL = ['home.title', 'home.greeting', 'library.count', 'legal.terms', 'seo.home.title'];

describe('plan', () => {
  it('a synced product needs every model unit, a copy of each translate:false key, and the pseudo-locales by transform', () => {
    const root = copyFixture('web-only');
    runSync(root);
    expect(summary(planOf(root))).toEqual({
      fr: { mode: 'model', needed: ALL, copies: ['brand.name'], manual: [], orphans: [] },
      ru: { mode: 'model', needed: ALL, copies: ['brand.name'], manual: [], orphans: [] },
      'en-XA': { mode: 'pseudo', needed: ALL, copies: ['brand.name'], manual: [], orphans: [] },
      'ar-XB': { mode: 'pseudo', needed: ALL, copies: ['brand.name'], manual: [], orphans: [] },
    });
  });

  it('a disputed entry is planned again only when the run asks for it (--retry-disputed), in the languages it covers', () => {
    const root = translatedFixture('web-only');
    const file = path.join(root, LOCK_FILE);
    const lock = readLock(file);
    for (const tag of ['fr', 'ru']) {
      const entry = lock.entries[tag]?.['home.greeting'] as { review: { result: string; reason?: string } };
      entry.review = { ...entry.review, result: 'disputed', reason: 'a calque' };
    }
    writeLock(file, lock);
    const needed = (options: PlanOptions) => Object.fromEntries(planOf(root, options).map((p) => [p.tag, p.needed.map((u) => u.key)]));
    expect(needed({})).toEqual({ fr: [], ru: [], 'en-XA': [], 'ar-XB': [] });
    expect(needed({ retryDisputed: true })).toEqual({ fr: ['home.greeting'], ru: ['home.greeting'], 'en-XA': [], 'ar-XB': [] });
    expect(needed({ retryDisputed: true, only: ['fr'] })).toEqual({ fr: ['home.greeting'] });
  });

  it('--retry-disputed plans exactly the disputed: a corrected or passed entry stays, and so does a language whose verdict is "cannot"', () => {
    const root = translatedFixture('web-only');
    const file = path.join(root, LOCK_FILE);
    const lock = readLock(file);
    const mark = (tag: string, key: string, result: string): void => {
      const entry = lock.entries[tag]?.[key] as { review: { result: string; reason?: string } };
      entry.review = { ...entry.review, result, ...(result === 'pass' ? {} : { reason: 'a calque' }) };
    };
    for (const tag of ['fr', 'ru']) {
      mark(tag, 'home.greeting', 'disputed');
      mark(tag, 'home.title', 'corrected');
      mark(tag, 'seo.home.title', 'pass');
    }
    const cell = { model: 'fake-1', provider: 'fake', row: 'max-intelligence' };
    lock.languages['ru'] = { keys: 5, failing: 1, disputed: { ...cell, count: 1 }, verdict: { ...cell, value: 'cannot', reason: 'no reliable grammar' } };
    lock.languages['fr'] = { keys: 5, failing: 1, disputed: { ...cell, count: 1 }, verdict: { ...cell, value: 'usable' } };
    writeLock(file, lock);
    const needed = Object.fromEntries(planOf(root, { retryDisputed: true }).map((p) => [p.tag, p.needed.map((u) => u.key)]));
    // A run of part of the language leaves its "cannot" whatever it judges, so the retry would spend for nothing.
    expect(needed).toEqual({ fr: ['home.greeting'], ru: [], 'en-XA': [], 'ar-XB': [] });
  });

  it('whole: set only where every key a model writes in the language is the run\'s own work', () => {
    const fresh = copyFixture('web-only');
    runSync(fresh);
    expect(planOf(fresh).map((p) => [p.tag, p.whole])).toEqual([['fr', true], ['ru', true], ['en-XA', undefined], ['ar-XB', undefined]]);
    const root = translatedFixture('web-only');
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    // One key of five: part of the language; with --keys naming the rest, still part (a named key is not the run's own work).
    expect(planOf(root, { only: ['fr'] }).map((p) => p.whole)).toEqual([undefined]);
    const rest = ['home.greeting', 'library.count', 'legal.terms', 'seo.home.title'];
    expect(planOf(root, { only: ['fr'], keys: rest }).map((p) => [p.needed.length, p.whole])).toEqual([[5, undefined]]);
  });

  it('a translated product needs nothing', () => {
    const plans = planOf(translatedFixture('web-only'));
    expect(plans.every((p) => p.needed.length + p.copies.length + p.manual.length + p.orphans.length === 0)).toBe(true);
  });

  it('English edited: only that key; an unreviewed model entry: that key; a key English dropped: an orphan', () => {
    const root = translatedFixture('web-only', { unreviewed: ['ru home.greeting'] });
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    delete en['seo.home.title'];
    writeJson(root, 'i18n/en.json', en);
    // Already gone from the catalog, the key is still an orphan while the lock holds its entry.
    const pseudo = readJson<Record<string, unknown>>(root, 'i18n/en-XA.json');
    delete pseudo['seo.home.title'];
    writeJson(root, 'i18n/en-XA.json', pseudo);
    const plans = summary(planOf(root));
    expect(plans['fr']).toMatchObject({ needed: ['home.title'], orphans: ['seo.home.title'] });
    expect(plans['en-XA']).toMatchObject({ orphans: ['seo.home.title'] });
    expect(plans['ru']).toMatchObject({ needed: ['home.title', 'home.greeting'] });
  });

  it('a manual value is recorded, not translated; when its English changes it is translated with the manual text as reference', () => {
    const root = copyFixture('manual-entry');
    runSync(root);
    const first = planOf(root).find((p) => p.tag === 'fr');
    expect(first?.manual).toEqual(['home.greeting']);
    expect(first?.needed.map((u) => u.key)).toEqual(['home.title', 'library.count', 'legal.terms', 'seo.home.title']);

    const translated = translatedFixture('manual-entry');
    const en = readJson<Record<string, { message: string }>>(translated, 'i18n/en.json');
    (en['home.greeting'] as { message: string }).message = 'Hello again, {name}!';
    writeJson(translated, 'i18n/en.json', en);
    const fr = planOf(translated).find((p) => p.tag === 'fr');
    expect(fr?.needed).toEqual([{ key: 'home.greeting', english: en['home.greeting'], reference: 'Bonjour, {name} !' }]);
  });
});
