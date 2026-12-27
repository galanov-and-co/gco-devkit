import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { readLock, writeLock } from '../src/lock/format.js';
import { sourceHash, valueHash } from '../src/lock/hash.js';
import { preflight } from '../src/preflight/index.js';
import { LOCK_FILE, readProduct } from '../src/product.js';
import { sync } from '../src/sync/index.js';
import { copyFixture, lines, read, readJson, runCheck, runPreflight, runSync, translatedFixture, translateWrite, writeJson } from './helpers.js';

type English = Record<string, Record<string, unknown> & { message: string; context: string }>;
type Catalog = Record<string, unknown>;

const KEY = 'brand.name';
const TAGS = ['fr', 'ru', 'en-XA', 'ar-XB'];
const NO_MODEL = 'run gco-i18n translate --max-calls 0.';
const WITH_MODEL = 'run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>.';

const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));
const catalog = (root: string, tag: string): Catalog => readJson(root, `i18n/${tag}.json`);
const editEnglish = (root: string, edit: (en: English) => void): void => {
  const en = readJson<English>(root, 'i18n/en.json');
  edit(en);
  writeJson(root, 'i18n/en.json', en);
};
const editCatalog = (root: string, tag: string, edit: (values: Catalog) => void): void => {
  const values = catalog(root, tag);
  edit(values);
  writeJson(root, `i18n/${tag}.json`, values);
};
const without = (values: Record<string, unknown>, key: string): Record<string, unknown> => Object.fromEntries(Object.entries(values).filter(([k]) => k !== key));

