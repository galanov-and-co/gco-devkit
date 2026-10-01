import { describe, expect, it } from 'vitest';

import { compileSource, compileTranslation } from './compile.js';
import type { SourceCatalog } from './compile.js';

const source = (messages: Record<string, string>): SourceCatalog =>
  Object.fromEntries(
    Object.entries(messages).map(([key, message]) => [
      key,
      { message, context: `CONTEXT-${key}`, manual: true, maxLength: 40, tone: 'warm' },
    ]),
  );

const EN = compileSource(
  source({
    title: 'Welcome',
    greeting: 'Hello, {name}!',
    items: '{count, plural, one {# item} other {# items}}',
    terms: 'Read the <terms>terms</terms>',
  }),
);

describe('compileSource', () => {
  it('compiles English to icu-minify’s form', () => {
    expect(EN.problems).toEqual([]);
    expect(EN.catalog).toEqual({
      title: 'Welcome',
      greeting: ['Hello, ', ['name'], '!'],
      items: [['count', 2, { one: [0, ' item'], other: [0, ' items'] }]],
      terms: ['Read the ', ['terms', 'terms']],
    });
  });

  it('strips the metadata: no context, manual or other field reaches the compiled output', () => {
    const json = JSON.stringify(EN.catalog);
    expect(json).not.toContain('CONTEXT-');
    expect(json).not.toMatch(/manual|maxLength|tone|warm/);
  });

  it('replaces named styles with their Intl options', () => {
    const styled = compileSource(
      source({ d: '{when, date, medium}', t: '{when, time, short}', p: '{n, number, percent}', i: '{n, number, integer}' }),
    );
    expect(styled.problems).toEqual([]);
    expect(styled.catalog).toEqual({
      d: [['when', 5, { dateStyle: 'medium' }]],
      t: [['when', 6, { timeStyle: 'short' }]],
      p: [['n', 4, { style: 'percent' }]],
      i: [['n', 4, { maximumFractionDigits: 0 }]],
    });
  });

  it('replaces a named style inside a plural branch and inside a tag', () => {
    const nested = compileSource(
      source({ b: '{n, plural, one {{r, number, percent}} other {x}}', g: '<b>{when, date, short}</b>' }),
    );
    expect(nested.problems).toEqual([]);
    expect(nested.catalog).toEqual({
      b: [['n', 2, { one: [['r', 4, { style: 'percent' }]], other: 'x' }]],
      g: [['b', ['when', 5, { dateStyle: 'short' }]]],
    });
  });

  it('writes a select’s options without a prototype, so a value such as constructor has no branch', () => {
    const { catalog } = compileSource(source({ role: '{role, select, admin {A} other {O}}' }));
    const [[, , options]] = catalog['role'] as [[string, number, object]];
    expect(Object.getPrototypeOf(options)).toBeNull();
  });

  it('keeps a __proto__ key as an entry like any other', () => {
    const en = JSON.parse('{"__proto__": {"message": "Hi {name}", "context": "c"}, "ok": {"message": "fine", "context": "c"}}') as SourceCatalog;
    const compiled = compileSource(en);
    expect(compiled.problems).toEqual([]);
    expect(Object.keys(compiled.catalog)).toEqual(['__proto__', 'ok']);
    expect(Object.keys(compiled.shapes)).toEqual(['__proto__', 'ok']);
    expect(JSON.parse(JSON.stringify(compiled.catalog))).toEqual(JSON.parse('{"__proto__": ["Hi ", ["name"]], "ok": "fine"}'));
  });

  it('refuses an unknown named style, unbalanced tags and ICU syntax errors', () => {
    const bad = compileSource(source({ style: '{n, number, weird}', open: '<b>x', close: 'x</b>', syntax: '{n, plural, one {x}}' }));
    expect(bad.catalog).toEqual({});
    expect(bad.problems).toEqual([
      { key: 'style', problem: 'does not compile: unknown style "weird" for {n}' },
      { key: 'open', problem: 'does not compile: UNCLOSED_TAG' },
      { key: 'close', problem: 'does not compile: UNMATCHED_CLOSING_TAG' },
      { key: 'syntax', problem: 'does not compile: MISSING_OTHER_CLAUSE' },
    ]);
  });

  it('refuses a message whose argument and tag share a name (PD-02)', () => {
    expect(compileSource(source({ k: '<b>{b}</b>' })).problems).toEqual([
      { key: 'k', problem: 'argument {b} and tag <b> share a name; rename one' },
    ]);
  });

  it('refuses an argument used as select and as number, plural, selectordinal, date or time', () => {
    const kinds = ['number', 'plural, other {x}', 'selectordinal, other {x}', 'date', 'time'];
    const messages = Object.fromEntries(kinds.map((kind, i) => [`k${String(i)}`, `{x, select, other {y}} {x, ${kind}}`]));
    const problems = compileSource(source(messages)).problems.map((p) => p.problem);
    expect(problems).toEqual([
      'argument {x} is used as select and number, which no value satisfies',
      'argument {x} is used as select and plural, which no value satisfies',
      'argument {x} is used as select and selectordinal, which no value satisfies',
      'argument {x} is used as select and date, which no value satisfies',
      'argument {x} is used as select and time, which no value satisfies',
    ]);
  });

  it('accepts an argument used plainly and as a number: its type is the intersection', () => {
    expect(compileSource(source({ k: '{n} {n, number}' })).problems).toEqual([]);
  });

  it('refuses a plural category English never selects', () => {
    expect(compileSource(source({ k: '{n, plural, few {x} other {y}}' })).problems).toEqual([
      { key: 'k', problem: 'plural {n} has "few", which en never selects (one, other)' },
    ]);
  });
});

