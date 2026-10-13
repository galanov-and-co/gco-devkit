import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Entry, LanguageRecord } from '../../src/lock/format.js';
import { readLock, writeLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import { fakeClient } from '../../src/translate/client.js';
import type { Request, ReviewItem, Verdict } from '../../src/translate/client.js';
import { languageRecord, lower, verdictAfter } from '../../src/translate/qualify.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, lines, readJson, runCheck, runSync, writeJson } from '../helpers.js';
import { CELLS, fakeLid, KEEP, OPUS, SOL } from './prompts.js';
import { DEFAULT_ROW, RETRY_ROW } from '../../src/translate/route.js';

const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));
const cell = (c: typeof OPUS) => ({ row: c.row, provider: c.provider, model: c.model });
const FABLE = { row: RETRY_ROW, provider: 'claude', model: 'fable' };

function synced(fixture: string): string {
  const root = copyFixture(fixture);
  runSync(root);
  return root;
}

function entry(
  fields: {
    disputed?: boolean;
    lid?: boolean;
    translator?: typeof FABLE;
    kind?: Entry['kind'];
  } = {},
): Entry {
  return {
    source: 's',
    value: 'v',
    kind: fields.kind ?? 'model',
    translator: fields.translator ?? cell(OPUS),
    review: { ...cell(SOL), result: fields.disputed === true ? 'disputed' : 'pass' },
    ...(fields.lid === true ? { lid: 'failed' } : {}),
  };
}

/** A reviewer that corrects `keys` to their own text every round, so each ends disputed. */
const disputing = (keys: (key: string) => boolean) => (item: ReviewItem) =>
  keys(item.key)
    ? {
        key: item.key,
        result: 'corrected' as const,
        message: item.translation,
        reason: 'reads as a calque',
      }
    : { key: item.key, result: 'pass' as const };

