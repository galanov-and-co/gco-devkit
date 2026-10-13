/**
 * `translate --keys <key,…> [--note <text>]`: the named keys planned as new work in every language of the run a model
 * writes, whatever the lock records of them, and the note sent with each value it replaces. The command's refusals and
 * summary lines are in command.test.ts.
 */
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readLock, writeLock } from '../../src/lock/format.js';
import type { LanguageRecord } from '../../src/lock/format.js';
import { sourceHash, valueHash } from '../../src/lock/hash.js';
import { preflight } from '../../src/preflight/index.js';
import { LOCK_FILE, readProduct } from '../../src/product.js';
import { EARLIER_REMARK } from '../../src/translate/brief.js';
import type { Ledger } from '../../src/translate/budget.js';
import { fakeClient, fakeTranslation } from '../../src/translate/client.js';
import type {
  Cell,
  FakeClient,
  Item,
  Request,
  TranslateRequest,
  Verdict,
} from '../../src/translate/client.js';
import { keyProblems, plan } from '../../src/translate/plan.js';
import type { LanguagePlan, PlanOptions } from '../../src/translate/plan.js';
import { translate } from '../../src/translate/run.js';
import type { RunOptions } from '../../src/translate/run.js';
import {
  copyFixture,
  lines,
  read,
  readJson,
  runCheck,
  runSync,
  translatedFixture,
  translateWrite,
  writeJson,
} from '../helpers.js';
import { ASTRA, CELLS, FABLE, KEEP, RETRY } from './prompts.js';
import { DEFAULT_ROW, RETRY_ROW } from '../../src/translate/route.js';

const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));
const cell = (c: Cell) => ({ row: c.row, provider: c.provider, model: c.model });
const asked = (requests: readonly Request[]) =>
  requests.map((r) => `${r.kind} ${r.language} ${r.items.map((i) => i.key).join()}`);

function planOf(root: string, options: PlanOptions = {}): LanguagePlan[] {
  const product = readProduct(root);
  const { ready, problems } = preflight(product, 'translate');
  if (ready === undefined) throw new Error(JSON.stringify(problems));
  return plan(product, ready, options);
}

const needed = (root: string, options: PlanOptions): Record<string, string[]> =>
  Object.fromEntries(planOf(root, options).map((p) => [p.tag, p.needed.map((u) => u.key)]));

/** Gives `tag` the verdict "cannot" in the lock, as a run that judged it so leaves it. */
function cannot(root: string, tag: string): void {
  const file = path.join(root, LOCK_FILE);
  const lock = readLock(file);
  lock.languages[tag] = {
    keys: 5,
    failing: 0,
    verdict: {
      model: 'fake-1',
      provider: 'fake',
      row: RETRY_ROW,
      value: 'cannot',
      reason: 'no reliable grammar',
    },
  };
  writeLock(file, lock);
}

/** `fixture` synced and translated by the fake on the default row, as a first run leaves it. */
async function translated(
  fixture = 'web-only',
  options: Partial<RunOptions> = {},
): Promise<string> {
  const root = copyFixture(fixture);
  runSync(root);
  await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, ...options });
  return root;
}

/** New wording for `home.title`, per language; every other key as the fake writes it. */
const REWORDED: Readonly<Record<string, string>> = {
  fr: 'Bienvenue sur Nightale',
  ru: 'Добро пожаловать в Nightale',
  sr: 'Добро дошли у Nightale',
};
const rewording = (): FakeClient =>
  fakeClient({
    keep: KEEP,
    translate: (item: Item, request: TranslateRequest) => ({
      message:
        (item.key === 'home.title' ? REWORDED[request.language] : undefined) ??
        fakeTranslation(item.english, request.language, KEEP),
    }),
  });

