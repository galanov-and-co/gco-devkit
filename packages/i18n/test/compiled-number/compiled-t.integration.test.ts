/**
 * What `t` formats on a page that registers the compiled number formatter (README "Format data a runtime lacks"):
 * the declared type only. A plural's `#` and `{n, number}` build a number formatter with no options, which the
 * compiled class was not compiled for, so they throw. The page module is imported with `document` defined, as in a
 * browser; this file's process keeps it registered, so no other test shares it.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { compileSource, compileTranslation } from '../../src/build/compile.js';
import { writeCompiledNumber } from '../../src/build/compiled-number.js';
import { createT, formatNumber, formattersFor, toLocaleTag } from '../../src/index.js';
import { DECLARED } from './entries.ts';

const out = mkdtempSync(path.join(tmpdir(), 'i18n-compiled-t-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

const MESSAGES = {
  items: '{count, plural, one {# item} other {# items}}',
  number: '{n, number}',
  integer: '{n, number, integer}',
};

function hyT(): (key: string, params: object) => string {
  const source = compileSource(Object.fromEntries(Object.entries(MESSAGES).map(([key, message]) => [key, { message, context: key }])));
  const { catalog, problems } = compileTranslation(MESSAGES, { locale: 'hy', source });
  expect(problems).toEqual([]);
  const locale = toLocaleTag('hy');
  return createT(catalog, { locale, formatters: formattersFor(locale), timeZone: 'UTC' }) as unknown as (key: string, params: object) => string;
}

describe('t on a page with the compiled number formatter (hy)', () => {
  let before: string;
  beforeAll(async () => {
    before = hyT()('items', { count: 3 });
    const [file] = writeCompiledNumber(['hy'], DECLARED, out);
    const index = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/index.ts');
    const module = path.join(out, 'hy.mjs');
    writeFileSync(module, readFileSync(file!, 'utf8').replace("'@galanov-and-co/i18n'", JSON.stringify(index)));
    (globalThis as { document?: unknown }).document = {};
    try {
      await import(pathToFileURL(module).href);
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  });

  it('formats the declared type: formatNumber with its options, and {n, number, integer}', () => {
    expect(formatNumber(1234567, toLocaleTag('hy'), DECLARED[0]!.options)).toBe('1 234 567');
    expect(hyT()('integer', { n: 1234567 })).toContain('1 234 567');
  });

  it('refuses a plural’s # and {n, number}: each builds a formatter with no options', () => {
    // Control: before the module registered, the plural formatted.
    expect(before).toContain('3');
    expect(() => hyT()('items', { count: 3 })).toThrow(/hy: no compiled formatter for \{\}/);
    expect(() => hyT()('number', { n: 3 })).toThrow(/hy: no compiled formatter for \{\}/);
  });
});
