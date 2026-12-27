import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { readLock, writeLock } from '../../src/lock/format.js';
import { LOCK_FILE, SPEC_FILE } from '../../src/product.js';
import { fakeClient, fakeTranslation } from '../../src/translate/client.js';
import type { Item, Request, TranslateRequest, Verdict } from '../../src/translate/client.js';
import { acceptedLabels, acceptedOf, correctiveNote, fails, isShort, labelled, mislabelled, PASSAGE, passageOf, passages, readText, SENTENCE } from '../../src/translate/lid/index.js';
import { downloadCommand, lidProblems, MODEL, MODEL_ENV, modelPath } from '../../src/translate/lid/model.js';
import { DEFAULT_ROW, RETRY_ROW } from '../../src/translate/route.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, lines, read, readJson, runCheck, runSync, write, writeJson } from '../helpers.js';
import { CELLS, fakeLid, KEEP, OPUS, RETRY } from './prompts.js';

const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));
const summary = (requests: readonly { kind: string; language: string; items: readonly { key: string }[] }[]) =>
  requests.map((r) => `${r.kind} ${r.language} ${r.items.map((i) => i.key).join()}`);

function synced(fixture: string): string {
  const root = copyFixture(fixture);
  runSync(root);
  return root;
}

const failedKeys = (root: string): string[] =>
  Object.entries(lockOf(root).entries['gn'] ?? {})
    .filter(([, entry]) => entry['lid'] === 'failed')
    .map(([key]) => key)
    .sort();

const SHORT_KEYS = ['home.greeting', 'home.title', 'legal.terms', 'library.count', 'seo.home.title'];

/** The tier3 fixture with every value under 30 code points without the keep terms: one batch, one short passage. Synced. */
function tier3Short(): string {
  const root = copyFixture('tier3');
  const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
  en['legal.terms'] = { ...en['legal.terms']!, message: 'Read the <link>terms</link> first.' };
  en['seo.home.title'] = { ...en['seo.home.title']!, message: 'Stories for every night' };
  writeJson(root, 'i18n/en.json', en);
  runSync(root);
  return root;
}