describe('qualification signals (PD-15)', () => {
  it('counts model keys only; a key failing both signals counts once', () => {
    const record = languageRecord(
      'gn',
      {
        a: entry({ disputed: true, lid: true }),
        b: entry({ lid: true }),
        c: entry(),
        d: entry({ kind: 'manual' }),
        e: entry({ kind: 'copy' }),
      },
      undefined,
    );
    expect(record).toEqual({
      keys: 3,
      failing: 2,
      lid: { ...cell(OPUS), failed: 2 },
      disputed: { ...cell(SOL), count: 1 },
    });
  });

  it('language-ID is a signal only on the languages it labels', () => {
    expect(languageRecord('fr', { a: entry() }, undefined)).toEqual({
      keys: 1,
      failing: 0,
      disputed: { ...cell(SOL), count: 0 },
    });
  });

  it('each signal names the cell behind most of its failing keys, the translator for language-ID', () => {
    const record = languageRecord(
      'gn',
      {
        a: entry({ lid: true, translator: FABLE }),
        b: entry({ lid: true, translator: FABLE }),
        c: entry({ lid: true }),
        d: entry(),
        e: entry(),
      },
      undefined,
    );
    expect(record.lid).toEqual({ ...FABLE, failed: 3 });
  });

  it('the lower verdict wins; on a tie the earlier', () => {
    const native: Verdict = { value: 'native' };
    const usable: Verdict = { value: 'usable', reason: 'stiff' };
    const cannot: Verdict = { value: 'cannot' };
    expect(lower(native, usable)).toBe(usable);
    expect(lower(cannot, usable)).toBe(cannot);
    expect(lower(usable, { value: 'usable' })).toBe(usable);
    expect(lower(undefined, native)).toBe(native);
    // An unread answer never yields to a readable one of the same value: the fail-closed "usable" is kept on a tie.
    const unread: Verdict = { value: 'usable', reason: 'no verdict in the answer' };
    expect(lower(usable, unread)).toBe(unread);
    expect(lower(unread, usable)).toBe(unread);
    expect(lower(cannot, unread)).toBe(cannot);
    expect(lower(unread, { ...unread })).toBe(unread);
  });

  it("the verdict on record after a run: the run's when it judged the whole language, else the lower of the one before and the run's", () => {
    const NONE = '-';
    const values = [NONE, 'native', 'usable', 'cannot'] as const;
    const recorded = (value: (typeof values)[number]) =>
      value === NONE ? undefined : { ...cell(SOL), value };
    // Rows: the verdict on record before the run; columns: the run's verdict (none: no batch of the run gave one, as
    // a run of `--keys`-only batches or one that made no call).
    const partial = [
      '- native usable cannot',
      'native native usable cannot',
      'usable usable usable cannot',
      'cannot cannot cannot cannot',
    ];
    const whole = [
      '- native usable cannot',
      'native native usable cannot',
      'usable native usable cannot',
      'cannot native usable cannot',
    ];
    for (const [table, isWhole] of [
      [partial, false],
      [whole, true],
    ] as const) {
      values.forEach((before, row) => {
        const expected = (table[row] as string).split(' ');
        values.forEach((run, column) => {
          const after = verdictAfter(recorded(before), recorded(run), isWhole);
          expect(
            after?.value ?? NONE,
            `${isWhole ? 'whole' : 'partial'}: ${before} then ${run}`,
          ).toBe(expected[column]);
        });
      });
    }
    // On a tie a partial run keeps the verdict on record, with its cell and reason; a whole run's replaces it.
    const before = { ...cell(OPUS), value: 'cannot' as const, reason: 'no written standard' };
    const run = { ...cell(SOL), value: 'cannot' as const, reason: 'no register' };
    expect(verdictAfter(before, run, false)).toBe(before);
    expect(verdictAfter(before, run, true)).toBe(run);
    // A partial run's unread "usable" takes the place of a readable "usable" on record: the value stays.
    const stiff = { ...cell(OPUS), value: 'usable' as const, reason: 'stiff' };
    const silent = { ...cell(SOL), value: 'usable' as const, reason: 'no verdict in the answer' };
    expect(verdictAfter(stiff, silent, false)).toBe(silent);
    expect(verdictAfter(silent, stiff, false)).toBe(silent);
  });
});