describe('sync: the copies of the translate: false texts', () => {
  it('writes each into every language and the lock, and no other text', () => {
    const root = copyFixture('web-only');
    const { written } = runSync(root);
    const source = sourceHash(readJson<English>(root, 'i18n/en.json')[KEY]!);
    for (const tag of TAGS) {
      expect(catalog(root, tag)).toEqual({ [KEY]: 'Nightale' });
      expect(lockOf(root).entries[tag]).toEqual({ [KEY]: { kind: 'copy', source, value: valueHash('Nightale') } });
      expect(readJson(root, `website/public/_i18n/${tag}.json`)).toHaveProperty([KEY]);
      expect(written.filter((file) => file === `i18n/${tag}.json`)).toHaveLength(1);
    }
    expect(runSync(root).written).toEqual([]);
  });

  it('a scoped run writes them for the whole product', () => {
    const root = copyFixture('web-mobile-worker');
    const product = readProduct(root);
    const { ready } = preflight(product, 'sync');
    sync(product, ready!, { components: ['website'] });
    const tags = ready!.languages.filter((tag) => tag !== 'en');
    expect(tags.filter((tag) => catalog(root, tag)[KEY] !== 'Nightale')).toEqual([]);
  });

  it('a changed English is copied again and leaves the product ready to commit; every other value and entry stays', () => {
    const root = translatedFixture('web-only');
    const before = Object.fromEntries(TAGS.map((tag) => [tag, { values: catalog(root, tag), entries: lockOf(root).entries[tag]! }]));
    editEnglish(root, (en) => {
      en[KEY]!.message = 'Nightale Stories';
    });
    expect(lines(runCheck(root)).filter((line) => line.startsWith('i18n/fr.json'))).toEqual([
      `i18n/fr.json ${KEY}: stale: the English, its context or its limits changed. | run gco-i18n sync.`,
      `i18n/fr.json ${KEY}: invalid: translate is false, so it must equal the English. | run gco-i18n sync.`,
    ]);
    runSync(root);
    for (const tag of TAGS) {
      expect(catalog(root, tag)).toEqual({ ...before[tag]!.values, [KEY]: 'Nightale Stories' });
      expect(Object.keys(catalog(root, tag))).toEqual(Object.keys(before[tag]!.values));
      expect(without(lockOf(root).entries[tag]!, KEY)).toEqual(without(before[tag]!.entries, KEY));
    }
    expect(lines(runCheck(root))).toEqual([]);
    expect(runSync(root).written).toEqual([]);
  });

  it('a changed context alone records the copy again and leaves the catalogs as they are', () => {
    const root = translatedFixture('web-only');
    editEnglish(root, (en) => {
      en[KEY]!.context = 'The product, by name.';
    });
    const files = runSync(root).written;
    expect(files).toContain(LOCK_FILE);
    expect(files.filter((file) => TAGS.some((tag) => file === `i18n/${tag}.json`))).toEqual([]);
    expect(lines(runCheck(root))).toEqual([]);
  });

  it('a text newly marked translate: false replaces its translations; one no longer marked is left for translate', () => {
    const root = translatedFixture('web-only');
    editEnglish(root, (en) => {
      en['home.title']!['translate'] = false;
      delete en[KEY]!['translate'];
    });
    runSync(root);
    expect(TAGS.map((tag) => catalog(root, tag)['home.title'])).toEqual(TAGS.map(() => 'Welcome to Nightale'));
    expect(TAGS.map((tag) => lockOf(root).entries[tag]?.[KEY]?.kind)).toEqual(TAGS.map(() => 'copy'));
  });

  it('a catalog whose other values translate has not recorded is not refused as a hand edit after it', () => {
    const root = copyFixture('web-only');
    runSync(root);
    editCatalog(root, 'fr', (values) => {
      values['home.title'] = 'Bienvenue sur Nightale';
    });
    runSync(root);
    expect(runPreflight(root, 'sync')).toEqual([]);
    expect(lines(runCheck(root))).toContain(`i18n/fr.json home.title: stale: not recorded in translate.lock. | ${WITH_MODEL}`);
  });

  it('a run cut short between the catalogs and the lock is finished by the next', () => {
    const root = translatedFixture('web-only');
    const en = Object.keys(readJson(root, 'i18n/en.json'));
    const held = catalog(root, 'fr');
    translateWrite(root, 'fr', KEY, undefined);
    writeJson(root, 'i18n/fr.json', Object.fromEntries(en.map((key) => [key, held[key]])));
    runSync(root);
    const whole = [read(root, 'i18n/fr.json'), read(root, LOCK_FILE)];
    // A copy with no entry, and an entry with no copy.
    const lock = lockOf(root);
    lock.entries['fr'] = without(lock.entries['fr']!, KEY) as (typeof lock.entries)[string];
    writeLock(path.join(root, LOCK_FILE), lock);
    expect(lines(runCheck(root))).toEqual([`i18n/fr.json ${KEY}: stale: not recorded in translate.lock. | run gco-i18n sync.`]);
    runSync(root);
    expect([read(root, 'i18n/fr.json'), read(root, LOCK_FILE)]).toEqual(whole);
    editCatalog(root, 'fr', (values) => {
      delete values[KEY];
    });
    expect(lines(runCheck(root))).toEqual([`i18n/fr.json ${KEY}: missing. | run gco-i18n sync.`]);
    runSync(root);
    expect([read(root, 'i18n/fr.json'), read(root, LOCK_FILE)]).toEqual(whole);
  });

  it.each(['fr', 'en-XA'])('a copy edited by hand in %s is refused, and the fix named puts the English back', (tag) => {
    const root = translatedFixture('web-only');
    editCatalog(root, tag, (values) => {
      values[KEY] = 'Nuitale';
    });
    const file = `i18n/${tag}.json`;
    expect(lines(runPreflight(root, 'sync'))).toEqual([
      `${file}: edited by hand (${KEY}); it is "translate": false, so sync copies it from English. | delete ${KEY} from ${file}, then run gco-i18n sync, which writes each from English.`,
    ]);
    editCatalog(root, tag, (values) => {
      delete values[KEY];
    });
    runSync(root);
    expect(catalog(root, tag)[KEY]).toBe('Nightale');
    expect(lines(runCheck(root))).toEqual([]);
  });

  it('replaces a value marked manual, which the preflight refuses in a pseudo-locale', () => {
    const root = translatedFixture('web-only');
    const mark = (tag: string): void =>
      editCatalog(root, tag, (values) => {
        values[KEY] = { message: 'Nuitale', manual: true };
      });
    mark('fr');
    runSync(root);
    expect(catalog(root, 'fr')[KEY]).toBe('Nightale');
    expect(lines(runCheck(root))).toEqual([]);
    mark('en-XA');
    expect(lines(runPreflight(root, 'sync'))[0]).toContain(`i18n/en-XA.json: marks ${KEY} "manual": true;`);
  });

  it('keeps the key order of a catalog that is not in the order of the English', () => {
    const root = translatedFixture('web-only');
    const turned = Object.fromEntries(Object.entries(catalog(root, 'fr')).reverse());
    expect(Object.keys(turned)).not.toEqual(Object.keys(readJson(root, 'i18n/en.json')).filter((key) => key in turned));
    writeJson(root, 'i18n/fr.json', turned);
    editEnglish(root, (en) => {
      en[KEY]!.message = 'Nightale Stories';
    });
    runSync(root);
    expect(Object.entries(catalog(root, 'fr'))).toEqual(Object.entries({ ...turned, [KEY]: 'Nightale Stories' }));
  });

  it.each(['fr', 'en-XA'])('a text without the mark, edited in %s to equal the English, stays refused', (tag) => {
    const root = translatedFixture('web-only');
    const before = read(root, LOCK_FILE);
    editCatalog(root, tag, (values) => {
      values['home.title'] = readJson<English>(root, 'i18n/en.json')['home.title']!.message;
    });
    expect(lines(runPreflight(root, 'sync'))[0]).toContain(`i18n/${tag}.json: edited by hand (home.title); translate owns this file.`);
    expect(() => runSync(root)).toThrow(/edited by hand/);
    expect(read(root, LOCK_FILE)).toBe(before);
  });

  it('a deleted translation stays refused', () => {
    const root = translatedFixture('web-only');
    editCatalog(root, 'fr', (values) => {
      delete values['home.title'];
    });
    expect(lines(runPreflight(root, 'sync'))[0]).toMatch(/^i18n\/fr\.json: deletes home\.title, which English still has/);
  });

  it('check names sync for a copy, the run without a model for a pseudo-locale, and the go-ahead run for a translation', () => {
    const root = copyFixture('web-only');
    runSync(root);
    for (const tag of TAGS) writeJson(root, `i18n/${tag}.json`, {});
    const report = lines(runCheck(root));
    for (const tag of TAGS) expect(report).toContain(`i18n/${tag}.json ${KEY}: missing. | run gco-i18n sync.`);
    for (const tag of ['en-XA', 'ar-XB']) expect(report).toContain(`i18n/${tag}.json home.title: missing. | ${NO_MODEL}`);
    for (const tag of ['fr', 'ru']) expect(report).toContain(`i18n/${tag}.json home.title: missing. | ${WITH_MODEL}`);
  });
});