describe('language-ID: passages', () => {
  it('pools values in order into passages of at least 60 code points; a short remainder joins the last', () => {
    const values = ['a'.repeat(30), 'b'.repeat(29), 'c'.repeat(10), 'd'.repeat(70), 'e'.repeat(5)].map((text, i) => ({ key: `k${i}`, text }));
    expect(passages(values).map((p) => p.keys)).toEqual([['k0', 'k1'], ['k2', 'k3', 'k4']]);
    for (const passage of passages(values)) expect([...passage.text].length).toBeGreaterThanOrEqual(PASSAGE);
  });

  it('counts code points, collapses whitespace and skips empty values', () => {
    expect(passages([{ key: 'a', text: 'ñ'.repeat(59) }])).toEqual([]);
    expect(passages([{ key: 'a', text: '  x \n y  ' }, { key: 'b', text: ' ' }, { key: 'c', text: 'z'.repeat(60) }])).toEqual([
      { keys: ['a', 'c'], text: `x y ${'z'.repeat(60)}`, short: false },
    ]);
  });

  it('under 60 code points in all makes no passage', () => {
    expect(passages([{ key: 'a', text: 'Hola' }, { key: 'b', text: 'mundo' }])).toEqual([]);
  });

  it('reads a value without the keep terms, longest term first, its whitespace collapsed', () => {
    // Longest term first, so "GitHub" never splits "GitHub Actions".
    expect(readText('Jokku GitHub e Oracle Cloud ngam waawa gollinde golle GitHub Actions maa.', ['GitHub', 'GitHub Actions', 'Oracle Cloud'])).toBe(
      'Jokku e ngam waawa gollinde golle maa.',
    );
    expect(readText('Kojome 50 000 GitHub Actions mehre', ['GitHub Actions'])).toBe('Kojome 50 000 mehre');
    expect(readText('  Nightale ', ['Nightale'])).toBe('');
  });

  it('a value is short under 30 code points, counted in code points outside the BMP too', () => {
    expect(SENTENCE).toBe(30);
    // Adlam, the script of Fula: each letter is one code point and two UTF-16 units.
    const adlam = (n: number) => '𞤀'.repeat(n);
    expect('𞤀'.length).toBe(2);
    expect([29, 30, 31].map((n) => isShort(adlam(n)))).toEqual([true, false, false]);
    expect([29, 30, 31].map((n) => passageOf([{ key: 'a', text: adlam(n) }]).short)).toEqual([true, false, false]);
    expect([29, 30, 31].map((n) => isShort('x'.repeat(n)))).toEqual([true, false, false]);
  });

  it('a passage pooled only from short values fails only when read as English; ff accepts Adamawa Fulfulde (fub_Latn)', async () => {
    // A product's ff site-shell strings, every one under 30 code points, which GlotLID read as fub_Latn (Adamawa Fulfulde).
    const shell = ['Seŋ', 'Seŋ konte walla fedde', 'Ɗereeji', 'Lesre', 'Suturo', 'Naat', 'Yaltu', 'Sarɗiiji'];
    const pooled = passages(shell.map((text, i) => ({ key: `web.shell.${i}`, text })));
    expect(pooled.map((p) => p.short)).toEqual([true]);
    // A close sibling's or a neighbour's label passes: GlotLID's label on a few words is often a sibling's.
    for (const label of ['fuv_Latn', 'fub_Latn', 'wol_Latn', 'wal_Latn', 'sme_Latn']) expect(await mislabelled(fakeLid('ff', () => label), 'ff', pooled)).toEqual([]);
    // Untranslated English fails, whatever its script label.
    for (const label of ['eng_Latn', 'eng_Dsrt']) expect(await mislabelled(fakeLid('ff', () => label), 'ff', pooled)).toEqual([{ passage: pooled[0], label }]);
  });

  it('a passage holding any value of 30 code points or more keeps the normal rule', async () => {
    const long = 'Jokkondir konte maa e fedde maa ngam waawde huutoraade jaaɓnirgal ngal.';
    const pooled = passages([{ key: 'a', text: 'Seŋ' }, { key: 'b', text: long }]);
    expect(pooled.map((p) => [p.keys, p.short])).toEqual([[['a', 'b'], false]]);
    expect(await mislabelled(fakeLid('ff', () => 'fuv_Latn'), 'ff', pooled)).toEqual([]);
    for (const label of ['wol_Latn', 'eng_Latn']) expect(await mislabelled(fakeLid('ff', () => label), 'ff', pooled)).toEqual([{ passage: pooled[0], label }]);
    // An accepted label never fails, short or not; English accepted for a language would pass.
    expect(fails({ keys: ['a'], text: 'x', short: true }, 'eng_Latn', ['eng_Latn'])).toBe(false);
  });

  it('a value long enough to read in another language still fails, kept terms or not', async () => {
    const wrong = 'Connect your account or your organisation to GitHub before you deploy the runners.';
    const pooled = passages([{ key: 'web.wrong', text: readText(wrong, ['GitHub']) }]);
    expect(pooled).toEqual([{ keys: ['web.wrong'], text: 'Connect your account or your organisation to before you deploy the runners.', short: false }]);
    expect(await mislabelled(fakeLid('ff', () => 'eng_Latn'), 'ff', pooled)).toEqual([{ passage: pooled[0], label: 'eng_Latn' }]);
  });

  it("labels Tiers 2–3 with lid on; accepted labels are the registry's (the seed alone when it lists none)", () => {
    expect([labelled('gn'), labelled('ace'), labelled('uz'), labelled('fr'), labelled('xx'), labelled('bo')]).toEqual([true, true, false, false, false, false]);
    expect(acceptedLabels('gn')).toEqual(['gug_Latn']);
    expect(acceptedLabels('kmr')).toEqual(['kmr_Latn', 'kiu_Latn']);
    expect(acceptedLabels('xx')).toEqual([]);
    expect(acceptedOf({ glotlid: 'gug_Latn' })).toEqual(['gug_Latn']);
    expect(acceptedOf({ glotlid: 'kmr_Latn', glotlidAccepted: ['kmr_Latn', 'kiu_Latn'] })).toEqual(['kmr_Latn', 'kiu_Latn']);
    expect(correctiveNote('gn', 'grn_Latn')).toMatch(/read this text as grn_Latn, not gug_Latn: write it in .+ \(gn\)/);
  });
});