describe('qualification in a run: the lockfile record, the result and check share the threshold', () => {
  it('a clean run records its keys, no failures and the verdict with the cell that gave it', async () => {
    const root = synced('web-only');
    const client = fakeClient({
      keep: KEEP,
      verdict: (r) =>
        r.kind === 'review' ? { value: 'usable', reason: 'stiff' } : { value: 'native' },
    });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(lockOf(root).languages['fr']).toEqual({
      keys: 5,
      failing: 0,
      disputed: { ...cell(SOL), count: 0 },
      verdict: { ...cell(SOL), value: 'usable', reason: 'stiff' },
    });
    expect(result.languages['fr']?.over).toBeUndefined();
  });

  it('5 of 5 keys disputed is over the threshold: the result says so and check fails naming the reviewer cell', async () => {
    const root = synced('web-only');
    const result = await translate(root, {
      client: fakeClient({ keep: KEEP, review: disputing(() => true) }),
      cells: CELLS,
      only: ['fr'],
    });
    const over = `5 failing keys: 5 of 5 keys disputed on ${DEFAULT_ROW} (codex gpt-6.1-sol)`;
    expect(result.languages['fr']?.over).toBe(over);
    expect(lines(runCheck(root))).toContain(
      `i18n/fr.json: over the qualification threshold: ${over}. | translate its disputed keys again (gco-i18n translate --only fr --retry-disputed), or omit fr in .gco.spec.json.`,
    );
  });

  it('4 disputed keys are under it: at least 5 failing keys are needed', async () => {
    const root = synced('web-only');
    const result = await translate(root, {
      client: fakeClient({ keep: KEEP, review: disputing((k) => k !== 'home.title') }),
      cells: CELLS,
      only: ['fr'],
    });
    expect(lockOf(root).languages['fr']).toMatchObject({ keys: 5, failing: 4 });
    expect(result.languages['fr']?.over).toBeUndefined();
    expect(lines(runCheck(root)).filter((l) => l.includes('qualification'))).toEqual([]);
  });

  it('a "cannot" verdict is over the threshold with no failing key', async () => {
    const root = synced('web-only');
    const client = fakeClient({
      keep: KEEP,
      verdict: (r) =>
        r.kind === 'translate'
          ? { value: 'cannot', reason: 'no written standard' }
          : { value: 'native' },
    });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(result.languages['fr']?.over).toBe(
      `a "cannot" verdict from ${DEFAULT_ROW} (claude opus): no written standard`,
    );
  });

  it('a first batch refused whole records its verdict: a language never translated is over the threshold on "cannot"', async () => {
    const root = synced('web-only');
    const client = fakeClient({
      keep: KEEP,
      translate: () => ({ message: 'Bonjour, {nom} !' }),
      verdict: (r) =>
        r.kind === 'translate'
          ? { value: 'cannot', reason: 'no written standard' }
          : { value: 'native' },
    });
    const spend = { goAhead: 'g1', maxCalls: 3, maxOutputTokens: 1_000_000 };
    const result = await translate(root, { client, cells: CELLS, only: ['fr'], budget: 30, spend });
    const over = `a "cannot" verdict from ${DEFAULT_ROW} (claude opus): no written standard`;
    expect(result.aborted).toMatch(/3 of 3 calls/);
    expect(result.languages['fr']).toMatchObject({
      translated: 0,
      verdict: { value: 'cannot' },
      over,
    });
    expect(lockOf(root).languages['fr']).toEqual({
      keys: 0,
      failing: 0,
      verdict: { ...cell(OPUS), value: 'cannot', reason: 'no written standard' },
    });
    expect(lines(runCheck(root))).toContain(
      `i18n/fr.json: over the qualification threshold: ${over}. | omit fr in .gco.spec.json, or reword the English it could not translate and run gco-i18n translate --redo fr.`,
    );
  });

  it('a run that translates part of the language may lower its verdict, never raise it: one changed key leaves "cannot" (gco-devkit#784)', async () => {
    const root = synced('web-only');
    await translate(root, {
      client: fakeClient({
        keep: KEEP,
        verdict: () => ({ value: 'cannot', reason: 'no written standard' }),
      }),
      cells: CELLS,
      only: ['fr'],
    });
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(client.requests.map((r) => `${r.kind} ${r.items.map((i) => i.key).join()}`)).toEqual([
      'translate home.title',
      'review home.title',
    ]);
    const over = `a "cannot" verdict from ${DEFAULT_ROW} (claude opus): no written standard`;
    expect(result.languages['fr']).toMatchObject({
      verdict: { value: 'native' },
      recorded: { value: 'cannot', reason: 'no written standard' },
      over,
    });
    expect(lockOf(root).languages['fr']?.verdict).toEqual({
      ...cell(OPUS),
      value: 'cannot',
      reason: 'no written standard',
    });
    expect(lines(runCheck(root)).filter((l) => l.startsWith('i18n/fr.json'))).toEqual([
      `i18n/fr.json: over the qualification threshold: ${over}. | omit fr in .gco.spec.json, or reword the English it could not translate and run gco-i18n translate --redo fr.`,
    ]);
    // A part of the language may lower the verdict: a later changed key judged "usable" takes "native" down.
    const whole = copyFixture('web-only');
    runSync(whole);
    await translate(whole, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
    const changed = readJson<Record<string, { message: string }>>(whole, 'i18n/en.json');
    (changed['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(whole, 'i18n/en.json', changed);
    runSync(whole);
    const lowered = await translate(whole, {
      client: fakeClient({ keep: KEEP, verdict: () => ({ value: 'usable', reason: 'stiff' }) }),
      cells: CELLS,
      only: ['fr'],
    });
    expect(lockOf(whole).languages['fr']?.verdict).toEqual({
      ...cell(OPUS),
      value: 'usable',
      reason: 'stiff',
    });
    expect(lowered.languages['fr']?.recorded).toBeUndefined();
  });

  it('a run\'s verdict is the lowest of its batches\': "cannot" in the first of two batches is recorded', async () => {
    const root = synced('web-only');
    const first = (r: Request): boolean => r.items.some((i) => i.key === 'home.title');
    const client = fakeClient({
      keep: KEEP,
      verdict: (r) =>
        first(r) ? { value: 'cannot', reason: 'no written standard' } : { value: 'native' },
    });
    // A budget of 60 output tokens makes two batches of fr's five keys: home and library, then legal and seo.
    const result = await translate(root, { client, cells: CELLS, only: ['fr'], budget: 60 });
    expect(
      client.requests
        .filter((r) => r.kind === 'translate')
        .map((r) => r.items.map((i) => i.key).join()),
    ).toEqual(['home.title,home.greeting,library.count', 'legal.terms,seo.home.title']);
    expect(result.languages['fr']).toMatchObject({
      verdict: { value: 'cannot', reason: 'no written standard' },
      over: expect.stringContaining('"cannot"'),
    });
    expect(lockOf(root).languages['fr']?.verdict).toEqual({
      ...cell(OPUS),
      value: 'cannot',
      reason: 'no written standard',
    });
  });

  it('--redo translates every model key of the language: its verdict replaces "cannot", and check passes', async () => {
    const root = synced('web-only');
    const refused = (r: Request) =>
      r.language === 'fr'
        ? { value: 'cannot' as const, reason: 'no written standard' }
        : { value: 'native' as const };
    await translate(root, { client: fakeClient({ keep: KEEP, verdict: refused }), cells: CELLS });
    const over = `a "cannot" verdict from ${DEFAULT_ROW} (claude opus): no written standard`;
    const fix =
      'omit fr in .gco.spec.json, or reword the English it could not translate and run gco-i18n translate --redo fr.';
    expect(lines(runCheck(root))).toEqual([
      `i18n/fr.json: over the qualification threshold: ${over}. | ${fix}`,
    ]);
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, redo: ['fr'] });
    const keys = 'home.title,home.greeting,library.count,legal.terms,seo.home.title';
    expect(
      client.requests.map((r) => `${r.kind} ${r.language} ${r.items.map((i) => i.key).join()}`),
    ).toEqual([`translate fr ${keys}`, `review fr ${keys}`]);
    expect(result.languages['fr']).toMatchObject({ verdict: { value: 'native' } });
    expect(result.languages['fr']?.recorded).toBeUndefined();
    expect(result.languages['fr']?.over).toBeUndefined();
    expect(lockOf(root).languages['fr']?.verdict).toEqual({ ...cell(OPUS), value: 'native' });
    expect(lines(runCheck(root))).toEqual([]);
  });

  it('a --redo run a cap stops before its last batch judged part of the language: "cannot" stays on record', async () => {
    const root = synced('web-only');
    const refused = (r: Request) =>
      r.language === 'fr'
        ? { value: 'cannot' as const, reason: 'no written standard' }
        : { value: 'native' as const };
    await translate(root, { client: fakeClient({ keep: KEEP, verdict: refused }), cells: CELLS });
    const client = fakeClient({ keep: KEEP });
    // Two batches at a budget of 60; a cap of 2 calls translates and reviews the first and stops before the second.
    const spend = { goAhead: 'g1', maxCalls: 2, maxOutputTokens: 1_000_000 };
    const result = await translate(root, { client, cells: CELLS, redo: ['fr'], budget: 60, spend });
    expect(result.aborted).toMatch(/2 of 2 calls/);
    expect(client.requests.map((r) => `${r.kind} ${r.items.map((i) => i.key).join()}`)).toEqual([
      'translate home.title,home.greeting,library.count',
      'review home.title,home.greeting,library.count',
    ]);
    expect(result.languages['fr']).toMatchObject({
      verdict: { value: 'native' },
      recorded: { value: 'cannot', reason: 'no written standard' },
    });
    expect(lockOf(root).languages['fr']?.verdict).toEqual({
      ...cell(OPUS),
      value: 'cannot',
      reason: 'no written standard',
    });
  });

  const unreadable = (): Verdict => ({ value: 'unreadable' }) as unknown as Verdict;
  const unjudged: [string, Parameters<typeof fakeClient>[0]][] = [
    ['no translation returned', { keep: KEEP, translate: () => undefined }],
    [
      'every value invalid',
      {
        keep: KEEP,
        translate: () => ({ message: '' }),
        review: (item) => ({ key: item.key, result: 'pass' }),
      },
    ],
    [
      'no translation and no readable verdict',
      { keep: KEEP, translate: () => undefined, review: () => undefined, verdict: unreadable },
    ],
    ['every value written, no readable verdict', { keep: KEEP, verdict: unreadable }],
    // An unread answer never yields to a readable one of the same value, whichever came first.
    [
      'the translator\'s readable "usable" ties with the reviewer\'s unread one',
      {
        keep: KEEP,
        verdict: (r) =>
          r.kind === 'translate' ? { value: 'usable', reason: 'stiff' } : unreadable(),
      },
    ],
    [
      'the reviewer\'s readable "usable" ties with the translator\'s unread one',
      {
        keep: KEEP,
        verdict: (r) =>
          r.kind === 'translate' ? unreadable() : { value: 'usable', reason: 'stiff' },
      },
    ],
    [
      'the translator\'s readable "native" is above the reviewer\'s unread one',
      { keep: KEEP, verdict: (r) => (r.kind === 'translate' ? { value: 'native' } : unreadable()) },
    ],
    [
      'the reviewer\'s readable "native" is above the translator\'s unread one',
      { keep: KEEP, verdict: (r) => (r.kind === 'translate' ? unreadable() : { value: 'native' }) },
    ],
  ];
  for (const [name, script] of unjudged) {
    it(`a --redo run judged part of the language when ${name}: "cannot" stays and check stays red`, async () => {
      const root = synced('web-only');
      const refused = (r: Request) =>
        r.language === 'fr'
          ? { value: 'cannot' as const, reason: 'no written standard' }
          : { value: 'native' as const };
      await translate(root, { client: fakeClient({ keep: KEEP, verdict: refused }), cells: CELLS });
      const result = await translate(root, {
        client: fakeClient(script),
        cells: CELLS,
        redo: ['fr'],
      });
      const over = `a "cannot" verdict from ${DEFAULT_ROW} (claude opus): no written standard`;
      const fix =
        'omit fr in .gco.spec.json, or reword the English it could not translate and run gco-i18n translate --redo fr.';
      expect(result.languages['fr']?.recorded).toEqual({
        value: 'cannot',
        reason: 'no written standard',
      });
      expect(lockOf(root).languages['fr']?.verdict).toEqual({
        ...cell(OPUS),
        value: 'cannot',
        reason: 'no written standard',
      });
      expect(lines(runCheck(root)).filter((l) => l.startsWith('i18n/fr.json'))).toEqual([
        `i18n/fr.json: over the qualification threshold: ${over}. | ${fix}`,
      ]);
    });
  }

  it('a --redo run whose readable "cannot" sits beside an unread answer judged the whole language: its "cannot" is recorded', async () => {
    const root = synced('web-only');
    const refused = (r: Request) =>
      r.language === 'fr'
        ? { value: 'cannot' as const, reason: 'no written standard' }
        : { value: 'native' as const };
    await translate(root, { client: fakeClient({ keep: KEEP, verdict: refused }), cells: CELLS });
    await translate(root, {
      client: fakeClient({
        keep: KEEP,
        verdict: (r) =>
          r.kind === 'translate' ? { value: 'cannot', reason: 'no register' } : unreadable(),
      }),
      cells: CELLS,
      redo: ['fr'],
    });
    expect(lockOf(root).languages['fr']?.verdict).toEqual({
      ...cell(OPUS),
      value: 'cannot',
      reason: 'no register',
    });
    const fix =
      'omit fr in .gco.spec.json, or reword the English it could not translate and run gco-i18n translate --redo fr.';
    expect(lines(runCheck(root)).filter((l) => l.startsWith('i18n/fr.json'))).toEqual([
      `i18n/fr.json: over the qualification threshold: a "cannot" verdict from ${DEFAULT_ROW} (claude opus): no register. | ${fix}`,
    ]);
  });

  it('a readable "usable" tied with an unread one records the unread one on a language with no verdict on record', async () => {
    const root = synced('web-only');
    await translate(root, {
      client: fakeClient({
        keep: KEEP,
        verdict: (r) =>
          r.kind === 'translate' ? { value: 'usable', reason: 'stiff' } : unreadable(),
      }),
      cells: CELLS,
      only: ['fr'],
    });
    expect(lockOf(root).languages['fr']?.verdict).toEqual({
      ...cell(SOL),
      value: 'usable',
      reason: 'no verdict in the answer',
    });
  });

  it('a run\'s verdict over a readable "usable" batch and an unread one is the unread one: a first run records it', async () => {
    const root = synced('web-only');
    let first: Set<string> | undefined;
    // Batch 1 answers readable "usable" verdicts; batch 2's translator a readable "usable" and its reviewer none readable.
    const verdict = (r: Request): Verdict => {
      if (first === undefined && r.kind === 'translate') first = new Set(r.items.map((i) => i.key));
      if (first?.has(r.items[0]?.key ?? '') === true)
        return { value: 'usable', reason: r.kind === 'translate' ? 'stiff' : 'flat' };
      return r.kind === 'translate' ? { value: 'usable', reason: 'stiff' } : unreadable();
    };
    const client = fakeClient({ keep: KEEP, verdict });
    await translate(root, { client, cells: CELLS, only: ['fr'], budget: 60 });
    expect(client.requests.filter((r) => r.kind === 'translate')).toHaveLength(2);
    expect(lockOf(root).languages['fr']?.verdict).toEqual({
      ...cell(SOL),
      value: 'usable',
      reason: 'no verdict in the answer',
    });
  });

  it('the fail-closed verdict of an unreadable answer is recorded on a language with no verdict on record', async () => {
    const root = synced('web-only');
    await translate(root, {
      client: fakeClient({ keep: KEEP, verdict: unreadable }),
      cells: CELLS,
      only: ['fr'],
    });
    expect(lockOf(root).languages['fr']?.verdict).toEqual({
      ...cell(OPUS),
      value: 'usable',
      reason: 'no verdict in the answer',
    });
  });

  it('a run that makes no call for a language keeps its verdict and recounts its keys when English drops one', async () => {
    const root = synced('web-only');
    await translate(root, {
      client: fakeClient({ keep: KEEP, verdict: () => ({ value: 'usable' }) }),
      cells: CELLS,
      only: ['fr'],
    });
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    delete en['seo.home.title'];
    writeJson(root, 'i18n/en.json', en);
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS, only: ['fr'] });
    expect(client.requests).toEqual([]);
    expect(lockOf(root).languages['fr']).toMatchObject({
      keys: 4,
      verdict: { ...cell(OPUS), value: 'usable' },
    });
  });

  it('a later run keeps a field of the record it does not know, and counts the disputed keys again from the entries', async () => {
    const root = synced('web-only');
    const review = disputing((key) => key.startsWith('home.'));
    await translate(root, {
      client: fakeClient({ keep: KEEP, review }),
      cells: CELLS,
      only: ['fr'],
    });
    const lock = lockOf(root);
    expect(lock.languages['fr']).toMatchObject({ keys: 5, failing: 2, disputed: { count: 2 } });
    lock.languages['fr'] = { ...(lock.languages['fr'] as LanguageRecord), since: '9.0.0' };
    writeLock(path.join(root, LOCK_FILE), lock);
    const run = await translate(root, {
      client: fakeClient({ keep: KEEP }),
      cells: CELLS,
      only: ['fr'],
      retryDisputed: true,
    });
    expect(run.languages['fr']?.unchanged).toEqual(['home.title', 'home.greeting']);
    expect(lockOf(root).languages['fr']).toMatchObject({
      keys: 5,
      failing: 0,
      disputed: { count: 0 },
      since: '9.0.0',
    });
  });

  it('a language language-ID does not label keeps no lid block of the record before, and check prints no threshold line from it', async () => {
    const root = synced('web-only');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
    // Failures and a `lid` block on a language language-ID does not label: a registry change, or a hand edit.
    const lock = lockOf(root);
    const entries = lock.entries['fr'] ?? {};
    for (const [key, held] of Object.entries(entries))
      if (held.kind === 'model') entries[key] = { ...held, lid: 'failed' };
    lock.languages['fr'] = {
      ...(lock.languages['fr'] as LanguageRecord),
      failing: 5,
      lid: { ...cell(OPUS), failed: 5 },
    };
    writeLock(path.join(root, LOCK_FILE), lock);
    const threshold = (): string[] =>
      lines(runCheck(root)).filter((line) => line.includes('over the qualification threshold'));
    expect(threshold()).toEqual([expect.stringContaining('5 of 5 keys fail language-ID')]);
    const en = readJson<Record<string, { message: string; context?: string }>>(
      root,
      'i18n/en.json',
    );
    en['home.subtitle'] = { message: 'Stories for tonight', context: 'Line under the heading.' };
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
    const record = lockOf(root).languages['fr'] as LanguageRecord;
    expect(record).toMatchObject({ keys: 6, failing: 5 });
    expect(record.lid).toBeUndefined();
    expect(threshold()).toEqual([]);
  });

  it('a record keeps no disputed block of the record before where no model entry left has a review', async () => {
    const root = synced('web-only');
    await translate(root, {
      client: fakeClient({ keep: KEEP, review: disputing(() => true) }),
      cells: CELLS,
      only: ['fr'],
    });
    expect(lockOf(root).languages['fr']).toMatchObject({
      keys: 5,
      failing: 5,
      disputed: { count: 5 },
    });
    const en = readJson<Record<string, { message: string; translate?: boolean }>>(
      root,
      'i18n/en.json',
    );
    for (const value of Object.values(en))
      if (value.translate !== false) value.message = `${value.message} again`;
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    // No review round: each key is written again with a translator and no review.
    await translate(root, {
      client: fakeClient({ keep: KEEP }),
      cells: CELLS,
      only: ['fr'],
      rounds: 0,
    });
    const record = lockOf(root).languages['fr'] as LanguageRecord;
    expect(record).toMatchObject({ keys: 5, failing: 0 });
    expect(record.disputed).toBeUndefined();
  });

  it('keys still mislabelled after the language-ID retry count, on the translator cell', async () => {
    const root = synced('tier3');
    const result = await translate(root, {
      client: fakeClient({ keep: KEEP }),
      cells: CELLS,
      only: ['gn'],
      lid: fakeLid('gn', () => 'grn_Latn'),
    });
    const failed = result.languages['gn']?.lid.length ?? 0;
    expect(failed).toBeGreaterThan(0);
    expect(lockOf(root).languages['gn']).toMatchObject({
      failing: failed,
      lid: { ...cell(OPUS), failed },
    });
  });
});