describe('plan: the named keys (--keys)', () => {
  it('plans exactly the named keys in each model language the run covers, with what was already stale', () => {
    const root = translatedFixture('web-only', { unreviewed: ['ru home.greeting'] });
    const keys = ['seo.home.title', 'home.title'];
    expect(needed(root, {})).toEqual({ fr: [], ru: ['home.greeting'], 'en-XA': [], 'ar-XB': [] });
    expect(needed(root, { keys })).toEqual({
      fr: ['home.title', 'seo.home.title'],
      ru: ['home.title', 'home.greeting', 'seo.home.title'],
      'en-XA': [],
      'ar-XB': [],
    });
    expect(needed(root, { keys, only: ['fr'] })).toEqual({ fr: ['home.title', 'seo.home.title'] });
    // Without a note no unit carries anything of the value it replaces.
    expect(
      planOf(root, { keys }).flatMap((p) => p.needed.filter((u) => u.earlier !== undefined)),
    ).toEqual([]);
  });

  it('with a note, a named key carries the value it replaces and the remark; a key with no value yet and a key not named carry none', () => {
    const root = translatedFixture('web-only', { unreviewed: ['fr home.greeting'] });
    translateWrite(root, 'fr', 'seo.home.title', undefined);
    const fr = planOf(root, {
      keys: ['home.title', 'seo.home.title'],
      note: 'too formal',
      only: ['fr'],
    })[0] as LanguagePlan;
    const earlier = {
      translation: readJson<Record<string, string>>(root, 'i18n/fr.json')['home.title'],
      remark: 'too formal',
    };
    expect(fr.needed.map((u) => [u.key, u.earlier])).toEqual([
      ['home.title', earlier],
      ['home.greeting', undefined],
      ['seo.home.title', undefined],
    ]);
  });

  it('a named key already stale carries the note too, with the value it has', () => {
    const root = translatedFixture('web-only', { unreviewed: ['fr home.title'] });
    const fr = planOf(root, {
      keys: ['home.title'],
      note: 'too formal',
      only: ['fr'],
    })[0] as LanguagePlan;
    expect(fr.needed).toHaveLength(1);
    expect(fr.needed[0]?.earlier).toEqual({
      translation: fakeTranslation('Welcome to Nightale', 'fr', KEEP),
      remark: 'too formal',
    });
  });

  it("a manual value is kept and named as kept; where the key is a model's it is planned", () => {
    const root = translatedFixture('manual-entry');
    const plans = Object.fromEntries(
      planOf(root, { keys: ['home.greeting', 'home.title'], note: 'too formal' }).map((p) => [
        p.tag,
        { needed: p.needed.map((u) => u.key), kept: p.kept },
      ]),
    );
    expect(plans).toEqual({
      fr: { needed: ['home.title'], kept: ['home.greeting'] },
      ru: { needed: ['home.title', 'home.greeting'], kept: undefined },
      'en-XA': { needed: [], kept: undefined },
      'ar-XB': { needed: [], kept: undefined },
    });
    expect(planOf(root).every((p) => p.kept === undefined)).toBe(true);
  });

  it('a language whose verdict is "cannot" is left alone and counted, as --retry-disputed leaves it; what was stale there is still planned', () => {
    const root = translatedFixture('web-only', { unreviewed: ['ru home.greeting'] });
    cannot(root, 'ru');
    const plans = Object.fromEntries(
      planOf(root, { keys: ['home.title', 'seo.home.title'] }).map((p) => [
        p.tag,
        { needed: p.needed.map((u) => u.key), unretried: p.unretried },
      ]),
    );
    expect(plans['fr']).toEqual({ needed: ['home.title', 'seo.home.title'], unretried: undefined });
    expect(plans['ru']).toEqual({ needed: ['home.greeting'], unretried: 2 });
  });

  it('with --retry-disputed too, the named keys and the disputed keys are both planned, each once', () => {
    const root = translatedFixture('web-only');
    const file = path.join(root, LOCK_FILE);
    const lock = readLock(file);
    for (const key of ['home.greeting', 'legal.terms']) {
      const entry = lock.entries['fr']?.[key] as { review: { result: string; reason?: string } };
      entry.review = { ...entry.review, result: 'disputed', reason: 'a calque' };
    }
    writeLock(file, lock);
    const only = ['fr'];
    expect(needed(root, { only, retryDisputed: true })).toEqual({
      fr: ['home.greeting', 'legal.terms'],
    });
    expect(needed(root, { only, keys: ['home.title', 'legal.terms'] })).toEqual({
      fr: ['home.title', 'legal.terms'],
    });
    expect(
      needed(root, { only, keys: ['home.title', 'legal.terms'], retryDisputed: true }),
    ).toEqual({ fr: ['home.title', 'home.greeting', 'legal.terms'] });
  });

  it('marks as forced only a unit --keys alone plans: a key that is stale, has no value yet or is planned by --retry-disputed is ordinary work, named or not', () => {
    const root = translatedFixture('web-only', { unreviewed: ['fr home.greeting'] });
    translateWrite(root, 'fr', 'seo.home.title', undefined);
    const file = path.join(root, LOCK_FILE);
    const lock = readLock(file);
    const entry = lock.entries['fr']?.['legal.terms'] as {
      review: { result: string; reason?: string };
    };
    entry.review = { ...entry.review, result: 'disputed', reason: 'a calque' };
    writeLock(file, lock);
    const en = readJson<Record<string, { context: string }>>(root, 'i18n/en.json');
    (en['library.count'] as { context: string }).context = 'How many stories the reader holds.';
    writeJson(root, 'i18n/en.json', en);
    const forced = (options: PlanOptions) =>
      Object.fromEntries(
        (planOf(root, { only: ['fr'], ...options })[0] as LanguagePlan).needed.map((u) => [
          u.key,
          u.forced ?? false,
        ]),
      );
    const keys = ['home.title', 'home.greeting', 'library.count', 'legal.terms', 'seo.home.title'];
    // home.title is current; home.greeting unreviewed; library.count has new English; legal.terms is disputed; seo.home.title has no value.
    expect(forced({})).toEqual({
      'home.greeting': false,
      'library.count': false,
      'seo.home.title': false,
    });
    expect(forced({ keys })).toEqual({
      'home.title': true,
      'home.greeting': false,
      'library.count': false,
      'legal.terms': true,
      'seo.home.title': false,
    });
    expect(forced({ keys, retryDisputed: true })).toEqual({
      'home.title': true,
      'home.greeting': false,
      'library.count': false,
      'legal.terms': false,
      'seo.home.title': false,
    });
    expect(forced({ retryDisputed: true })).toEqual({
      'home.greeting': false,
      'library.count': false,
      'legal.terms': false,
      'seo.home.title': false,
    });
  });

  it('forces no language a model does not write: a pseudo-locale and a transliterated language plan nothing', () => {
    const root = translatedFixture('transliterated', { kinds: { 'sr-Latn': 'transliterated' } });
    const plans = Object.fromEntries(
      planOf(root, { keys: ['home.title'], note: 'too formal' }).map((p) => [
        p.tag,
        `${p.mode} ${p.needed.map((u) => u.key).join()}`,
      ]),
    );
    expect(plans['sr']).toBe('model home.title');
    expect(plans['en-XA']).toBe('pseudo ');
    expect(plans['ar-XB']).toBe('pseudo ');
    // sr-Latn is planned from sr's value as before: the named key is not among what --keys adds to it.
    const without = planOf(root).find((p) => p.tag === 'sr-Latn');
    expect(planOf(root, { keys: ['home.title'] }).find((p) => p.tag === 'sr-Latn')).toEqual(
      without,
    );
    expect(without?.mode).toBe('transliterated');
  });

  it('keyProblems names a key English does not have and a translate: false key, each with its fix; a key a model writes has none', () => {
    const en = readJson<Parameters<typeof keyProblems>[0]>(copyFixture('web-only'), 'i18n/en.json');
    expect(lines(keyProblems(en, ['home.title', 'nope.key', 'brand.name']))).toEqual([
      'i18n/en.json nope.key: --keys names it, and English has no such key. | name keys of i18n/en.json.',
      'i18n/en.json brand.name: --keys names it, and it is `translate: false`: every language holds a copy of the English. | leave it out of --keys.',
    ]);
    expect(keyProblems(en, ['home.title'])).toEqual([]);
    expect(keyProblems(en)).toEqual([]);
    // A key named twice is one key: the plan takes it once, and a refusal names it once.
    expect(lines(keyProblems(en, ['nope.key', 'home.title', 'nope.key']))).toEqual([
      'i18n/en.json nope.key: --keys names it, and English has no such key. | name keys of i18n/en.json.',
    ]);
  });

  it('the remark goes with a model unit only: a pseudo-locale unit that is stale and named carries none', () => {
    const root = translatedFixture('web-only');
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    const units = Object.fromEntries(
      planOf(root, { keys: ['home.title'], note: 'too formal' }).map((p) => [
        p.tag,
        p.needed.map((u) => [u.key, u.earlier?.remark]),
      ]),
    );
    expect(units).toEqual({
      fr: [['home.title', 'too formal']],
      ru: [['home.title', 'too formal']],
      'en-XA': [['home.title', undefined]],
      'ar-XB': [['home.title', undefined]],
    });
  });
});