describe('language-ID: the run', () => {
  it('a Tier 3 language whose passages carry the accepted label is written with no retry', async () => {
    const root = synced('tier3');
    const client = fakeClient({ keep: KEEP });
    const lid = fakeLid('gn');
    const result = await translate(root, { client, cells: CELLS, only: ['gn'], lid });
    expect(lid.texts.length).toBeGreaterThan(0);
    expect(summary(client.requests).map((s) => s.split(' ')[0])).toEqual(['translate', 'review']);
    expect(result.languages['gn']?.lid).toEqual([]);
    expect(Object.values(lockOf(root).entries['gn'] ?? {}).some((e) => e['lid'] !== undefined)).toBe(false);
  });

  it('a mislabelled passage has its keys translated and reviewed once more with the corrective note; relabelled accepted, they pass', async () => {
    const root = synced('tier3');
    const client = fakeClient({ keep: KEEP });
    const lid = fakeLid('gn', (_text, call) => (call === 1 ? 'grn_Latn' : undefined));
    const result = await translate(root, { client, cells: CELLS, only: ['gn'], lid });
    const retry = client.requests[2] as TranslateRequest;
    expect(summary(client.requests).map((s) => s.split(' ')[0])).toEqual(['translate', 'review', 'translate', 'review']);
    expect(retry.items.length).toBeGreaterThan(0);
    for (const item of retry.items) expect(item.note).toBe(correctiveNote('gn', 'grn_Latn'));
    expect(retry.prompt).toContain(correctiveNote('gn', 'grn_Latn'));
    expect(result.languages['gn']?.lid).toEqual([]);
  });

  it('a passage still mislabelled after the retry marks its keys lid failed in the lock and the result', async () => {
    const root = synced('tier3');
    const lid = fakeLid('gn', () => 'grn_Latn');
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, only: ['gn'], lid });
    const retried = (client.requests[2] as TranslateRequest).items.map((i) => i.key);
    expect(result.languages['gn']?.lid.map((o) => o.key)).toEqual(retried);
    for (const outcome of result.languages['gn']?.lid ?? []) expect(outcome.reason).toBe('language-ID read grn_Latn');
    const entries = lockOf(root).entries['gn'] ?? {};
    for (const key of retried) expect(entries[key]).toMatchObject({ kind: 'model', lid: 'failed' });
  });

  it('a --redo whose language-ID retry has no readable verdict beside a readable "usable" judged part of the language: "cannot" stays and check stays red', async () => {
    const root = synced('tier3');
    await translate(root, { client: fakeClient({ keep: KEEP, verdict: (r) => (r.kind === 'translate' ? { value: 'cannot', reason: 'no standard' } : { value: 'native' }) }), cells: CELLS, only: ['gn'], lid: fakeLid('gn') });
    const lid = fakeLid('gn', (_text, call) => (call === 1 ? 'grn_Latn' : undefined));
    let translates = 0;
    // The first pass answers a readable "usable"; the language-ID retry's translator answers no readable verdict.
    const verdict = (r: Request): Verdict => {
      if (r.kind === 'translate') translates += 1;
      if (translates <= 1) return { value: 'usable', reason: r.kind === 'translate' ? 'stiff' : 'flat' };
      return r.kind === 'translate' ? ({ value: 'unreadable' } as unknown as Verdict) : { value: 'usable', reason: 'flat' };
    };
    const client = fakeClient({ keep: KEEP, verdict });
    const result = await translate(root, { client, cells: CELLS, redo: ['gn'], lid });
    expect(client.requests.map((r) => r.kind)).toEqual(['translate', 'review', 'translate', 'review']);
    expect(result.languages['gn']?.recorded).toEqual({ value: 'cannot', reason: 'no standard' });
    expect(lockOf(root).languages['gn']?.verdict).toEqual({ row: OPUS.row, provider: OPUS.provider, model: OPUS.model, value: 'cannot', reason: 'no standard' });
    const fix = 'omit gn in .gco.spec.json, or reword the English it could not translate and run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --redo gn.';
    expect(lines(runCheck(root)).filter((l) => l.startsWith('i18n/gn.json'))).toEqual([`i18n/gn.json: over the qualification threshold: a "cannot" verdict from ${DEFAULT_ROW} (claude opus): no standard. | ${fix}`]);
  });

  it('refuses before any call when a Tier 2–3 language needs translating and no identifier is given', async () => {
    const root = synced('tier3');
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, only: ['gn'] });
    expect(client.requests).toEqual([]);
    expect(result.problems.map((p) => `${p.file}: ${p.problem}`)).toEqual([
      'i18n/gn.json: a Tier 2–3 language is checked by language-ID, and no language identifier was given.',
    ]);
    expect(result.problems.map((p) => p.fix)).toEqual([
      'run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>, which starts GlotLID, or pass a LanguageId as `lid`.',
    ]);
  });

  it('reads each value without the keep terms, short ones pooled with the rest', async () => {
    const root = synced('tier3');
    const lid = fakeLid('gn');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['gn'], lid });
    const gn = readJson<Record<string, string>>(root, 'i18n/gn.json');
    expect(lid.texts).toHaveLength(1);
    // home.title is "Welcome to Nightale": short, read without its keep term.
    expect(lid.texts[0]).toContain(gn['home.title']!.replace('Nightale', '').trim());
    expect(lid.texts[0]).not.toContain('Nightale');
  });

  it('a batch of short values only: read as a sibling language it passes; read as English its keys are retried and fail', async () => {
    const root = tier3Short();
    const sibling = fakeLid('gn', () => 'grn_Latn');
    const passed = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['gn'], lid: sibling });
    expect(sibling.texts).toHaveLength(1);
    expect(passed.languages['gn']?.lid).toEqual([]);
    expect(failedKeys(root)).toEqual([]);

    const english = tier3Short();
    const lid = fakeLid('gn', () => 'eng_Latn');
    const client = fakeClient({ keep: KEEP });
    const failed = await translate(english, { client, cells: CELLS, only: ['gn'], lid });
    expect(lid.texts).toHaveLength(2);
    expect(summary(client.requests).map((s) => s.split(' ')[0])).toEqual(['translate', 'review', 'translate', 'review']);
    expect(new Set((failed.languages['gn']?.lid ?? []).map((o) => o.reason))).toEqual(new Set(['language-ID read eng_Latn']));
    expect(failedKeys(english)).toEqual(SHORT_KEYS);
  });

  it('never labels Tier 0 or Tier 1 languages', async () => {
    const root = synced('tier3');
    const lid = fakeLid('uz', () => 'none');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['uz'], lid });
    const web = synced('web-only');
    await translate(web, { client: fakeClient({ keep: KEEP }), cells: CELLS, lid });
    expect(lid.texts).toEqual([]);
  });
});

