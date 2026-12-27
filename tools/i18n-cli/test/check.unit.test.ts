import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { check } from '../src/check/index.js';
import { readLock, writeLock } from '../src/lock/format.js';
import { textHash } from '../src/lock/hash.js';
import { omit } from '../src/omit.js';
import { readProduct } from '../src/product.js';
import { fakeClient } from '../src/translate/client.js';
import { RETRY_ROW } from '../src/translate/route.js';
import { translate } from '../src/translate/run.js';
import { fill } from './fill.js';
import { copyFixture, FIXTURE_NAMES, lines, omitAllBut, read, readJson, runCheck, runSync, translatedFixture, translateWrite, write, writeJson } from './helpers.js';
import { CELLS, KEEP } from './translate/prompts.js';

const RETRANSLATE = 'run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.';
/** The fix of a copy, a pseudo-locale's or a transliterated value: a run without a model. */
const NO_MODEL = 'run gco-i18n translate --max-calls 0.';
const SYNC = 'run gco-i18n sync.';
const CORRECT = `correct it, marking it "manual": true, or ${RETRANSLATE}`;
const cell = { model: 'fake-1', provider: 'fake', row: 'balanced' };
/** The fix for a value identical to the English in a model language: `field` when the key does not set identicalAllowed. */
const IDENTICAL = (tag: string, key: string, field = true): string =>
  `${field ? `set "identicalAllowed": true on the key in i18n/en.json where ${tag} writes it as the English, ` : ''}correct it, marking it "manual": true, or run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --only ${tag} --keys ${key} --note "<what was wrong>".`;
const UNDERIVED = (from: string): string => `stale: its value in i18n/${from}.json or the transliteration table changed since it was derived.`;

