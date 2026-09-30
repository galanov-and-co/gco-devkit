import { parse } from '@formatjs/icu-messageformat-parser';
import { describe, expect, it } from 'vitest';

import { compileSource, compileTranslation } from './compile.js';
import type { SourceCatalog } from './compile.js';
import { PSEUDO_SENTINEL, pseudoLocalize } from './pseudo.js';

const MESSAGES: Readonly<Record<string, string>> = {
  plain: 'Welcome to Nightale',
  greeting: 'Hello, {name}!',
  plural: '{count, plural, one {# story} other {# stories}}',
  tags: 'Read the <link>terms</link> (and [notes]) before you start.',
  select: '{gender, select, female {She reads} male {He reads} other {They read}}',
  ordinal: '{place, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}',
  styled: 'Due {when, date, short}: {amount, number, ::currency/EUR} at {rate, number, percent}',
  quotes: "It's '{literal}' and ''{name}''",
  pound: "{count, plural, other {# of '#' items}}",
  bare: '{name}',
};

const source = (messages: Readonly<Record<string, string>>): SourceCatalog =>
  Object.fromEntries(Object.entries(messages).map(([key, message]) => [key, { message, context: key }]));
const EN = compileSource(source(MESSAGES));

/** The parse tree without literal values or locations: what a transform must keep. */
function structure(message: string): unknown {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip).filter((v) => v !== undefined);
    if (value === null || typeof value !== 'object') return value;
    const node = value as Record<string, unknown>;
    if (node['type'] === 0) return undefined;
    return Object.fromEntries(Object.entries(node).filter(([k]) => k !== 'location').map(([k, v]) => [k, strip(v)]));
  };
  return strip(parse(message));
}

describe('pseudoLocalize', () => {
  for (const tag of ['en-XA', 'ar-XB'] as const) {
    it(`${tag}: every message keeps its placeholders, tags and ICU structure, compiles, and opens with the sentinel`, () => {
      const pseudo = Object.fromEntries(Object.entries(MESSAGES).map(([key, message]) => [key, pseudoLocalize(message, tag)]));
      expect(compileTranslation(pseudo, { locale: tag, source: EN }).problems).toEqual([]);
      for (const [key, message] of Object.entries(MESSAGES)) {
        const out = pseudo[key] as string;
        expect(out.startsWith(PSEUDO_SENTINEL)).toBe(true);
        if (tag === 'en-XA' || key !== 'ordinal') expect(structure(out)).toEqual(structure(message));
      }
    });
  }

  it('en-XA accents the literal letters, brackets the message and pads it by about 30%', () => {
    expect(pseudoLocalize('Hello, {name}!', 'en-XA')).toBe(`${PSEUDO_SENTINEL}[Ĥéļļö, {name}! one]`);
    const long = pseudoLocalize('Bedtime stories for every night of the week', 'en-XA');
    const letters = 'Bedtimestoriesforeverynightoftheweek'.length;
    const padding = (long.match(/ ([a-z ]+)\]$/)?.[1] ?? '').length;
    expect(padding).toBeGreaterThanOrEqual(Math.ceil(letters * 0.3));
    expect(padding).toBeLessThan(Math.ceil(letters * 0.3) + 10);
  });

  it('en-XA leaves keep terms, placeholders and quoted apostrophes as they are', () => {
    expect(pseudoLocalize("Welcome to Nightale, {name}'s home", 'en-XA', { keep: ['Nightale'] })).toBe(
      `${PSEUDO_SENTINEL}[Ŵéļçöɱé ţö Nightale, {name}'š ĥöɱé one two]`,
    );
  });

  it('ar-XB forces each literal run right to left, mirrors bracket pairs and wraps the message in RLM marks', () => {
    expect(pseudoLocalize('See (all) [notes] for {name}', 'ar-XB')).toBe(
      `${PSEUDO_SENTINEL}\u200F\u202ESee )all( ]notes[ for \u202C{name}\u200F`,
    );
  });

  it('ar-XB drops the plural variants Arabic never selects, as the compiler requires', () => {
    expect(pseudoLocalize('{place, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}', 'ar-XB')).toBe(
      `${PSEUDO_SENTINEL}\u200F{place, selectordinal, other {#\u202Eth\u202C}}\u200F`,
    );
    expect(pseudoLocalize('{n, plural, =0 {none} one {# item} other {# items}}', 'ar-XB')).toContain('=0 {');
  });

  it('the same message gives the same text: the transform is fixed', () => {
    for (const message of Object.values(MESSAGES)) expect(pseudoLocalize(message, 'en-XA')).toBe(pseudoLocalize(message, 'en-XA'));
  });

  it('refuses a message that is not ICU', () => {
    expect(() => pseudoLocalize('{count, plural, one {#}', 'en-XA')).toThrow();
  });
});