describe('language-ID: a failure is cleared only by a passage that passes', () => {
  const KEYS = ['home.greeting', 'home.title', 'legal.terms', 'library.count', 'seo.home.title'];
  const UNREAD = 'language-ID failed its earlier value and read no passage holding this one (60 characters make one): name it with more keys in --keys';

  /** tier3's `gn` as a run leaves it when every passage reads as another language: every model key `lid: failed`. */
  async function failing(): Promise<string> {
    const root = synced('tier3');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['gn'], lid: fakeLid('gn', () => 'grn_Latn') });
    expect(failedKeys(root)).toEqual(KEYS);
    return root;
  }

  it('a key named alone makes no passage: its failure stays on record, and the run says how to have it read', async () => {
    const root = await failing();
    const lid = fakeLid('gn');
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, only: ['gn'], keys: ['home.title'], lid });
    expect(summary(client.requests)).toEqual(['translate gn home.title', 'review gn home.title']);
    expect(lid.texts).toEqual([]);
    expect(result.languages['gn']?.lid).toEqual([{ key: 'home.title', reason: UNREAD }]);
    expect(failedKeys(root)).toEqual(KEYS);
    expect(lockOf(root).languages['gn']).toMatchObject({ keys: 5, failing: 5, lid: { failed: 5 } });
  });

  it('a plain run that translates one short stale key keeps its failure the same way', async () => {
    const root = await failing();
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    const lid = fakeLid('gn');
    const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['gn'], lid });
    expect(lid.texts).toEqual([]);
    expect(result.languages['gn']?.lid).toEqual([{ key: 'home.title', reason: UNREAD }]);
    expect(failedKeys(root)).toEqual(KEYS);
  });

  it('keys named together make a passage: labelled as the language, it clears their failures and no other key\'s', async () => {
    const root = await failing();
    const lid = fakeLid('gn');
    const together = KEYS.filter((key) => key !== 'seo.home.title');
    const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['gn'], keys: together, lid });
    expect(lid.texts).toHaveLength(1);
    expect([...(lid.texts[0]!)].length).toBeGreaterThanOrEqual(PASSAGE);
    expect(result.languages['gn']?.lid).toEqual([]);
    expect(failedKeys(root)).toEqual(['seo.home.title']);
    expect(lockOf(root).languages['gn']).toMatchObject({ keys: 5, failing: 1, lid: { failed: 1 } });
  });

  it('a version from the retry row that no passage holds keeps the failure read on the version it replaces', async () => {
    const root = synced('tier3');
    // The retry row answers one key only, so the values it replaces hold under 60 code points and make no passage.
    const translateOne = (item: Item, request: TranslateRequest) =>
      request.cell.row === RETRY_ROW && item.key !== 'home.title' ? undefined : { message: fakeTranslation(item.english, request.language, KEEP) };
    const lid = fakeLid('gn', () => 'grn_Latn');
    const result = await translate(root, { client: fakeClient({ keep: KEEP, translate: translateOne }), cells: CELLS, retry: RETRY, only: ['gn'], lid });
    expect(lid.texts).toHaveLength(2);
    expect(failedKeys(root)).toEqual(KEYS);
    const reasons = Object.fromEntries((result.languages['gn']?.lid ?? []).map((o) => [o.key, o.reason]));
    expect(reasons).toEqual({ ...Object.fromEntries(KEYS.map((key) => [key, 'language-ID read grn_Latn'])), 'home.title': UNREAD });
  });

  it('a value with no literal text has nothing to read: its failure goes with the value that had some', async () => {
    const root = await failing();
    const bare = (item: Item, request: TranslateRequest) => ({ message: item.key === 'home.greeting' ? '{name}' : fakeTranslation(item.english, request.language, KEEP) });
    const lid = fakeLid('gn');
    const result = await translate(root, { client: fakeClient({ keep: KEEP, translate: bare }), cells: CELLS, only: ['gn'], keys: ['home.greeting'], lid });
    expect(readJson<Record<string, string>>(root, 'i18n/gn.json')['home.greeting']).toBe('{name}');
    expect(lid.texts).toEqual([]);
    expect(result.languages['gn']?.lid).toEqual([]);
    expect(failedKeys(root)).toEqual(KEYS.filter((key) => key !== 'home.greeting'));
  });

  it('a language language-ID does not label has no passage to read: a failure its lock holds goes with the value written again', async () => {
    const root = synced('web-only');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'] });
    // As a language that left Tiers 2–3 holds it, or a lock edited by hand.
    const lock = lockOf(root);
    const entries = lock.entries['fr']!;
    entries['home.title'] = { ...(entries['home.title']!), lid: 'failed' };
    writeLock(path.join(root, LOCK_FILE), lock);
    const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['fr'], keys: ['home.title'] });
    expect(result.languages['fr']).toMatchObject({ unchanged: ['home.title'], lid: [] });
    expect(lockOf(root).entries['fr']?.['home.title']).toMatchObject({ kind: 'model', review: { result: 'pass' } });
    expect(lockOf(root).entries['fr']?.['home.title']?.['lid']).toBeUndefined();
  });

  describe('a language shipped again: a failure is of a value, so a key whose value the catalog does not hold keeps none', () => {
    const file = 'i18n/gn.json';
    const READ = 'language-ID read grn_Latn';
    const spend = { goAhead: 'g1', maxCalls: 2, maxOutputTokens: 1_000_000 };
    const checked = (root: string): string[] => lines(runCheck(root)).filter((line) => line.startsWith(file));
    const threshold = (root: string): string[] => checked(root).filter((line) => line.includes('over the qualification threshold'));
    const reasons = (outcomes: readonly { key: string; reason: string }[] = []) => Object.fromEntries(outcomes.map((o) => [o.key, o.reason]));

    function ship(root: string, on: boolean): void {
      const spec = readJson<{ components: { i18n: { add: string[] } }[] }>(root, SPEC_FILE);
      const component = spec.components[0] as { i18n: { add: string[] } };
      component.i18n.add = [...component.i18n.add.filter((tag) => tag !== 'gn'), ...(on ? ['gn'] : [])];
      writeJson(root, SPEC_FILE, spec);
      runSync(root);
    }

    /** `failing()`, then `gn` dropped from the product and shipped again: its catalog deleted meanwhile, kept, or deleted and put back. */
    async function shippedAgain(catalog: 'gone' | 'kept' | 'restored'): Promise<string> {
      const root = await failing();
      const text = read(root, file);
      ship(root, false);
      if (catalog !== 'kept') rmSync(path.join(root, file));
      ship(root, true);
      if (catalog === 'restored') write(root, file, text);
      expect(read(root, file)).toBe(catalog === 'gone' ? '{\n  "brand.name": "Nightale"\n}\n' : text);
      expect(failedKeys(root)).toEqual(KEYS);
      expect(threshold(root)).toHaveLength(1);
      return root;
    }

    /** A run of one key a batch: no batch holds 60 code points, so language-ID reads no passage. */
    async function unread(root: string, options: { keys?: string[]; spend?: typeof spend } = {}) {
      const lid = fakeLid('gn');
      const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['gn'], budget: 1, lid, ...options });
      expect(lid.texts).toEqual([]);
      return result;
    }

    const runs: [string, { keys?: string[] }][] = [
      ['a plain run', {}],
      ['a run naming one key', { keys: ['home.greeting'] }],
    ];
    it.each(runs)(
      'the catalog gone, %s that finishes and reads no passage: no failure, and no threshold line',
      async (_run, options) => {
        const root = await shippedAgain('gone');
        const result = await unread(root, options);
        expect([result.calls, result.languages['gn']?.translated, result.languages['gn']?.lid, result.languages['gn']?.over]).toEqual([10, 5, [], undefined]);
        expect(failedKeys(root)).toEqual([]);
        expect(lockOf(root).languages['gn']).toMatchObject({ keys: 5, failing: 0 });
        expect(checked(root)).toEqual([]);
      },
    );

    it('the catalog gone, a run stopped after its first batch, then resumed: none at the stop, none at the end', async () => {
      const root = await shippedAgain('gone');
      const stopped = await unread(root, { spend });
      expect([stopped.aborted, stopped.languages['gn']?.translated, stopped.languages['gn']?.lid]).toEqual([expect.stringMatching(/2 of 2 calls/), 1, []]);
      expect(Object.keys(lockOf(root).entries['gn'] ?? {})).toEqual(['brand.name', 'home.title']);
      expect(failedKeys(root)).toEqual([]);
      expect(threshold(root)).toEqual([]);
      const resumed = await unread(root);
      expect([resumed.languages['gn']?.translated, resumed.languages['gn']?.lid]).toEqual([4, []]);
      expect(failedKeys(root)).toEqual([]);
      expect(checked(root)).toEqual([]);
    });

    it.each(['kept', 'restored'] as const)('the control: the catalog %s, every key written again and no passage read: every failure stays', async (catalog) => {
      const root = await shippedAgain(catalog);
      const result = await unread(root, { keys: KEYS });
      expect(result.languages['gn']?.unchanged).toEqual(expect.arrayContaining(KEYS));
      expect(reasons(result.languages['gn']?.lid)).toEqual(Object.fromEntries(KEYS.map((key) => [key, UNREAD])));
      expect(failedKeys(root)).toEqual(KEYS);
      expect(lockOf(root).languages['gn']).toMatchObject({ keys: 5, failing: 5, lid: { failed: 5 } });
      expect(threshold(root)).toHaveLength(1);
    });

    it('the control: the catalog gone, a passage pooled and mislabelled: the failures are the ones this run read', async () => {
      const root = await shippedAgain('gone');
      const lid = fakeLid('gn', () => 'grn_Latn');
      const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['gn'], lid });
      expect(lid.texts.length).toBeGreaterThan(0);
      expect(reasons(result.languages['gn']?.lid)).toEqual(Object.fromEntries(KEYS.map((key) => [key, READ])));
      expect(failedKeys(root)).toEqual(KEYS);
      expect(threshold(root)).toHaveLength(1);
    });
  });
});

