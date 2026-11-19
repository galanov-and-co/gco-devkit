import { describe, expect, it } from 'vitest';

import { compileSource } from '../build/compile.js';
import { languageNames } from '../build/language-names.js';
import { MissingMessageError } from '../shared/errors.js';
import { formattersFor } from '../shared/formatters.js';
import { toLocaleTag } from '../shared/locale.js';
import { createT } from '../shared/t.js';
import type { T } from '../shared/t.js';
import { LANGUAGES } from './languages.js';
import { pickerRows } from './picker-rows.js';

const SHIPPED = ['en', 'ar', 'de', 'ht', 'ja', 'zh-Hant', 'en-XA', 'ar-XB'];

/** A page's `t` over the names sync merges into its built catalog: `language.<tag>` and `language.fallback`. */
function pageT(page: string, shipped: readonly string[] = SHIPPED): T {
  const { names, fallback } = languageNames(page, shipped);
  const messages = { ...names, fallback: fallback.join(' ') };
  const source = Object.fromEntries(
    Object.entries(messages).map(([key, message]) => [`language.${key}`, { message, context: key }]),
  );
  const { catalog, problems } = compileSource(source);
  expect(problems).toEqual([]);
  const locale = toLocaleTag(page);
  return createT(catalog, { locale, formatters: formattersFor(locale), timeZone: 'UTC' });
}

const nativeName = (code: string): string => LANGUAGES.find((language) => language.code === code)?.nativeName ?? '';

describe('pickerRows', () => {
  it('gives each shipped language its own name, its name in the page language, its direction and whether it is current', () => {
    const rows = pickerRows({ page: 'de', shipped: SHIPPED, t: pageT('de') });
    expect(rows.find((row) => row.tag === 'ar')).toEqual({
      tag: 'ar',
      own: nativeName('ar'),
      name: 'Arabisch',
      dir: 'rtl',
      current: false,
    });
    expect(rows.find((row) => row.tag === 'de')).toEqual({ tag: 'de', own: 'Deutsch', name: 'Deutsch', dir: 'ltr', current: true });
    expect(rows.filter((row) => row.current).map((row) => row.tag)).toEqual(['de']);
  });

  it('drops the pseudo-locales, and marks no row current on a pseudo-locale page', () => {
    for (const page of ['de', 'en-XA', 'ar-XB']) {
      const rows = pickerRows({ page, shipped: SHIPPED, t: pageT(page) });
      expect(rows.map((row) => row.tag).sort()).toEqual(['ar', 'de', 'en', 'ht', 'ja', 'zh-Hant']);
    }
    expect(pickerRows({ page: 'en-XA', shipped: SHIPPED, t: pageT('en-XA') }).some((row) => row.current)).toBe(false);
  });

  it('marks nameLang en on exactly the rows the page names in English: every row on a page without CLDR data', () => {
    const ht = pickerRows({ page: 'ht', shipped: SHIPPED, t: pageT('ht') });
    expect(ht.every((row) => row.nameLang === 'en')).toBe(true);
    expect(ht.find((row) => row.tag === 'de')?.name).toBe('German');
    const de = pickerRows({ page: 'de', shipped: SHIPPED, t: pageT('de') });
    expect(de.filter((row) => 'nameLang' in row)).toEqual([]);
    const azb = pickerRows({ page: 'en', shipped: ['en', 'azb'], t: pageT('en', ['en', 'azb']) });
    expect(Object.fromEntries(azb.map((row) => [row.tag, row.nameLang]))).toEqual({ azb: 'en', en: undefined });
  });

  it('orders the rows by their own names under the root collation, the same on every page', () => {
    const orders = ['en', 'de', 'ar', 'ht', 'ja', 'en-XA'].map((page) =>
      pickerRows({ page, shipped: SHIPPED, t: pageT(page) }).map((row) => row.tag),
    );
    // English collation is CLDR's root, and unlike 'und' it never resolves to the host's default locale.
    const expected = SHIPPED.filter((tag) => !tag.includes('-X'))
      .map((tag) => [tag, nativeName(tag)] as const)
      .sort(([, a], [, b]) => new Intl.Collator('en').compare(a, b))
      .map(([tag]) => tag);
    for (const order of orders) expect(order).toEqual(expected);
  });

  it('gives each row an href from hrefFor only when hrefFor is given', () => {
    const linked = pickerRows({ page: 'en', shipped: SHIPPED, t: pageT('en'), hrefFor: (tag) => `/${tag}/about/` });
    expect(linked.find((row) => row.tag === 'zh-Hant')?.href).toBe('/zh-Hant/about/');
    const pressed = pickerRows({ page: 'en', shipped: SHIPPED, t: pageT('en') });
    expect(pressed.some((row) => 'href' in row)).toBe(false);
  });

  it("throws when the page's catalog lacks a shipped language's name, never drawing the key", () => {
    expect(() => pickerRows({ page: 'en', shipped: [...SHIPPED, 'fr'], t: pageT('en') })).toThrow(MissingMessageError);
  });

  it('refuses a shipped tag outside the registry, naming it', () => {
    expect(() => pickerRows({ page: 'en', shipped: ['en', 'de-DE'], t: pageT('en', ['en']) })).toThrow(/"de-DE"/);
  });
});