describe('compileTranslation', () => {
  it('compiles a translation given bare or with metadata, and strips the metadata', () => {
    const fr = compileTranslation(
      {
        title: 'Bienvenue',
        greeting: { message: 'Bonjour, {name} !', context: 'CONTEXT-fr' },
        items: '{count, plural, one {# article} many {# d’articles} other {# articles}}',
        terms: 'Lisez les <terms>conditions</terms>',
      },
      { locale: 'fr', source: EN },
    );
    expect(fr.problems).toEqual([]);
    expect(fr.catalog['greeting']).toEqual(['Bonjour, ', ['name'], ' !']);
    expect(JSON.stringify(fr.catalog)).not.toContain('CONTEXT-');
  });

  it('refuses a `one` variant in a plurals: other language, and accepts `other` alone', () => {
    const one = compileTranslation(
      { title: 'Nau mai', greeting: 'Kia ora {name}', items: '{count, plural, one {# x} other {# y}}', terms: '<terms>x</terms>' },
      { locale: 'mi', source: EN },
    );
    expect(one.problems).toEqual([
      { key: 'items', problem: 'plural {count} has "one"; mi is plurals: other and takes only "other" and exact =N' },
    ]);
    const other = compileTranslation(
      { title: 'Nau mai', greeting: 'Kia ora {name}', items: '{count, plural, other {# y}}', terms: '<terms>x</terms>' },
      { locale: 'mi', source: EN },
    );
    expect(other.problems).toEqual([]);
  });

  it('keeps an exact =N variant in a plurals: other language and still refuses `one` (PD-97)', () => {
    const exact = compileTranslation(
      { title: 'a', greeting: '{name}', items: '{count, plural, =0 {none} =1 {single} other {# y}}', terms: '<terms>x</terms>' },
      { locale: 'ace', source: EN },
    );
    expect(exact.problems).toEqual([]);
    const one = compileTranslation(
      { title: 'a', greeting: '{name}', items: '{count, plural, =0 {none} one {# x} other {# y}}', terms: '<terms>x</terms>' },
      { locale: 'ace', source: EN },
    );
    expect(one.problems).toEqual([
      { key: 'items', problem: 'plural {count} has "one"; ace is plurals: other and takes only "other" and exact =N' },
    ]);
  });

  it('refuses a missing translation, an extra key, a changed argument and a changed tag', () => {
    const bad = compileTranslation(
      { title: 'x', greeting: 'Salut {nom}', items: '{count, plural, one {#} other {#}}', terms: '<t>x</t>', extra: 'y' },
      { locale: 'fr', source: EN },
    );
    expect(bad.problems).toEqual([
      { key: 'greeting', problem: 'argument {nom} is not in English' },
      { key: 'greeting', problem: 'argument {name} of English is missing' },
      { key: 'terms', problem: 'tags <t> differ from English\'s <terms>' },
      { key: 'extra', problem: 'is not in English' },
    ]);
    const missing = compileTranslation({ title: 'x' }, { locale: 'fr', source: EN });
    expect(missing.problems.map((p) => `${p.key} ${p.problem}`)).toEqual([
      'greeting has no translation',
      'items has no translation',
      'terms has no translation',
    ]);
  });

  it('finds a missing key beside an extra one, and reads English’s keys as its own, not Object’s', () => {
    const swapped = compileTranslation(
      { title: 'x', greeting: 'Salut {name}', items: '{count, plural, one {#} other {#}}', toString: 'y' },
      { locale: 'fr', source: EN },
    );
    expect(swapped.problems.map((p) => `${p.key} ${p.problem}`)).toEqual([
      'toString is not in English',
      'terms has no translation',
    ]);
  });

  it('refuses an argument used under another kind than English’s', () => {
    const bad = compileTranslation(
      { title: 'x', greeting: '{name, number}', items: '{count, plural, other {#}}', terms: '<terms>x</terms>' },
      { locale: 'fr', source: EN },
    );
    expect(bad.problems).toEqual([{ key: 'greeting', problem: 'argument {name} is number; English has argument' }]);
  });
});