describe('language-ID: the model', () => {
  const scratch = (): string => path.dirname(copyFixture('web-only'));

  it('a missing model is refused, naming the download command and its SHA-256', () => {
    const model = path.join(scratch(), 'glotlid', 'model_v3.bin');
    const [problem, ...rest] = lidProblems({ model, uv: true }, ['gn']);
    expect(rest).toEqual([]);
    expect(problem?.problem).toBe('the GlotLID model is missing; language-ID of gn (Tiers 2–3) needs it.');
    expect(problem?.fix).toContain(downloadCommand(model));
    expect(problem?.fix).toContain(MODEL.sha256);
    expect(downloadCommand(model)).toBe(`curl -L --fail --create-dirs -o '${model}' '${MODEL.url}' && shasum -a 256 '${model}'`);
  });

  it('a model of the wrong size and a missing uv are refused; nothing is needed when no language is labelled', () => {
    const dir = scratch();
    mkdirSync(dir, { recursive: true });
    const model = path.join(dir, 'model_v3.bin');
    writeFileSync(model, 'partial');
    expect(lidProblems({ model, uv: false }, ['gn', 'ace']).map((p) => p.problem)).toEqual([
      `the GlotLID model is 7 bytes, not ${MODEL.bytes}; language-ID of gn, ace (Tiers 2–3) needs it.`,
      'uv is not installed; language-ID of gn, ace (Tiers 2–3) runs the model with it.',
    ]);
    expect(lidProblems({ model, uv: false }, [])).toEqual([]);
  });

  it('reads the model from the environment variable, else the user cache directory', () => {
    expect(modelPath({ [MODEL_ENV]: '/m/model.bin' })).toBe('/m/model.bin');
    expect(modelPath({ XDG_CACHE_HOME: '/c' })).toBe('/c/gco-i18n/glotlid/model_v3.bin');
    expect(modelPath({})).toMatch(/gco-i18n\/glotlid\/model_v3\.bin$/);
  });
});
