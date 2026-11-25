/**
 * `identicalAllowed` (gco-devkit#1580): a key that sets it takes a model value equal to the English, through the normal
 * review, recorded reviewed; language-ID does not read that value, which carries none of the language's own text.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { readLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import { fakeClient, fakeTranslation } from '../../src/translate/client.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, lines, readJson, runCheck, runSync, writeJson } from '../helpers.js';
import { CELLS, fakeLid, KEEP } from './prompts.js';

const CITY = 'Frankfurt';

/** `fixture` with a city-name key, `identicalAllowed` set when `allowed`, synced. */
function withCity(fixture: string, allowed: boolean): string {
  const root = copyFixture(fixture);
  const en = readJson<Record<string, Record<string, unknown>>>(root, 'i18n/en.json');
  en['place.city'] = { message: CITY, context: 'A city name, in a list of data centre regions.', ...(allowed ? { identicalAllowed: true } : {}) };
  writeJson(root, 'i18n/en.json', en);
  runSync(root);
  return root;
}

/** A translator that keeps the city's name and translates the rest. */
const keepsTheName = () =>
  fakeClient({ keep: KEEP, translate: (item, request) => ({ message: item.key === 'place.city' ? CITY : fakeTranslation(item.english, request.language, KEEP) }) });

describe('identicalAllowed', () => {
  it('translate writes a reviewed model value equal to the English, and check passes it', async () => {
    const root = withCity('web-only', true);
    const result = await translate(root, { client: keepsTheName(), cells: CELLS, only: ['fr'] });
    expect(result.languages['fr']?.failed).toEqual([]);
    expect(readJson<Record<string, string>>(root, 'i18n/fr.json')['place.city']).toBe(CITY);
    expect(readLock(path.join(root, LOCK_FILE)).entries['fr']?.['place.city']).toMatchObject({ kind: 'model', review: { result: 'pass' } });
    expect(lines(runCheck(root)).filter((line) => line.startsWith('i18n/fr.json'))).toEqual([]);
  });

  it('without the field, translate does not write it', async () => {
    const root = withCity('web-only', false);
    const result = await translate(root, { client: keepsTheName(), cells: CELLS, only: ['fr'] });
    expect(result.languages['fr']?.failed).toEqual([{ key: 'place.city', reason: 'identical to the English' }]);
    expect(readJson<Record<string, string>>(root, 'i18n/fr.json')['place.city']).toBeUndefined();
  });

  it('language-ID does not read a value equal to the English, so it cannot read it as English', async () => {
    const root = withCity('tier3', true);
    const lid = fakeLid('gn', (text) => (text.includes(CITY) ? 'eng_Latn' : undefined));
    const result = await translate(root, { client: keepsTheName(), cells: CELLS, only: ['gn'], lid });
    expect(readJson<Record<string, string>>(root, 'i18n/gn.json')['place.city']).toBe(CITY);
    expect(lid.texts.length).toBeGreaterThan(0);
    for (const text of lid.texts) expect(text).not.toContain(CITY);
    expect(result.languages['gn']?.lid).toEqual([]);
    expect(readLock(path.join(root, LOCK_FILE)).entries['gn']?.['place.city']).not.toHaveProperty('lid');
  });
});