describe('check', () => {
  it.each(FIXTURE_NAMES)('passes the translated %s fixture', (name) => {
    // az and hy are the tier-1 languages narrowed-mobile keeps here, so sync stays fast.
    const omit = name === 'narrowed-mobile' ? omitAllBut(1, 'az', 'hy') : [];
    const root = translatedFixture(name, { kinds: { 'sr-Latn': 'transliterated' } }, omit);
    expect(lines(runCheck(root))).toEqual([]);
  });

  it('missing: a key absent from a catalog', () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'ru', 'legal.terms', undefined);
    expect(lines(runCheck(root))).toEqual([`i18n/ru.json legal.terms: missing. | ${RETRANSLATE}`]);
  });

  it('stale: English edited without translating names every language', () => {
    const root = translatedFixture('web-only');
    const en = readJson<Record<string, Record<string, unknown>>>(root, 'i18n/en.json');
    (en['home.title']!)['message'] = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    expect(lines(runCheck(root))).toEqual(
      ['fr', 'ru', 'en-XA', 'ar-XB'].map(
        (tag) => `i18n/${tag}.json home.title: stale: the English, its context or its limits changed. | ${tag.includes('-X') ? NO_MODEL : RETRANSLATE}`,
      ),
    );
  });

  it('stale: a value translate never recorded', () => {
    const root = translatedFixture('web-only');
    const lock = readLock(path.join(root, 'i18n/translate.lock'));
    // A catalog translate wrote is the Owned row's, which names a value with no entry as a hand edit: one the lock
    // records, or one holding a key the lock has an entry for.
    delete lock.entries['fr'];
    delete lock.files['i18n/fr.json'];
    writeLock(path.join(root, 'i18n/translate.lock'), lock);
    expect(lines(runCheck(root))).toContain(`i18n/fr.json home.title: stale: not recorded in translate.lock. | ${RETRANSLATE}`);
  });

  it('orphan: a key not in en.json, and a catalog no component ships', () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'ru', 'old.key', 'Старый');
    write(root, 'i18n/de.json', '{}\n');
    expect(lines(runCheck(root))).toEqual([
      'i18n/ru.json old.key: is not in i18n/en.json. | delete it from i18n/ru.json.',
      'i18n/de.json: orphan: no component ships this language. | delete i18n/de.json, or add de to the product set in .gco.spec.json.',
    ]);
  });

  it('empty: a blank value', () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'fr', 'home.title', '  ');
    expect(lines(runCheck(root))).toEqual([`i18n/fr.json home.title: empty. | ${RETRANSLATE}`]);
  });

  it("empty: a person's blank value no command writes is theirs to write; where sync or translate writes it, the fix is that one", async () => {
    const WRITE = 'write its message.';
    const root = translatedFixture('web-only');
    const put = (key: string, message: string): void =>
      writeJson(root, 'i18n/fr.json', { ...readJson<Record<string, unknown>>(root, 'i18n/fr.json'), [key]: { message, manual: true } });
    const ofFrench = (): string[] => lines(runCheck(root)).filter((line) => line.startsWith('i18n/fr.json'));
    const run = async (): Promise<string[]> => {
      const client = fakeClient({ keep: KEEP });
      await translate(root, { client, cells: CELLS, only: ['fr'] });
      return client.requests.map((r) => `${r.kind} ${r.language} ${r.items.map((item) => item.key).join()}`);
    };
    const values = (): unknown[] => ['home.title', 'brand.name'].map((key) => readJson(root, 'i18n/fr.json')[key]);
    put('home.title', '');
    put('brand.name', '');
    expect(ofFrench()).toEqual([`i18n/fr.json brand.name: empty. | ${SYNC}`, `i18n/fr.json home.title: empty. | ${WRITE}`]);
    // A run copies the English of a translate: false key over the blank value; the other it records and leaves.
    expect(await run()).toEqual([]);
    expect(values()).toEqual([{ message: '', manual: true }, 'Nightale']);
    expect(ofFrench()).toEqual([`i18n/fr.json home.title: empty. | ${WRITE}`]);
    put('home.title', 'Bienvenue sur Nightale');
    expect(ofFrench()).toEqual([]);
    // Blank again, and its English changes: a model writes it.
    put('home.title', '');
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    expect(ofFrench()).toEqual([`i18n/fr.json home.title: empty. | ${RETRANSLATE}`]);
    expect(await run()).toEqual(['translate fr home.title', 'review fr home.title']);
    expect([typeof values()[0], ofFrench()]).toEqual(['string', []]);
  });

  it('context-less: an English key with an empty context (the Catalogs row)', () => {
    const root = translatedFixture('web-only');
    const en = readJson<Record<string, Record<string, unknown>>>(root, 'i18n/en.json');
    (en['legal.terms']!)['context'] = '';
    writeJson(root, 'i18n/en.json', en);
    expect(lines(runCheck(root))).toEqual([
      'i18n/en.json legal.terms: has no context. | write in "context" what the text is and where it appears (i18n/en.json).',
    ]);
  });

  it('invalid: a placeholder renamed in fr.json', () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'fr', 'home.greeting', 'Uryyb, {nom}!');
    expect(lines(runCheck(root))).toEqual([
      `i18n/fr.json home.greeting: invalid: argument {nom} is not in English. | ${CORRECT}`,
      `i18n/fr.json home.greeting: invalid: argument {name} of English is missing. | ${CORRECT}`,
    ]);
  });

  // translate writes a pseudo-locale from English, so the fix never marks a value of it manual.
  it('invalid: a pseudo-locale value is deleted and written again without a model; a real language may also be corrected by hand', () => {
    const root = translatedFixture('web-only');
    for (const tag of ['en-XA', 'fr']) translateWrite(root, tag, 'home.greeting', 'Uryyb, {nom}!');
    expect(lines(runCheck(root))).toEqual([
      `i18n/fr.json home.greeting: invalid: argument {nom} is not in English. | ${CORRECT}`,
      `i18n/fr.json home.greeting: invalid: argument {name} of English is missing. | ${CORRECT}`,
      `i18n/en-XA.json home.greeting: invalid: argument {nom} is not in English. | delete it from i18n/en-XA.json, then ${NO_MODEL}`,
      `i18n/en-XA.json home.greeting: invalid: argument {name} of English is missing. | delete it from i18n/en-XA.json, then ${NO_MODEL}`,
    ]);
  });

  it('invalid: unbalanced tags', () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'fr', 'legal.terms', 'Yvfrm yrf <link>pbaqvgvbaf</b>.');
    expect(lines(runCheck(root))).toEqual([
      expect.stringMatching(/^i18n\/fr\.json legal\.terms: invalid: does not compile: .+\. \| correct it/),
    ]);
  });

  it('invalid: a "one" variant in a plurals: other language', () => {
    const root = translatedFixture('plurals-other');
    translateWrite(root, 'tt', 'library.count', '{count, plural, one {# хикәя} other {# хикәя}}');
    expect(lines(runCheck(root))).toEqual([
      `i18n/tt.json library.count: invalid: plural {count} has "one"; tt is plurals: other and takes only "other" and exact =N. | ${CORRECT}`,
    ]);
  });

  it('valid: an exact =N variant in a plurals: other language', () => {
    const root = translatedFixture('plurals-other');
    translateWrite(root, 'tt', 'library.count', '{count, plural, =0 {хикәя юк} other {# хикәя}}');
    expect(lines(runCheck(root))).toEqual([]);
  });

  it('invalid: Latin text in a Cyrillic language', () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'ru', 'home.title', 'Добро пожаловать в Nightale home');
    expect(lines(runCheck(root))).toEqual([`i18n/ru.json home.title: invalid: has "h", which is not Cyrl script. | ${CORRECT}`]);
  });

  it('invalid: over maxLength, counted in code points', () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'ru', 'seo.home.title', 'д'.repeat(61));
    expect(lines(runCheck(root))).toEqual([`i18n/ru.json seo.home.title: invalid: 61 code points, over maxLength 60. | ${CORRECT}`]);
  });

  it('invalid: identical to English on a model entry, and a dropped keep term', () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'fr', 'home.title', 'Welcome to Nightale');
    translateWrite(root, 'fr', 'seo.home.title', 'Bedtime stories for every night');
    translateWrite(root, 'ru', 'home.title', 'Добро пожаловать в Найтейл');
    expect(lines(runCheck(root))).toEqual([
      `i18n/fr.json home.title: invalid: identical to the English. | ${IDENTICAL('fr', 'home.title')}`,
      `i18n/fr.json seo.home.title: invalid: identical to the English. | ${IDENTICAL('fr', 'seo.home.title')}`,
      `i18n/ru.json home.title: invalid: drops the keep term "Nightale". | ${CORRECT}`,
    ]);
  });

  it('invalid: a translate: false value that differs from the English', () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'fr', 'brand.name', 'Nuitale');
    expect(lines(runCheck(root))).toEqual([
      'i18n/fr.json brand.name: invalid: translate is false, so it must equal the English. | run gco-i18n sync.',
    ]);
  });

  it('unreviewed: a model entry without a review record; a transliterated entry is exempt', () => {
    const root = translatedFixture('transliterated', { kinds: { 'sr-Latn': 'transliterated' } });
    translateWrite(root, 'sr', 'home.greeting', 'Здраво, {name}!', false);
    expect(lines(runCheck(root))).toEqual([
      `i18n/sr.json home.greeting: unreviewed: a model translation with no review record. | ${RETRANSLATE}`,
      `i18n/sr-Latn.json home.greeting: ${UNDERIVED('sr')} | ${RETRANSLATE}`,
    ]);
    const lock = readLock(path.join(root, 'i18n/translate.lock'));
    expect(lock.entries['sr-Latn']?.['home.greeting']).toMatchObject({ kind: 'transliterated' });
    expect(lock.entries['sr-Latn']?.['home.greeting']?.review).toBeUndefined();
  });

  it('stale: a transliterated value whose source value changed since it was derived, or that records no derivation', () => {
    const root = translatedFixture('transliterated', { kinds: { 'sr-Latn': 'transliterated' } });
    expect(lines(runCheck(root))).toEqual([]);
    translateWrite(root, 'sr', 'home.title', 'Добро дошли назад у Nightale');
    const file = path.join(root, 'i18n/translate.lock');
    const lock = readLock(file);
    const underived = omit(lock.entries['sr-Latn']!['legal.terms']!, 'derived');
    (lock.entries['sr-Latn']!)['legal.terms'] = underived;
    writeLock(file, lock);
    expect(lines(runCheck(root))).toEqual([
      `i18n/sr-Latn.json home.title: ${UNDERIVED('sr')} | ${NO_MODEL}`,
      `i18n/sr-Latn.json legal.terms: ${UNDERIVED('sr')} | ${NO_MODEL}`,
    ]);
    // The class is `stale`: `check --class` runs it with that class and with no other.
    expect(check(readProduct(root), { only: 'stale' })).toHaveLength(2);
    expect(check(readProduct(root), { only: 'unreviewed' })).toEqual([]);
    // No source value to derive from: the source language's missing key is the report, and the fix is the same run.
    translateWrite(root, 'sr', 'home.title', undefined);
    expect(lines(runCheck(root))).toEqual([
      `i18n/sr.json home.title: missing. | ${RETRANSLATE}`,
      `i18n/sr-Latn.json legal.terms: ${UNDERIVED('sr')} | ${NO_MODEL}`,
    ]);
  });

  it('stale: a derived value whose English changed too is reported once, for the English', () => {
    const root = translatedFixture('transliterated', { kinds: { 'sr-Latn': 'transliterated' } });
    const en = readJson<Record<string, Record<string, unknown>>>(root, 'i18n/en.json');
    (en['home.title']!)['message'] = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    translateWrite(root, 'sr', 'home.title', 'Добро дошли назад у Nightale');
    expect(lines(runCheck(root)).filter((l) => l.startsWith('i18n/sr-Latn.json'))).toEqual([
      `i18n/sr-Latn.json home.title: stale: the English, its context or its limits changed. | ${RETRANSLATE}`,
    ]);
  });

  it('stale sync output: a committed surface an older sync wrote', () => {
    const root = translatedFixture('web-only');
    const file = 'website/src/i18n/locales.ts';
    const older = read(root, file).replace("export const RTL_LOCALES = ['ar-XB'] as const;\n", '');
    writeFileSync(path.join(root, file), older);
    const lock = readLock(path.join(root, 'i18n/translate.lock'));
    lock.files[file] = textHash(older);
    writeLock(path.join(root, 'i18n/translate.lock'), lock);
    expect(lines(runCheck(root))).toEqual([`${file}: out of date: sync would write it differently. | run gco-i18n sync.`]);
  });

  it.each(['workers/api', 'website'])("stale sync output: %s's catalogFor module naming another entry than ./workers", (component) => {
    const root = translatedFixture('web-mobile-worker');
    const file = `${component}/src/i18n/catalog.ts`;
    expect(read(root, file)).toContain("from '@galanov-and-co/i18n/workers';");
    // A catalogFor module naming another entry, with its hash recorded as a sync's would be.
    const older = read(root, file).replace("'@galanov-and-co/i18n/workers'", "'@galanov-and-co/i18n'");
    writeFileSync(path.join(root, file), older);
    const lock = readLock(path.join(root, 'i18n/translate.lock'));
    lock.files[file] = textHash(older);
    writeLock(path.join(root, 'i18n/translate.lock'), lock);
    expect(lines(runCheck(root))).toEqual([`${file}: out of date: sync would write it differently. | run gco-i18n sync.`]);
  });

  it('a shipped language over the qualification threshold, naming the row', () => {
    const root = translatedFixture('web-only');
    // Written after the fixture's last sync, which would correct a count its entries do not give.
    const lock = readLock(path.join(root, 'i18n/translate.lock'));
    Object.assign(lock.languages, {
      ru: { keys: 100, failing: 6, lid: { ...cell, failed: 6 }, disputed: { ...cell, count: 1 } },
      fr: { keys: 100, failing: 4, lid: { ...cell, failed: 4 }, disputed: { ...cell, count: 4 } },
    });
    writeLock(path.join(root, 'i18n/translate.lock'), lock);
    expect(lines(runCheck(root))).toEqual([
      'i18n/ru.json: over the qualification threshold: 6 failing keys: 6 of 100 keys fail language-ID on balanced (fake fake-1). | omit ru in .gco.spec.json.',
    ]);
  });

  it('a "cannot" verdict is over the threshold whatever the counts', () => {
    const root = translatedFixture('web-only', {
      languages: { fr: { keys: 6, failing: 0, verdict: { ...cell, row: RETRY_ROW, value: 'cannot', reason: 'no data' } } },
    });
    expect(lines(runCheck(root))).toEqual([
      `i18n/fr.json: over the qualification threshold: a "cannot" verdict from ${RETRY_ROW} (fake fake-1): no data. | omit fr in .gco.spec.json, or reword the English it could not translate and run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --redo fr.`,
    ]);
  });

  it('ends the reading with one full stop when the verdict\'s own reason already ends a sentence', () => {
    const root = translatedFixture('web-only', {
      languages: { fr: { keys: 6, failing: 0, verdict: { ...cell, row: RETRY_ROW, value: 'cannot', reason: 'No data. ' } } },
    });
    expect(lines(runCheck(root))).toEqual([
      `i18n/fr.json: over the qualification threshold: a "cannot" verdict from ${RETRY_ROW} (fake fake-1): No data. | omit fr in .gco.spec.json, or reword the English it could not translate and run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --redo fr.`,
    ]);
  });

  it('invalid: identical to the English is refused on a model value, allowed on a "manual" one', () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'fr', 'home.title', 'Welcome to Nightale');
    expect(lines(runCheck(root))).toEqual([`i18n/fr.json home.title: invalid: identical to the English. | ${IDENTICAL('fr', 'home.title')}`]);
    const catalog = readJson<Record<string, unknown>>(root, 'i18n/fr.json');
    catalog['home.title'] = { message: 'Welcome to Nightale', manual: true };
    writeJson(root, 'i18n/fr.json', catalog);
    expect(lines(runCheck(root))).toEqual([]);
  });

  describe('identicalAllowed: a reviewed value may equal the English', () => {
    /** The web-only fixture with `fields` set on `home.title` in en.json. */
    const allowing = (fields: Record<string, unknown> = { identicalAllowed: true }): string => {
      const root = translatedFixture('web-only');
      const en = readJson<Record<string, Record<string, unknown>>>(root, 'i18n/en.json');
      Object.assign(en['home.title']!, fields);
      writeJson(root, 'i18n/en.json', en);
      return root;
    };

    it('accepts a reviewed model value equal to the English for a key that sets it', () => {
      const root = allowing();
      expect(lines(runCheck(root))).toEqual([]);
      translateWrite(root, 'fr', 'home.title', 'Welcome to Nightale');
      expect(lines(runCheck(root))).toEqual([]);
    });

    it('refuses it without the field, or with the field false', () => {
      for (const root of [translatedFixture('web-only'), allowing({ identicalAllowed: false })]) {
        translateWrite(root, 'fr', 'home.title', 'Welcome to Nightale');
        expect(lines(runCheck(root))).toEqual([`i18n/fr.json home.title: invalid: identical to the English. | ${IDENTICAL('fr', 'home.title')}`]);
      }
    });

    it('refuses an unreviewed model value equal to the English', () => {
      const root = allowing();
      translateWrite(root, 'fr', 'home.title', 'Welcome to Nightale', false);
      expect(lines(runCheck(root))).toEqual([
        `i18n/fr.json home.title: unreviewed: a model translation with no review record. | ${RETRANSLATE}`,
        `i18n/fr.json home.title: invalid: identical to the English. | ${IDENTICAL('fr', 'home.title', false)}`,
      ]);
    });

    it('refuses a model value equal to the English whose review ended disputed', () => {
      const root = allowing();
      translateWrite(root, 'fr', 'home.title', 'Welcome to Nightale');
      const file = path.join(root, 'i18n/translate.lock');
      const lock = readLock(file);
      const entry = lock.entries['fr']!['home.title']!;
      lock.entries['fr']!['home.title'] = { ...entry, review: { ...entry.review!, result: 'disputed', reason: 'German writes it München.' } };
      writeLock(file, lock);
      expect(lines(runCheck(root))).toEqual([`i18n/fr.json home.title: invalid: identical to the English. | ${IDENTICAL('fr', 'home.title', false)}`]);
    });

    it('still applies the script and length checks: an identical value in another script fails, in ru and in ja', () => {
      const root = allowing({ identicalAllowed: true, maxLength: 10 });
      translateWrite(root, 'ru', 'home.title', 'Welcome to Nightale');
      // The new maxLength makes the value stale as well; the validators still read it.
      expect(lines(runCheck(root)).filter((line) => line.startsWith('i18n/ru.json'))).toEqual([
        `i18n/ru.json home.title: stale: the English, its context or its limits changed. | ${RETRANSLATE}`,
        `i18n/ru.json home.title: invalid: 19 code points, over maxLength 10. | ${CORRECT}`,
        `i18n/ru.json home.title: invalid: has "W", which is not Cyrl script. | ${CORRECT}`,
      ]);
      const ja = copyFixture('web-only');
      const spec = readJson<{ i18n: { omit: string[] } }>(ja, '.gco.spec.json');
      spec.i18n.omit = spec.i18n.omit.filter((tag) => tag !== 'ja');
      writeJson(ja, '.gco.spec.json', spec);
      const en = readJson<Record<string, Record<string, unknown>>>(ja, 'i18n/en.json');
      en['home.title']!['identicalAllowed'] = true;
      writeJson(ja, 'i18n/en.json', en);
      runSync(ja);
      fill(ja);
      runSync(ja);
      translateWrite(ja, 'ja', 'home.title', 'Welcome to Nightale');
      expect(lines(runCheck(ja))).toEqual([`i18n/ja.json home.title: invalid: has "W", which is not Jpan script. | ${CORRECT}`]);
    });

    it('refuses a transliterated entry in a language derived from none', () => {
      const root = allowing();
      translateWrite(root, 'fr', 'home.title', 'Welcome to Nightale');
      const file = path.join(root, 'i18n/translate.lock');
      const lock = readLock(file);
      const { source, value } = lock.entries['fr']!['home.title']!;
      lock.entries['fr']!['home.title'] = { source, value, kind: 'transliterated' };
      writeLock(file, lock);
      expect(lines(runCheck(root))).toEqual([`i18n/fr.json home.title: invalid: identical to the English. | ${IDENTICAL('fr', 'home.title', false)}`]);
    });

    it('accepts a value equal to the English transliterated from the language it derives from; without the field the fix names the source', () => {
      const root = copyFixture('transliterated');
      const en = readJson<Record<string, Record<string, unknown>>>(root, 'i18n/en.json');
      en['place.city'] = { message: 'Madrid', context: 'A city name, in a list of data centre regions.', identicalAllowed: true };
      writeJson(root, 'i18n/en.json', en);
      runSync(root);
      for (const [tag, value] of [['sr', 'Мадрид'], ['sr-Latn', 'Madrid']] as const) {
        writeJson(root, `i18n/${tag}.json`, { ...readJson<Record<string, unknown>>(root, `i18n/${tag}.json`), 'place.city': value });
      }
      fill(root, { kinds: { 'sr-Latn': 'transliterated' } });
      runSync(root);
      expect(lines(runCheck(root))).toEqual([]);
      delete en['place.city']['identicalAllowed'];
      writeJson(root, 'i18n/en.json', en);
      expect(lines(runCheck(root))).toEqual([
        `i18n/sr-Latn.json place.city: invalid: identical to the English. | set "identicalAllowed": true on the key in i18n/en.json where sr-Latn writes it as the English, correct its value in i18n/sr.json, marking it "manual": true, and run gco-i18n translate --max-calls 0; or correct it here, marking it "manual": true.`,
      ]);
    });
  });

  it('unreviewed: a model value with no review is reported; the same key overridden by a "manual" value is not', () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'fr', 'home.title', 'Bienvenue sur Nightale', false);
    expect(lines(runCheck(root))).toEqual([
      `i18n/fr.json home.title: unreviewed: a model translation with no review record. | ${RETRANSLATE}`,
    ]);
    const catalog = readJson<Record<string, unknown>>(root, 'i18n/fr.json');
    catalog['home.title'] = { message: 'Bienvenue dans Nightale', manual: true };
    writeJson(root, 'i18n/fr.json', catalog);
    expect(lines(runCheck(root))).toEqual([]);
  });

  it('a pseudo-locale skips the script, identical and keep checks that a real language gets', () => {
    const root = translatedFixture('web-only');
    const tags = ['en-XA', 'ar-XB', 'fr'];
    // Identical to the English: refused in fr, allowed in en-XA and ar-XB.
    for (const tag of tags) translateWrite(root, tag, 'home.title', 'Welcome to Nightale');
    expect(lines(runCheck(root))).toEqual([`i18n/fr.json home.title: invalid: identical to the English. | ${IDENTICAL('fr', 'home.title')}`]);
    // Dropping the keep term: the same.
    for (const tag of tags) translateWrite(root, tag, 'home.title', 'Bienvenue');
    expect(lines(runCheck(root))).toEqual([`i18n/fr.json home.title: invalid: drops the keep term "Nightale". | ${CORRECT}`]);
    // Another script: refused in fr, allowed in en-XA.
    for (const tag of ['en-XA', 'fr']) translateWrite(root, tag, 'seo.home.title', 'Сказки на ночь');
    expect(lines(runCheck(root))).toEqual([
      `i18n/fr.json home.title: invalid: drops the keep term "Nightale". | ${CORRECT}`,
      `i18n/fr.json seo.home.title: invalid: has "С", which is not Latn script. | ${CORRECT}`,
    ]);
  });

  it('reports every class at once', () => {
    const root = translatedFixture('web-only');
    translateWrite(root, 'ru', 'legal.terms', undefined);
    translateWrite(root, 'fr', 'home.title', '');
    translateWrite(root, 'fr', 'home.greeting', 'Uryyb!', false);
    write(root, 'i18n/de.json', '{}\n');
    expect(lines(runCheck(root))).toEqual([
      `i18n/fr.json home.greeting: invalid: argument {name} of English is missing. | ${CORRECT}`,
      `i18n/fr.json home.title: empty. | ${RETRANSLATE}`,
      `i18n/fr.json home.greeting: unreviewed: a model translation with no review record. | ${RETRANSLATE}`,
      `i18n/ru.json legal.terms: missing. | ${RETRANSLATE}`,
      'i18n/de.json: orphan: no component ships this language. | delete i18n/de.json, or add de to the product set in .gco.spec.json.',
    ]);
  });
});