describe('translate: the named keys (--keys)', () => {
  it('translates the named key again in each covered model language, replacing its value, lock entry and review record; a second plain run calls nothing', async () => {
    const spend = { goAhead: 'g', maxCalls: 100, maxOutputTokens: 1_000_000 };
    const root = await translated('web-only', { spend });
    const before = lockOf(root);
    expect((before.ledger['g'] as Ledger).calls).toBe(4);
    const english = readJson<Record<string, Parameters<typeof sourceHash>[0]>>(
      root,
      'i18n/en.json',
    )['home.title'] as Parameters<typeof sourceHash>[0];
    const client = rewording();
    const result = await translate(root, {
      client,
      cells: RETRY,
      spend,
      keys: ['home.title'],
      note: 'too formal',
    });
    expect(result.problems).toEqual([]);
    expect(asked(client.requests)).toEqual([
      'translate fr home.title',
      'review fr home.title',
      'translate ru home.title',
      'review ru home.title',
    ]);
    const after = lockOf(root);
    for (const tag of ['fr', 'ru']) {
      expect(readJson<Record<string, string>>(root, `i18n/${tag}.json`)['home.title']).toBe(
        REWORDED[tag],
      );
      // The whole entry: this run's cells and review, with nothing of the entry it replaces and no record of the note.
      expect(after.entries[tag]?.['home.title']).toEqual({
        source: sourceHash(english),
        value: valueHash(REWORDED[tag] as string),
        kind: 'model',
        translator: cell(FABLE),
        review: { ...cell(ASTRA), result: 'pass' },
      });
      expect(before.entries[tag]?.['home.title']?.translator).toEqual(cell(CELLS.translator));
      const { 'home.title': _named, ...rest } = after.entries[tag] ?? {};
      const { 'home.title': _was, ...previous } = before.entries[tag] ?? {};
      expect(rest).toEqual(previous);
      expect(result.languages[tag]).toMatchObject({ translated: 1, disputed: [], failed: [] });
      expect(result.languages[tag]?.unchanged).toBeUndefined();
    }
    expect(Object.keys(result.languages)).toEqual(['fr', 'ru']);
    expect(read(root, LOCK_FILE)).not.toContain('too formal');
    // The go-ahead's ledger counts the four calls, each on the row it ran on.
    const ledger = after.ledger['g'] as Ledger;
    expect(ledger.calls).toBe(8);
    expect(ledger.log.slice(4).map((c) => `${c.kind} ${c.language} ${c.row}`)).toEqual([
      `translate fr ${RETRY_ROW}`,
      `review fr ${RETRY_ROW}`,
      `translate ru ${RETRY_ROW}`,
      `review ru ${RETRY_ROW}`,
    ]);
    expect(runCheck(root)).toEqual([]);
    const plain = fakeClient({ keep: KEEP });
    expect((await translate(root, { client: plain, cells: CELLS, spend })).written).toEqual([]);
    expect(plain.requests).toEqual([]);
  });

  it('--only narrows the languages, and a cap reached stops the run before the call, the value as it was', async () => {
    const root = await translated();
    const was = readJson<Record<string, string>>(root, 'i18n/ru.json')['home.title'];
    const one = rewording();
    await translate(root, { client: one, cells: CELLS, only: ['fr'], keys: ['home.title'] });
    expect(asked(one.requests)).toEqual(['translate fr home.title', 'review fr home.title']);
    expect(readJson<Record<string, string>>(root, 'i18n/ru.json')['home.title']).toBe(was);
    const capped = rewording();
    const stopped = await translate(root, {
      client: capped,
      cells: CELLS,
      only: ['ru'],
      keys: ['home.title'],
      spend: { goAhead: 'tiny', maxCalls: 1, maxOutputTokens: 1_000_000 },
    });
    expect(asked(capped.requests)).toEqual(['translate ru home.title']);
    expect(stopped.aborted).toMatch(/^go-ahead tiny is spent: 1 of 1 calls/);
    expect(readJson<Record<string, string>>(root, 'i18n/ru.json')['home.title']).toBe(was);
  });

  it('the note and the value being replaced reach the translator and the reviewer, for the named key only; without --note neither prompt holds them', async () => {
    const note = 'reads as a legal notice';
    const earlier = fakeTranslation('Welcome to Nightale', 'fr', KEEP);
    const run = async (options: Partial<RunOptions>): Promise<Request[]> => {
      const root = await translated('web-only', { only: ['fr'] });
      expect(readJson<Record<string, string>>(root, 'i18n/fr.json')['home.title']).toBe(earlier);
      // A second key is stale, so the named key shares its batch with one that is not named.
      translateWrite(root, 'fr', 'seo.home.title', undefined);
      const client = rewording();
      await translate(root, {
        client,
        cells: CELLS,
        only: ['fr'],
        keys: ['home.title'],
        ...options,
      });
      return client.requests;
    };
    const withNote = await run({ note });
    expect(asked(withNote)).toEqual([
      'translate fr home.title,seo.home.title',
      'review fr home.title,seo.home.title',
    ]);
    for (const request of withNote) {
      expect(request.items.map((i) => i.earlier)).toEqual([
        { translation: earlier, remark: note },
        undefined,
      ]);
      expect(request.prompt).toContain(
        `"earlier": {\n      "translation": ${JSON.stringify(earlier)},\n      "remark": ${JSON.stringify(`${EARLIER_REMARK}: ${note}`)}\n    }`,
      );
      expect(request.prompt.split(note)).toHaveLength(2);
      expect(request.prompt.split(JSON.stringify(earlier))).toHaveLength(2);
    }
    const without = await run({});
    expect(asked(without)).toEqual(asked(withNote));
    for (const request of without) {
      expect(request.items.map((i) => i.earlier)).toEqual([undefined, undefined]);
      for (const absent of [note, earlier, '"earlier"', EARLIER_REMARK])
        expect(request.prompt).not.toContain(absent);
    }
  });

  it('an answer that is the value the catalog holds is counted unchanged, not written; its lock entry and review record are replaced all the same', async () => {
    const root = await translated('web-only', { only: ['fr'] });
    const before = lockOf(root).entries['fr'] ?? {};
    const was = readJson<Record<string, string>>(root, 'i18n/fr.json');
    const greeting = 'Salut, {name} !';
    const client = fakeClient({
      keep: KEEP,
      translate: (item, request) => ({
        message:
          item.key === 'home.greeting'
            ? greeting
            : fakeTranslation(item.english, request.language, KEEP),
      }),
    });
    const result = await translate(root, {
      client,
      cells: RETRY,
      only: ['fr'],
      keys: ['home.title', 'home.greeting', 'legal.terms'],
    });
    expect(result.languages['fr']).toMatchObject({
      translated: 1,
      unchanged: ['home.title', 'legal.terms'],
      disputed: [],
      failed: [],
    });
    expect(readJson<Record<string, string>>(root, 'i18n/fr.json')).toEqual({
      ...was,
      'home.greeting': greeting,
    });
    const after = lockOf(root).entries['fr'] ?? {};
    for (const key of ['home.title', 'legal.terms']) {
      expect(before[key]).toMatchObject({
        translator: cell(CELLS.translator),
        review: { ...cell(CELLS.reviewer), result: 'pass' },
      });
      expect(after[key]).toEqual({
        ...before[key],
        translator: cell(FABLE),
        review: { ...cell(ASTRA), result: 'pass' },
      });
    }
  });

  it('a transliterated language follows its source in the same run, named in --only or not: the key rewritten in sr is derived again in sr-Latn', async () => {
    const root = await translated('transliterated');
    const was = readJson<Record<string, string>>(root, 'i18n/sr-Latn.json');
    const client = rewording();
    const result = await translate(root, {
      client,
      cells: CELLS,
      only: ['sr'],
      keys: ['home.title'],
    });
    expect(asked(client.requests)).toEqual(['translate sr home.title', 'review sr home.title']);
    const now = readJson<Record<string, string>>(root, 'i18n/sr-Latn.json');
    expect(now['home.title']).toBe('Dobro došli u Nightale');
    expect({ ...now, 'home.title': was['home.title'] }).toEqual(was);
    expect(result.languages['sr-Latn']?.translated).toBe(1);
    expect(result.unforced).toBeUndefined();
  });

  it('a batch of named keys alone leaves the verdict on record, lower or higher, and reports the one it did not record', async () => {
    const root = await translated('web-only', { only: ['fr'] });
    const native = (lockOf(root).languages['fr'] as LanguageRecord).verdict;
    expect(native).toEqual({ ...cell(CELLS.translator), value: 'native' });
    const run = (verdict: Verdict) =>
      translate(root, {
        client: fakeClient({ keep: KEEP, verdict: () => verdict }),
        cells: CELLS,
        retry: RETRY,
        only: ['fr'],
        keys: ['home.title', 'home.greeting'],
      });

    // Lower: "cannot" on two keys excludes no language, and no supported command would undo it.
    const lowered = await run({ value: 'cannot', reason: 'two keys read as a calque' });
    expect(lockOf(root).languages['fr']?.verdict).toEqual(native);
    expect(lowered.languages['fr']).toMatchObject({
      unrecorded: { value: 'cannot', reason: 'two keys read as a calque', kept: 'native' },
      retried: ['home.title', 'home.greeting'],
    });
    expect([lowered.languages['fr']?.verdict, lowered.languages['fr']?.over]).toEqual([
      undefined,
      undefined,
    ]);
    expect(runCheck(root).filter((problem) => problem.language === 'fr')).toEqual([]);

    // Higher: two keys judged "native" do not lift a catalog judged "usable".
    const file = path.join(root, LOCK_FILE);
    const lock = readLock(file);
    const usable = {
      ...cell(CELLS.translator),
      value: 'usable' as const,
      reason: 'stiff throughout',
    };
    lock.languages['fr'] = { ...(lock.languages['fr'] as LanguageRecord), verdict: usable };
    writeLock(file, lock);
    const raised = await run({ value: 'native' });
    expect(lockOf(root).languages['fr']?.verdict).toEqual(usable);
    expect(raised.languages['fr']?.unrecorded).toEqual({ value: 'native', kept: 'usable' });

    // The same verdict as on record: nothing to report.
    const same = await run({ value: 'usable', reason: 'two keys read stiffly' });
    expect(lockOf(root).languages['fr']?.verdict).toEqual(usable);
    expect([
      same.languages['fr']?.unrecorded,
      same.languages['fr']?.verdict,
      same.languages['fr']?.singleProvider,
    ]).toEqual([undefined, undefined, undefined]);

    // Reviewed on the translator's provider: the result says so of a batch of named keys alone too.
    const one = {
      translator: CELLS.translator,
      reviewer: CELLS.translator,
      singleProvider: true as const,
    };
    const single = await translate(root, {
      client: fakeClient({ keep: KEEP, verdict: () => ({ value: 'usable' }) }),
      cells: one,
      only: ['fr'],
      keys: ['home.title'],
    });
    expect(single.languages['fr']?.singleProvider).toBe(true);
  });

  it("named keys beside other work of the language: the batch gives the language's verdict, as any run's does", async () => {
    const root = await translated('web-only', { only: ['fr'] });
    translateWrite(root, 'fr', 'seo.home.title', undefined);
    const client = fakeClient({
      keep: KEEP,
      verdict: () => ({ value: 'usable', reason: 'two keys read stiffly' }),
    });
    const result = await translate(root, {
      client,
      cells: CELLS,
      only: ['fr'],
      keys: ['home.title'],
    });
    expect(asked(client.requests)).toEqual([
      'translate fr home.title,seo.home.title',
      'review fr home.title,seo.home.title',
    ]);
    expect(lockOf(root).languages['fr']).toMatchObject({
      keys: 5,
      failing: 0,
      verdict: { ...cell(CELLS.translator), value: 'usable', reason: 'two keys read stiffly' },
    });
    expect(result.languages['fr']).toMatchObject({
      verdict: { value: 'usable', reason: 'two keys read stiffly' },
    });
    expect(result.languages['fr']?.unrecorded).toBeUndefined();
  });

  it('naming a key with no value yet drops no verdict: a new language with every key named records the "cannot" a plain run records', async () => {
    const keys = ['home.title', 'home.greeting', 'library.count', 'legal.terms', 'seo.home.title'];
    const run = async (options: Partial<RunOptions>) => {
      const root = copyFixture('web-only');
      runSync(root);
      const client = fakeClient({
        keep: KEEP,
        verdict: () => ({ value: 'cannot', reason: 'no written standard' }),
      });
      const result = await translate(root, {
        client,
        cells: CELLS,
        retry: RETRY,
        only: ['fr'],
        ...options,
      });
      const check = lines(runCheck(root).filter((problem) => problem.language === 'fr'));
      const again = fakeClient({ keep: KEEP });
      await translate(root, { client: again, cells: CELLS, only: ['fr'] });
      return {
        asked: asked(client.requests),
        result: result.languages['fr'],
        verdict: lockOf(root).languages['fr']?.verdict,
        check,
        callsOfAPlainRunAfter: again.requests.length,
      };
    };
    const plain = await run({});
    expect(plain.verdict).toEqual({
      ...cell(FABLE),
      value: 'cannot',
      reason: 'no written standard',
    });
    expect(plain.result).toMatchObject({
      translated: 5,
      verdict: { value: 'cannot', reason: 'no written standard' },
      over: `a "cannot" verdict from ${RETRY_ROW} (claude fable): no written standard`,
    });
    expect(plain.check).toEqual([
      `i18n/fr.json: over the qualification threshold: a "cannot" verdict from ${RETRY_ROW} (claude fable): no written standard. | omit fr in .gco.spec.json, or reword the English it could not translate and run gco-i18n translate --redo fr.`,
    ]);
    expect(plain.callsOfAPlainRunAfter).toBe(0);
    expect(await run({ keys })).toEqual(plain);
  });

  it('naming a key whose English changed drops no verdict: the run records the "cannot" a plain run records after the same edit', async () => {
    const run = async (options: Partial<RunOptions>) => {
      const root = await translated('web-only', { only: ['fr'] });
      const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
      (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
      writeJson(root, 'i18n/en.json', en);
      const client = fakeClient({
        keep: KEEP,
        verdict: () => ({ value: 'cannot', reason: 'no register' }),
      });
      const result = await translate(root, { client, cells: CELLS, only: ['fr'], ...options });
      return {
        asked: asked(client.requests),
        result: result.languages['fr'],
        verdict: lockOf(root).languages['fr']?.verdict,
      };
    };
    const plain = await run({});
    expect(plain.asked).toEqual(['translate fr home.title', 'review fr home.title']);
    expect(plain.verdict).toEqual({
      ...cell(CELLS.translator),
      value: 'cannot',
      reason: 'no register',
    });
    expect(plain.result).toMatchObject({
      verdict: { value: 'cannot', reason: 'no register' },
      over: `a "cannot" verdict from ${DEFAULT_ROW} (claude opus): no register`,
    });
    expect(await run({ keys: ['home.title'] })).toEqual(plain);
  });

  it('a disputed key --retry-disputed plans is ordinary work when it is also named; named without it, its batch leaves the verdict', async () => {
    const run = async (options: Partial<RunOptions>) => {
      const root = await translated('web-only', { only: ['fr'] });
      const file = path.join(root, LOCK_FILE);
      const lock = readLock(file);
      const entry = lock.entries['fr']?.['legal.terms'] as {
        review: { result: string; reason?: string };
      };
      entry.review = { ...entry.review, result: 'disputed', reason: 'a calque' };
      writeLock(file, lock);
      const client = fakeClient({
        keep: KEEP,
        verdict: () => ({ value: 'usable', reason: 'stiff' }),
      });
      const result = await translate(root, {
        client,
        cells: CELLS,
        only: ['fr'],
        keys: ['legal.terms'],
        ...options,
      });
      expect(asked(client.requests)).toEqual(['translate fr legal.terms', 'review fr legal.terms']);
      return {
        result: result.languages['fr'],
        verdict: lockOf(root).languages['fr']?.verdict?.value,
      };
    };
    expect(await run({ retryDisputed: true })).toMatchObject({
      verdict: 'usable',
      result: { verdict: { value: 'usable', reason: 'stiff' } },
    });
    const named = await run({});
    expect(named).toMatchObject({
      verdict: 'native',
      result: { unrecorded: { value: 'usable', reason: 'stiff', kept: 'native' } },
    });
    expect(named.result?.verdict).toBeUndefined();
  });

  it('a batch of forced keys alone, after the batch holding ordinary work or before it, is reported and not recorded', async () => {
    // A budget of 1 puts each feature in a batch of its own: `home` first, `seo` last.
    for (const [ordinary, named] of [
      ['home.title', 'seo.home.title'],
      ['seo.home.title', 'home.title'],
    ] as const) {
      const root = await translated('web-only', { only: ['fr'] });
      translateWrite(root, 'fr', ordinary, undefined);
      const client = fakeClient({
        keep: KEEP,
        verdict: (request) =>
          request.items.every((item) => item.key === named)
            ? { value: 'cannot', reason: 'one named line' }
            : { value: 'usable', reason: 'stiff' },
      });
      const result = await translate(root, {
        client,
        cells: CELLS,
        only: ['fr'],
        keys: [named],
        budget: 1,
      });
      expect(asked(client.requests)).toEqual(
        ['home.title', 'seo.home.title'].flatMap((key) => [
          `translate fr ${key}`,
          `review fr ${key}`,
        ]),
      );
      expect(lockOf(root).languages['fr']?.verdict).toEqual({
        ...cell(CELLS.translator),
        value: 'usable',
        reason: 'stiff',
      });
      expect(result.languages['fr']).toMatchObject({
        verdict: { value: 'usable', reason: 'stiff' },
        unrecorded: { value: 'cannot', reason: 'one named line', kept: 'usable' },
      });
      expect(result.languages['fr']?.over).toBeUndefined();
      expect(runCheck(root).filter((problem) => problem.language === 'fr')).toEqual([]);
    }
  });

  it("the run's verdict is the lowest of its batches holding ordinary work, whichever way round two such batches are judged", async () => {
    const CANNOT: Verdict = { value: 'cannot', reason: 'no written standard' };
    const OVER = `i18n/fr.json: over the qualification threshold: a "cannot" verdict from ${DEFAULT_ROW} (claude opus): no written standard. | omit fr in .gco.spec.json, or reword the English it could not translate and run gco-i18n translate --redo fr.`;
    // A budget of 1 puts each feature in a batch of its own: `home` first, `seo` last.
    for (const [first, last] of [
      [CANNOT, { value: 'native' }],
      [{ value: 'native' }, CANNOT],
    ] as const) {
      const root = await translated('web-only', { only: ['fr'] });
      for (const key of ['home.title', 'seo.home.title'])
        translateWrite(root, 'fr', key, undefined);
      const client = fakeClient({
        keep: KEEP,
        verdict: (request) =>
          request.items.some((item) => item.key === 'home.title') ? first : last,
      });
      const result = await translate(root, { client, cells: CELLS, only: ['fr'], budget: 1 });
      expect(asked(client.requests)).toEqual(
        ['home.title', 'seo.home.title'].flatMap((key) => [
          `translate fr ${key}`,
          `review fr ${key}`,
        ]),
      );
      expect(lockOf(root).languages['fr']?.verdict).toEqual({
        ...cell(CELLS.translator),
        ...CANNOT,
      });
      expect(result.languages['fr']?.verdict).toEqual(CANNOT);
      expect(lines(runCheck(root)).filter((line) => line.startsWith('i18n/fr.json'))).toEqual([
        OVER,
      ]);
    }
  });

  it('of two batches of forced keys alone, the verdict reported as not recorded is the later one', async () => {
    const STIFF: Verdict = { value: 'usable', reason: 'stiff' };
    const CANNOT: Verdict = { value: 'cannot', reason: 'one named line' };
    for (const [first, last] of [
      [STIFF, CANNOT],
      [CANNOT, STIFF],
    ] as const) {
      const root = await translated('web-only', { only: ['fr'] });
      const client = fakeClient({
        keep: KEEP,
        verdict: (request) =>
          request.items.some((item) => item.key === 'home.title') ? first : last,
      });
      const result = await translate(root, {
        client,
        cells: CELLS,
        only: ['fr'],
        keys: ['home.title', 'seo.home.title'],
        budget: 1,
      });
      expect(asked(client.requests)).toEqual(
        ['home.title', 'seo.home.title'].flatMap((key) => [
          `translate fr ${key}`,
          `review fr ${key}`,
        ]),
      );
      expect(result.languages['fr']?.unrecorded).toEqual({ ...last, kept: 'native' });
      expect(result.languages['fr']?.verdict).toBeUndefined();
      expect(lockOf(root).languages['fr']?.verdict?.value).toBe('native');
    }
  });

  it('a named manual value whose English changed is ordinary work: the run records the verdict a plain run records after the same edit', async () => {
    const run = async (options: Partial<RunOptions>) => {
      const root = await translated('manual-entry', { only: ['fr'] });
      const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
      (en['home.greeting'] as { message: string }).message = 'Hello again, {name}!';
      writeJson(root, 'i18n/en.json', en);
      runSync(root);
      const client = fakeClient({
        keep: KEEP,
        verdict: () => ({ value: 'usable', reason: 'stiff' }),
      });
      const result = await translate(root, { client, cells: CELLS, only: ['fr'], ...options });
      expect(asked(client.requests)).toEqual([
        'translate fr home.greeting',
        'review fr home.greeting',
      ]);
      expect((client.requests[0] as TranslateRequest).items[0]).toMatchObject({
        reference: 'Bonjour, {name} !',
      });
      return {
        result: result.languages['fr'],
        kept: result.kept,
        verdict: lockOf(root).languages['fr']?.verdict,
      };
    };
    const plain = await run({});
    expect(plain.verdict).toEqual({ ...cell(CELLS.translator), value: 'usable', reason: 'stiff' });
    expect(plain.result).toMatchObject({
      translated: 1,
      verdict: { value: 'usable', reason: 'stiff' },
    });
    expect(plain.result?.unrecorded).toBeUndefined();
    expect(await run({ keys: ['home.greeting'] })).toEqual(plain);
  });

  it('a batch of named keys alone still counts its disputed keys: over the threshold on their share, with the verdict as it was', async () => {
    const root = await translated('web-only', { only: ['fr'] });
    const keys = ['home.title', 'home.greeting', 'library.count', 'legal.terms', 'seo.home.title'];
    const client = fakeClient({
      keep: KEEP,
      review: (item) => ({
        key: item.key,
        result: 'corrected' as const,
        message: item.translation,
        reason: 'a calque',
      }),
    });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'], keys });
    expect(lockOf(root).languages['fr']).toMatchObject({
      keys: 5,
      failing: 5,
      disputed: { count: 5 },
      verdict: { value: 'native' },
    });
    expect(result.languages['fr']?.over).toBe(
      `5 failing keys: 5 of 5 keys disputed on ${DEFAULT_ROW} (codex gpt-6.1-sol)`,
    );
    expect(result.languages['fr']?.unrecorded).toBeUndefined();
  });

  it('names what it left alone: a manual value per language, a "cannot" language, and a run that covers no model language', async () => {
    const manual = copyFixture('manual-entry');
    runSync(manual);
    await translate(manual, { client: fakeClient({ keep: KEEP }), cells: CELLS });
    const kept = fakeClient({ keep: KEEP });
    const first = await translate(manual, { client: kept, cells: CELLS, keys: ['home.greeting'] });
    expect(asked(kept.requests)).toEqual(['translate ru home.greeting', 'review ru home.greeting']);
    expect(first.kept).toEqual({ fr: ['home.greeting'] });
    expect(readJson<Record<string, unknown>>(manual, 'i18n/fr.json')['home.greeting']).toEqual({
      message: 'Bonjour, {name} !',
      manual: true,
    });

    const root = await translated();
    cannot(root, 'ru');
    const skipping = fakeClient({ keep: KEEP });
    const second = await translate(root, { client: skipping, cells: CELLS, keys: ['home.title'] });
    expect(asked(skipping.requests)).toEqual(['translate fr home.title', 'review fr home.title']);
    expect(second.unretried).toEqual(['ru']);
    expect(lockOf(root).languages['ru']?.verdict?.value).toBe('cannot');
    expect([second.kept, second.unforced]).toEqual([undefined, undefined]);

    const derived = fakeClient({ keep: KEEP });
    const third = await translate(root, {
      client: derived,
      cells: CELLS,
      only: ['en-XA', 'ar-XB'],
      keys: ['home.title'],
    });
    expect(derived.requests).toEqual([]);
    expect(third.unforced).toEqual(['en-XA', 'ar-XB']);
    // Without --keys the same run reports nothing of the kind.
    expect(
      (await translate(root, { client: derived, cells: CELLS, only: ['en-XA', 'ar-XB'] })).unforced,
    ).toBeUndefined();
  });

  it('refuses a key English does not have, and a translate: false key, with no call and no file changed', async () => {
    const root = await translated();
    const lock = read(root, LOCK_FILE);
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, {
      client,
      cells: CELLS,
      keys: ['home.title', 'nope.key', 'brand.name'],
    });
    expect(result.problems.map((p) => p.key)).toEqual(['nope.key', 'brand.name']);
    expect([client.requests, result.written, result.calls]).toEqual([[], [], 0]);
    expect(read(root, LOCK_FILE)).toBe(lock);
  });
});
