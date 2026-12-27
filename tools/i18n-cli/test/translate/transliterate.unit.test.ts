import { transliterate } from '@galanov-and-co/i18n/build';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { readLock, writeLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import { fakeClient, fakeTranslation } from '../../src/translate/client.js';
import { derivedHash, modeOf } from '../../src/translate/plan.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, lines, readJson, runCheck, runPreflight, runSync, translateWrite, writeJson } from '../helpers.js';
import { CELLS, KEEP } from './prompts.js';

const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));
type Catalog = Record<string, string>;

function synced(fixture: string): string {
  const root = copyFixture(fixture);
  runSync(root);
  return root;
}

describe('translate: transliterated locales', () => {
  for (const [fixture, from, tag] of [
    ['transliterated', 'sr', 'sr-Latn'],
    ['tier3', 'uz', 'uz-Cyrl'],
  ] as const) {
    it(`${tag} is written from ${from}'s values by the table, never by a model, kind transliterated; check then passes for both`, async () => {
      const root = synced(fixture);
      const client = fakeClient({ keep: KEEP });
      await translate(root, { client, cells: CELLS, only: [from, tag] });
      expect(new Set(client.requests.map((r) => r.language))).toEqual(new Set([from]));
      const source = readJson<Catalog>(root, `i18n/${from}.json`);
      const derived = readJson<Catalog>(root, `i18n/${tag}.json`);
      const entries = lockOf(root).entries[tag] ?? {};
      for (const [key, value] of Object.entries(source)) {
        if (entries[key]?.kind === 'copy') continue;
        expect(derived[key]).toBe(transliterate(value, tag, { keep: KEEP }));
        expect(entries[key]).toMatchObject({ kind: 'transliterated' });
        expect(entries[key]?.review).toBeUndefined();
      }
      runSync(root);
      expect(lines(runCheck(root)).filter((l) => l.startsWith(`i18n/${from}.json`) || l.startsWith(`i18n/${tag}.json`))).toEqual([]);
    });
  }

  it('a changed source value rewrites only that key; an unchanged product makes no call and writes nothing', async () => {
    const root = synced('transliterated');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr', 'sr-Latn'] });
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    const before = readJson<Catalog>(root, 'i18n/sr-Latn.json');
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS, only: ['sr', 'sr-Latn'] });
    expect(client.requests.map((r) => `${r.kind} ${r.language} ${r.items.map((i) => i.key).join()}`)).toEqual([
      'translate sr home.title',
      'review sr home.title',
    ]);
    const after = readJson<Catalog>(root, 'i18n/sr-Latn.json');
    expect(Object.keys(after).filter((key) => after[key] !== before[key])).toEqual(['home.title']);
    const again = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr', 'sr-Latn'] });
    expect(again.written).toEqual([]);
  });

  it('a run that covers the source writes the derived language too, whether or not `only` names it; one that covers the derived language alone calls no model', async () => {
    const root = synced('transliterated');
    const first = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr'] });
    expect(first.written).toEqual(expect.arrayContaining(['i18n/sr.json', 'i18n/sr-Latn.json']));
    const source = readJson<Catalog>(root, 'i18n/sr.json');
    expect(readJson<Catalog>(root, 'i18n/sr-Latn.json')['home.title']).toBe(transliterate(source['home.title']!, 'sr-Latn', { keep: KEEP }));
    runSync(root);
    const ofBoth = (root: string) => lines(runCheck(root)).filter((l) => l.startsWith('i18n/sr.json') || l.startsWith('i18n/sr-Latn.json'));
    expect(ofBoth(root)).toEqual([]);

    // An English edit: the plain run on sr leaves no derived value behind.
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    const alone = fakeClient({ keep: KEEP });
    const derivedOnly = await translate(root, { client: alone, cells: CELLS, only: ['sr-Latn'] });
    expect([alone.requests, Object.keys(derivedOnly.languages)]).toEqual([[], ['sr-Latn']]);
    const edited = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr'] });
    expect(Object.keys(edited.languages)).toEqual(['sr', 'sr-Latn']);
    const after = readJson<Catalog>(root, 'i18n/sr.json');
    expect(readJson<Catalog>(root, 'i18n/sr-Latn.json')['home.title']).toBe(transliterate(after['home.title']!, 'sr-Latn', { keep: KEEP }));
    runSync(root);
    expect(ofBoth(root)).toEqual([]);
  });

  it('a value derived under another table is derived again (a table change retranslates by hash); the same text counts as unchanged, not written', async () => {
    const root = synced('transliterated');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr', 'sr-Latn'] });
    const lock = lockOf(root);
    const entry = lock.entries['sr-Latn']!['home.greeting']!;
    (lock.entries['sr-Latn']!)['home.greeting'] = { ...entry, derived: 'an-older-table' };
    writeLock(path.join(root, LOCK_FILE), lock);
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, only: ['sr', 'sr-Latn'] });
    expect(client.requests).toEqual([]);
    expect(result.languages['sr-Latn']).toMatchObject({ translated: 0, unchanged: ['home.greeting'] });
    expect(lockOf(root).entries['sr-Latn']?.['home.greeting']?.['derived']).toBe(entry['derived']);
  });

  it('counts as written only a derived value that differs: a key derived again to the text the catalog held is unchanged, and named', async () => {
    const root = synced('transliterated');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr'] });
    // A new message gives sr a new value; a new context alone makes the key stale in both languages, its text as it was.
    const en = readJson<Record<string, { message: string; context: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    (en['home.greeting'] as { context: string }).context = 'Greeting under the heading.';
    writeJson(root, 'i18n/en.json', en);
    const before = readJson<Catalog>(root, 'i18n/sr-Latn.json');
    const result = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr'] });
    const after = readJson<Catalog>(root, 'i18n/sr-Latn.json');
    expect(Object.keys(after).filter((key) => after[key] !== before[key])).toEqual(['home.title']);
    expect(result.languages['sr']).toMatchObject({ translated: 1, unchanged: ['home.greeting'] });
    expect(result.languages['sr-Latn']).toMatchObject({ translated: 1, unchanged: ['home.greeting'] });
    // A first derivation is all written: the catalog held nothing.
    const fresh = synced('transliterated');
    const first = await translate(fresh, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr'] });
    expect(first.languages['sr-Latn']?.unchanged).toBeUndefined();
    expect(first.languages['sr-Latn']?.translated).toBe(Object.keys(lockOf(fresh).entries['sr-Latn'] ?? {}).filter((key) => lockOf(fresh).entries['sr-Latn']?.[key]?.kind === 'transliterated').length);
  });

  it('check reports a derived value its source has moved on from, and a run on the derived language alone clears it', async () => {
    const root = synced('transliterated');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr'] });
    runSync(root);
    const ofDerived = () => lines(runCheck(root)).filter((l) => l.startsWith('i18n/sr-Latn.json'));
    expect(ofDerived()).toEqual([]);
    // sr's value rewritten with no run after it: a hand edit recorded in the lock, or a run a cap stopped before sr-Latn.
    translateWrite(root, 'sr', 'home.title', 'Добро дошли назад у Nightale');
    expect(ofDerived()).toEqual([
      'i18n/sr-Latn.json home.title: stale: its value in i18n/sr.json or the transliteration table changed since it was derived. | run gco-i18n translate --max-calls 0.',
    ]);
    const client = fakeClient({ keep: KEEP });
    await translate(root, { client, cells: CELLS, only: ['sr-Latn'] });
    expect(client.requests).toEqual([]);
    expect(readJson<Catalog>(root, 'i18n/sr-Latn.json')['home.title']).toBe('Dobro došli nazad u Nightale');
    runSync(root);
    expect(ofDerived()).toEqual([]);
  });

  it("a manual value whose English changed is derived again from the source language's new value in the run that writes it: no pseudo-locale text", async () => {
    const root = synced('transliterated');
    const run = () => translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr', 'sr-Latn'] });
    await run();
    const ofDerived = () => lines(runCheck(root)).filter((l) => l.startsWith('i18n/sr-Latn.json'));
    const mine = { message: 'Zdravo ručno, {name}!', manual: true };
    writeJson(root, 'i18n/sr-Latn.json', { ...readJson<Record<string, unknown>>(root, 'i18n/sr-Latn.json'), 'home.greeting': mine });
    // For the current English the value is the person's: a run records it and leaves it.
    await run();
    expect(readJson(root, 'i18n/sr-Latn.json')['home.greeting']).toEqual(mine);
    expect(lockOf(root).entries['sr-Latn']?.['home.greeting']).toMatchObject({ kind: 'manual' });
    runSync(root);
    expect(ofDerived()).toEqual([]);

    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.greeting'] as { message: string }).message = 'Hello again, {name}!';
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    const result = await run();
    const source = readJson<Catalog>(root, 'i18n/sr.json')['home.greeting']!;
    expect(readJson(root, 'i18n/sr-Latn.json')['home.greeting']).toBe(transliterate(source, 'sr-Latn', { keep: KEEP }));
    expect(lockOf(root).entries['sr-Latn']?.['home.greeting']).toMatchObject({ kind: 'transliterated', derived: derivedHash('sr-Latn', source) });
    expect(Object.values(lockOf(root).entries['sr-Latn'] ?? {}).map((entry) => entry.kind)).not.toContain('pseudo');
    expect(result.languages['sr-Latn']).toMatchObject({ translated: 1, manual: [] });
    expect(result.languages['sr-Latn']?.unchanged).toBeUndefined();
    runSync(root);
    expect(ofDerived()).toEqual([]);
  });

  it('a manual value whose English changed is left where the source language has no value to derive from, and check reports both keys', async () => {
    const root = synced('transliterated');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr', 'sr-Latn'] });
    const mine = { message: 'Zdravo ručno, {name}!', manual: true };
    writeJson(root, 'i18n/sr-Latn.json', { ...readJson<Record<string, unknown>>(root, 'i18n/sr-Latn.json'), 'home.greeting': mine });
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr-Latn'] });
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.greeting'] as { message: string }).message = 'Hello again, {name}!';
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    translateWrite(root, 'sr', 'home.greeting', undefined);
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, only: ['sr-Latn'] });
    expect([client.requests, result.languages]).toEqual([[], {}]);
    expect(readJson(root, 'i18n/sr-Latn.json')['home.greeting']).toEqual(mine);
    expect(lockOf(root).entries['sr-Latn']?.['home.greeting']).toMatchObject({ kind: 'manual' });
    expect(lines(runCheck(root)).filter((l) => /^i18n\/sr(-Latn)?\.json home\.greeting: /.test(l))).toEqual([
      'i18n/sr.json home.greeting: missing. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.',
      'i18n/sr-Latn.json home.greeting: stale: the English, its context or its limits changed. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.',
    ]);
  });

  it("an empty source value is nothing to derive from: the derived value stays, check reports the source's key empty, and no run writes either until a person gives the source a text", async () => {
    const KEY = 'home.greeting';
    const root = synced('transliterated');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr', 'sr-Latn'] });
    const derived = readJson(root, 'i18n/sr-Latn.json')[KEY];
    // sr's key is recorded for the current English; a person then empties its value.
    const give = (message: string): void => writeJson(root, 'i18n/sr.json', { ...readJson<Record<string, unknown>>(root, 'i18n/sr.json'), [KEY]: { message, manual: true } });
    give('');
    const ofKey = () => lines(runCheck(root)).filter((l) => l.startsWith('i18n/sr') && l.includes(` ${KEY}: `));
    for (const only of [['sr-Latn'], ['sr', 'sr-Latn']]) {
      const client = fakeClient({ keep: KEEP });
      const result = await translate(root, { client, cells: CELLS, only });
      expect([client.requests, result.languages['sr-Latn']]).toEqual([[], undefined]);
      expect([readJson(root, 'i18n/sr.json')[KEY], readJson(root, 'i18n/sr-Latn.json')[KEY]]).toEqual([{ message: '', manual: true }, derived]);
      expect(ofKey()).toEqual([
        `i18n/sr.json ${KEY}: invalid: argument {name} of English is missing. | correct it, marking it "manual": true, or run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`,
        `i18n/sr.json ${KEY}: empty. | write its message.`,
      ]);
    }
    give('Поздрав ручно, {name}!');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr-Latn'] });
    expect(readJson(root, 'i18n/sr-Latn.json')[KEY]).toBe('Pozdrav ručno, {name}!');
    expect(ofKey()).toEqual([]);
  });

  describe("a person's value whose English changed, where the source language's value is not recorded for the current English", () => {
    const KEY = 'home.greeting';
    const MINE = { message: 'Zdravo ručno, {name}!', manual: true };
    const STALE = 'stale: the English, its context or its limits changed. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.';
    /** The same where no model writes the source first: the run named spends nothing. */
    const UNPAID = 'stale: the English, its context or its limits changed. | run gco-i18n translate --max-calls 0.';
    const both = { cells: CELLS, only: ['sr', 'sr-Latn'] };
    const state = (root: string) => ({
      value: readJson(root, 'i18n/sr-Latn.json')[KEY],
      kind: lockOf(root).entries['sr-Latn']?.[KEY]?.kind,
      check: lines(runCheck(root)).filter((l) => /^i18n\/sr(-Latn)?\.json /.test(l)),
    });
    /** sr and sr-Latn translated, MINE recorded as sr-Latn's value of KEY (`sr` gives sr its own value first), then KEY's English changed. */
    async function prepared(sr?: (root: string) => void): Promise<string> {
      const root = synced('transliterated');
      await translate(root, { client: fakeClient({ keep: KEEP }), ...both });
      sr?.(root);
      writeJson(root, 'i18n/sr-Latn.json', { ...readJson<Record<string, unknown>>(root, 'i18n/sr-Latn.json'), [KEY]: MINE });
      await translate(root, { client: fakeClient({ keep: KEEP }), ...both });
      reword(root);
      return root;
    }
    const kept = { value: MINE, kind: 'manual', check: [`i18n/sr.json ${KEY}: ${STALE}`, `i18n/sr-Latn.json ${KEY}: ${STALE}`] };
    const AGAIN = 'Hello again, {name}!';
    const reword = (root: string): void => {
      const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
      (en[KEY] as { message: string }).message = AGAIN;
      writeJson(root, 'i18n/en.json', en);
      runSync(root);
    };

    it('a run on the derived language alone leaves it; the run that writes the source derives it from the new value', async () => {
      const root = await prepared();
      const alone = await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['sr-Latn'] });
      expect([alone.languages, alone.written]).toEqual([{}, []]);
      expect(state(root)).toEqual(kept);
      const client = fakeClient({ keep: KEEP });
      const result = await translate(root, { client, ...both });
      expect(client.requests.map((r) => `${r.kind} ${r.language} ${r.items.map((i) => i.key).join()}`)).toEqual([`translate sr ${KEY}`, `review sr ${KEY}`]);
      const source = readJson<Catalog>(root, 'i18n/sr.json')[KEY]!;
      expect(result.languages['sr-Latn']).toMatchObject({ translated: 1 });
      expect(state(root)).toEqual({ value: transliterate(source, 'sr-Latn', { keep: KEEP }), kind: 'transliterated', check: [] });
    });

    for (const [name, sr] of [
      ['a model value', undefined],
      ['a person\'s value', (root: string) => writeJson(root, 'i18n/sr.json', { ...readJson<Record<string, unknown>>(root, 'i18n/sr.json'), [KEY]: { message: 'Поздрав ручно, {name}!', manual: true } })],
    ] as const) {
      it(`a run whose answer for the source is not written leaves it: the source holds ${name}`, async () => {
        const root = await prepared(sr);
        const before = readJson(root, 'i18n/sr.json')[KEY];
        // The answer drops {name}: the validators refuse it, and sr keeps the value it had for the earlier English.
        const refused = fakeClient({ keep: KEEP, translate: (item, request) => ({ message: item.key === KEY ? 'без аргумента' : fakeTranslation(item.english, request.language, KEEP) }) });
        const result = await translate(root, { client: refused, ...both });
        expect(result.languages['sr']?.failed.map((outcome) => outcome.key)).toEqual([KEY]);
        expect(result.languages['sr-Latn']).toBeUndefined();
        expect(readJson(root, 'i18n/sr.json')[KEY]).toEqual(before);
        expect(state(root)).toEqual(kept);
      });
    }

    const HAND = 'Поздрав ручно, {name}!';
    const BLANK = [
      `i18n/sr.json ${KEY}: invalid: argument {name} of English is missing. | correct it, marking it "manual": true, or run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`,
      `i18n/sr.json ${KEY}: empty. | write its message.`,
    ];
    for (const { name, theirs, names, unrecorded, covered, asks, written, kind } of [
      { name: "a person's value", theirs: { message: HAND, manual: true }, names: 'it alone', unrecorded: [], covered: "records the source's value and derives it", asks: [], written: { message: HAND, manual: true }, kind: 'manual' },
      { name: 'a plain value', theirs: HAND, names: 'both keys', unrecorded: [`i18n/sr.json ${KEY}: stale: not recorded in translate.lock. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`], covered: "has a model write the source's key again and derives it", asks: ['translate sr', 'review sr'], written: fakeTranslation(AGAIN, 'sr', KEEP), kind: 'model' },
      { name: "a person's blank value", theirs: { message: '  ', manual: true }, names: 'both keys', unrecorded: BLANK, covered: "records the source's value and, like a later run, leaves it until the source has a text", asks: [], written: { message: '  ', manual: true }, kind: 'manual' },
    ]) {
      it(`the source holds ${name} the lock has no entry for: a run on the derived language alone leaves it, and check reports ${names}; a run that covers the source ${covered}`, async () => {
        const root = copyFixture('transliterated');
        const ship = (add: string[]): void => {
          const spec = readJson<{ components: { i18n: { add: string[] } }[] }>(root, '.gco.spec.json');
          (spec.components[0] as { i18n: { add: string[] } }).i18n.add = add;
          writeJson(root, '.gco.spec.json', spec);
          runSync(root);
        };
        const alone = { cells: CELLS, only: ['sr-Latn'] };
        // The product ships sr-Latn without sr: a model writes it, and a run records the person's value there.
        ship(['sr-Latn']);
        const first = fakeClient({ keep: KEEP });
        await translate(root, { client: first, ...alone });
        expect(new Set(first.requests.map((r) => r.language))).toEqual(new Set(['sr-Latn']));
        writeJson(root, 'i18n/sr-Latn.json', { ...readJson<Record<string, unknown>>(root, 'i18n/sr-Latn.json'), [KEY]: MINE });
        await translate(root, { client: fakeClient({ keep: KEEP }), ...alone });
        // sr joins the product with a value a person wrote, which no run has recorded; then the English changes.
        ship(['sr', 'sr-Latn']);
        writeJson(root, 'i18n/sr.json', { ...readJson<Record<string, unknown>>(root, 'i18n/sr.json'), [KEY]: theirs });
        reword(root);
        const ofKey = () => {
          const { check, ...rest } = state(root);
          return { ...rest, source: lockOf(root).entries['sr']?.[KEY]?.kind, check: check.filter((l) => l.includes(` ${KEY}: `)) };
        };
        const client = fakeClient({ keep: KEEP });
        const left = await translate(root, { client, ...alone });
        expect([client.requests, left.languages, left.written]).toEqual([[], {}, []]);
        expect(ofKey()).toEqual({ value: MINE, kind: 'manual', source: undefined, check: [...unrecorded, `i18n/sr-Latn.json ${KEY}: ${kind === 'model' ? STALE : UNPAID}`] });

        const covering = fakeClient({ keep: KEEP });
        await translate(root, { client: covering, ...both });
        // A person's value is recorded as it stands; a plain one no run recorded is a model's to write again.
        const held = (): unknown => readJson(root, 'i18n/sr.json')[KEY];
        expect(covering.requests.filter((r) => r.items.some((item) => item.key === KEY)).map((r) => `${r.kind} ${r.language}`)).toEqual(asks);
        expect(held()).toEqual(written);
        if (unrecorded === BLANK) {
          // Recorded for the current English, and nothing to derive from: this run and a later one leave the person's value.
          const stays = { value: MINE, kind: 'manual', source: 'manual', check: [...BLANK, `i18n/sr-Latn.json ${KEY}: ${UNPAID}`] };
          expect(ofKey()).toEqual(stays);
          const later = fakeClient({ keep: KEEP });
          const again = await translate(root, { client: later, ...both });
          expect([later.requests, again.written, ofKey()]).toEqual([[], [], stays]);
          writeJson(root, 'i18n/sr.json', { ...readJson<Record<string, unknown>>(root, 'i18n/sr.json'), [KEY]: { message: HAND, manual: true } });
          await translate(root, { client: fakeClient({ keep: KEEP }), ...alone });
        }
        const source = held();
        const message = typeof source === 'string' ? source : (source as { message: string }).message;
        expect(ofKey()).toEqual({ value: transliterate(message, 'sr-Latn', { keep: KEEP }), kind: 'transliterated', source: kind, check: [] });
        expect(state(root).check).toEqual([]);
      });
    }
  });

  it('shipped again with its source, it keeps no entry for a key the source does not hold yet: the key stays missing and no command is refused', async () => {
    const root = copyFixture('transliterated');
    // English without its `translate: false` key: the derived language's one write is then the transform's.
    const en = readJson<Record<string, unknown>>(root, 'i18n/en.json');
    delete en['brand.name'];
    writeJson(root, 'i18n/en.json', en);
    const pair = ['sr', 'sr-Latn'];
    const ship = (add: string[]): void => {
      const spec = readJson<{ components: { i18n: { add: string[] } }[] }>(root, '.gco.spec.json');
      (spec.components[0] as { i18n: { add: string[] } }).i18n.add = add;
      writeJson(root, '.gco.spec.json', spec);
      runSync(root);
    };
    ship(pair);
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: pair });
    const keys = Object.keys(en).sort();
    const recorded = (): string[][] => pair.map((tag) => Object.keys(lockOf(root).entries[tag] ?? {}));
    ship([]);
    for (const tag of pair) rmSync(path.join(root, `i18n/${tag}.json`));
    ship(pair);
    expect([pair.map((tag) => readJson(root, `i18n/${tag}.json`)), recorded()]).toEqual([[{}, {}], [keys, keys]]);
    const KEY = 'home.greeting';
    const refused = fakeClient({ keep: KEEP, translate: (item, request) => ({ message: item.key === KEY ? 'без аргумента' : fakeTranslation(item.english, request.language, KEEP) }) });
    const result = await translate(root, { client: refused, cells: CELLS, only: pair });
    expect(result.languages['sr']?.failed.map((outcome) => outcome.key)).toEqual([KEY]);
    expect(lines(runPreflight(root, 'translate'))).toEqual([]);
    const left = keys.filter((key) => key !== KEY);
    expect(recorded()).toEqual([left, left]);
    expect(lines(runCheck(root)).filter((l) => pair.some((tag) => l.startsWith(`i18n/${tag}.json`)))).toEqual(pair.map((tag) => `i18n/${tag}.json ${KEY}: missing. | run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.`));
  });

  it('is derived only from a language the product ships; otherwise a model writes it', () => {
    expect(modeOf('sr-Latn', ['en', 'sr', 'sr-Latn'])).toEqual({ mode: 'transliterated', from: 'sr' });
    expect(modeOf('sr-Latn', ['en', 'sr-Latn'])).toEqual({ mode: 'model' });
    expect(modeOf('uz-Cyrl', ['en', 'uz', 'uz-Cyrl'])).toEqual({ mode: 'transliterated', from: 'uz' });
  });
});
