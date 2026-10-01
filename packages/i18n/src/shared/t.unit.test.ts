import { describe, expect, it } from 'vitest';

import { compileSource, compileTranslation } from '../build/compile.js';
import type { SourceCatalog } from '../build/compile.js';
import { toAsciiDigits } from './digits.js';
import { MissingMessageError, MissingParamError, UnmappedTagError } from './errors.js';
import { formattersFor } from './formatters.js';
import { toLocaleTag } from './locale.js';
import { createT, stripIsolates } from './t.js';
import type { CompiledCatalog, T } from './t.js';

const FSI = '⁨';
const PDI = '⁩';

/** English messages compiled by `./build`, as `sync` writes them. */
const sourceOf = (messages: Record<string, string>): SourceCatalog =>
  Object.fromEntries(Object.entries(messages).map(([key, message]) => [key, { message, context: `context of ${key}` }]));

function compiled(messages: Record<string, string>): CompiledCatalog {
  const { catalog, problems } = compileSource(sourceOf(messages));
  expect(problems).toEqual([]);
  return catalog;
}

/** A translation of `messages` into `code`, compiled against an English with the same arguments. */
function translated(code: string, messages: Record<string, string>): CompiledCatalog {
  const english = Object.fromEntries(Object.keys(messages).map((key) => [key, '{n, plural, other {#}}']));
  const { catalog, problems } = compileTranslation(messages, { locale: code, source: compileSource(sourceOf(english)) });
  expect(problems).toEqual([]);
  return catalog;
}

/** `t` loosely typed: these tests call keys the package's empty `Register` does not know. */
type LooseT = ((key: string, params?: object) => string) & {
  html(key: string, params?: object, tags?: Record<string, (inner: string) => string>): string;
  locale: string;
};

function tFor(code: string, catalog: CompiledCatalog): LooseT {
  const locale = toLocaleTag(code);
  const t: T = createT(catalog, { locale, formatters: formattersFor(locale), timeZone: 'UTC' });
  return t as unknown as LooseT;
}

const EN = compiled({
  greeting: '{name}!',
  plain: 'No arguments, no isolates.',
  two: '{first} and {second}',
  count: '{count, plural, =0 {no tales} one {# tale} other {# tales}}',
  nested: '{count, plural, one {{name} has # tale} other {{name} has # tales}}',
  when: 'On {when, date, long}',
  tagged: 'Read the <terms>Terms & Conditions</terms>, {name}.',
  bold: 'A <strong>bold</strong> move by {name}',
  italicArg: 'Said <em>{i}</em>',
});
const en = tFor('en', EN);

describe('t', () => {
  it('wraps an interpolated value in FSI…PDI: "{name}!" with "Bob (admin)" is "\\u2068Bob (admin)\\u2069!"', () => {
    expect(en('greeting', { name: 'Bob (admin)' })).toBe('⁨Bob (admin)⁩!');
  });

  it('control: a message with no argument is byte-identical to its catalog text', () => {
    expect(EN['plain']).toBe('No arguments, no isolates.');
    expect(en('plain')).toBe(EN['plain']);
  });

  it('isolates each argument, a formatted date and a plural count', () => {
    expect(en('two', { first: 'a', second: 'b' })).toBe(`${FSI}a${PDI} and ${FSI}b${PDI}`);
    expect(en('count', { count: 3 })).toBe(`${FSI}3${PDI} tales`);
    expect(en('count', { count: 0 })).toBe('no tales');
    expect(en('nested', { count: 1, name: 'Ada' })).toBe(`${FSI}Ada${PDI} has ${FSI}1${PDI} tale`);
    expect(en('when', { when: Date.UTC(2026, 0, 15) })).toBe(`On ${FSI}January 15, 2026${PDI}`);
  });

  it('keeps a tag’s words as plain text and drops the tag', () => {
    expect(en('tagged', { name: 'Ada' })).toBe(`Read the Terms & Conditions, ${FSI}Ada${PDI}.`);
  });

  it('throws MissingMessageError naming the key and locale for a key the catalog lacks', () => {
    expect(() => en('no.such.key')).toThrow(MissingMessageError);
    expect(() => en('no.such.key')).toThrow('No message "no.such.key" in the en catalog');
  });

  it('throws MissingMessageError for a key only Object.prototype has, in a catalog read back from JSON', () => {
    const plain = tFor('en', JSON.parse(JSON.stringify(EN)) as CompiledCatalog);
    expect(Object.getPrototypeOf(JSON.parse(JSON.stringify(EN)))).toBe(Object.prototype);
    expect(() => plain('toString')).toThrow(MissingMessageError);
    expect(() => plain('constructor')).toThrow('No message "constructor" in the en catalog');
    expect(() => en('toString')).toThrow(MissingMessageError);
  });

  it('takes other for a select value that names an Object.prototype member', () => {
    const role = tFor('en', compiled({ role: '{role, select, admin {A} other {O}}' }));
    expect(['admin', 'constructor', 'toString', '__proto__', 'hasOwnProperty'].map((r) => role('role', { role: r }))).toEqual([
      'A',
      'O',
      'O',
      'O',
      'O',
    ]);
  });

  it('takes other for such a value in a catalog read back from JSON, as a Worker reads it', () => {
    const catalog = JSON.parse(JSON.stringify(compiled({ role: '{role, select, admin {A} other {O}}' }))) as CompiledCatalog;
    expect(tFor('en', catalog)('role', { role: 'constructor' })).toBe('O');
  });

  it('throws MissingParamError for an omitted parameter, one used only in a branch, and an undefined one', () => {
    expect(() => en('greeting')).toThrow(MissingParamError);
    expect(() => en('greeting', {})).toThrow('Message "greeting" (en) needs parameter "name"');
    expect(() => en('nested', { count: 2 })).toThrow('needs parameter "name"');
    expect(() => en('nested', { count: 2, name: undefined })).toThrow('needs parameter "name"');
  });

  it('reads only own parameters: an inherited property does not satisfy an argument', () => {
    const inherited = Object.create({ name: 'from the prototype' }) as object;
    expect(() => en('greeting', inherited)).toThrow(MissingParamError);
  });

  it('formats with the language’s rules: fr many, ar few, and other for a plurals: other language', () => {
    const plural = { p: '{n, plural, one {one} other {other}}' };
    const fr = tFor('fr', translated('fr', { p: '{n, plural, one {un} many {beaucoup} other {autres}}' }));
    expect([1, 2, 1_000_000].map((n) => fr('p', { n }))).toEqual(['un', 'autres', 'beaucoup']);
    const ar = tFor('ar', translated('ar', { p: '{n, plural, zero {z} one {o} two {t} few {f} many {m} other {x}}' }));
    expect([0, 1, 2, 3, 11, 100].map((n) => ar('p', { n }))).toEqual(['z', 'o', 't', 'f', 'm', 'x']);
    // The build refuses `one` for mi; a hand-made catalog shows the runtime's rule selects other regardless.
    const mi = tFor('mi', compiled(plural));
    expect([0, 1, 2].map((n) => mi('p', { n }))).toEqual(['other', 'other', 'other']);
    expect(tFor('en', compiled(plural))('p', { n: 1 })).toBe('one');
  });

  it('renders an exact =N branch in a plurals: other language before the plural rule (PD-97)', () => {
    const ace = tFor('ace', translated('ace', { p: '{n, plural, =0 {kosong} =1 {sa} other {# boh}}' }));
    expect([0, 1, 2].map((n) => ace('p', { n }))).toEqual(['kosong', 'sa', `${FSI}2${PDI} boh`]);
  });

  it('exposes its locale', () => {
    expect(en.locale).toBe('en');
  });
});

describe('t.html', () => {
  const payload = '<img src=x onerror="alert(1)">';
  const escaped = '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;';
  const terms = { terms: (inner: string) => `<a href="/terms">${inner}</a>` };

  it('T1: escapes an XSS payload passed as a string', () => {
    const html = en.html('tagged', { name: payload }, terms);
    expect(html).toBe(`Read the <a href="/terms">Terms &amp; Conditions</a>, ${FSI}${escaped}${PDI}.`);
    expect(html).not.toContain('<img');
  });

  it('T2: escapes an XSS payload passed as an object whose toString returns it', () => {
    const html = en.html('tagged', { name: { toString: () => payload } }, terms);
    expect(html).toBe(`Read the <a href="/terms">Terms &amp; Conditions</a>, ${FSI}${escaped}${PDI}.`);
  });

  it('T3: escapes an XSS payload passed as an array', () => {
    const html = en.html('tagged', { name: [payload, payload] }, terms);
    expect(html).toBe(`Read the <a href="/terms">Terms &amp; Conditions</a>, ${FSI}${escaped},${escaped}${PDI}.`);
    expect(html).not.toContain('<img');
  });

  it('T4: an argument named i in a message without an i tag is text, not markup', () => {
    const html = en.html('italicArg', { i: '<i>x</i>' }, { em: (inner) => `<em>${inner}</em>` });
    expect(html).toBe(`Said <em>${FSI}&lt;i&gt;x&lt;/i&gt;${PDI}</em>`);
  });

  it('escapes the translation’s own text and keeps the isolates unescaped', () => {
    const html = en.html('bold', { name: '"Q" & \'A\'' }, { strong: (inner) => `<strong>${inner}</strong>` });
    expect(html).toBe(`A <strong>bold</strong> move by ${FSI}&quot;Q&quot; &amp; &#39;A&#39;${PDI}`);
  });

  it('throws UnmappedTagError for a tag with no mapping: there are no default mappings', () => {
    expect(() => en.html('bold', { name: 'A' })).toThrow(UnmappedTagError);
    expect(() => en.html('bold', { name: 'A' }, {})).toThrow('Message "bold" (en) has tag <strong>');
  });

  it('throws UnmappedTagError for a tag named after an Object.prototype member with no own mapping', () => {
    const proto = tFor('en', compiled({ c: 'x <constructor>y</constructor>' }));
    expect(() => proto.html('c', {}, {})).toThrow(UnmappedTagError);
    expect(proto.html('c', {}, { constructor: (inner: string) => `[${inner}]` })).toBe('x [y]');
  });

  it('passes only the message’s own tags to the formatter', () => {
    const seen: string[] = [];
    const html = en.html(
      'bold',
      { name: 'A' },
      {
        strong: (inner) => {
          seen.push('strong');
          return `<b>${inner}</b>`;
        },
        em: () => {
          seen.push('em');
          return 'X';
        },
      },
    );
    expect(html).toBe(`A <b>bold</b> move by ${FSI}A${PDI}`);
    expect(seen).toEqual(['strong']);
  });
});

/** A string's code points: equal code points are equal UTF-8 bytes. */
const codePoints = (s: string): number[] => [...s].map((c) => c.codePointAt(0) ?? -1);

describe('stripIsolates', () => {
  it('removes exactly the four isolate code points of a message with two isolated arguments', () => {
    const out = en('two', { first: 'x', second: 'y' });
    expect(codePoints(out)).toEqual([0x2068, 0x78, 0x2069, ...codePoints(' and '), 0x2068, 0x79, 0x2069]);
    expect(codePoints(stripIsolates(out))).toEqual(codePoints('x and y'));
  });

  it('returns a message without isolates unchanged, byte for byte', () => {
    const text = 'Plain \u200etext\u200f, \u2066LRI\u2067 and \u202aembeds\u202c kept';
    expect(codePoints(stripIsolates(text))).toEqual(codePoints(text));
  });
});

describe('toAsciiDigits', () => {
  it("maps '۱۲۳٤٥٦' to '123456'", () => {
    expect(toAsciiDigits('۱۲۳٤٥٦')).toBe('123456');
  });

  it("control: 'abc' is unchanged", () => {
    expect(toAsciiDigits('abc')).toBe('abc');
  });

  it('maps every \\p{Nd} digit, fullwidth and mathematical ones included, and nothing else', () => {
    expect(toAsciiDigits('०१२ ０９ 𝟎𝟗𝟘𝟡 ¹²³ Ⅻ')).toBe('012 09 0909 ¹²³ Ⅻ');
    let every = '';
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const c = String.fromCodePoint(cp);
      if (/\p{Nd}/u.test(c)) every += c;
    }
    const mapped = toAsciiDigits(every);
    expect(mapped).toMatch(/^[0-9]+$/);
    expect(mapped).toBe('0123456789'.repeat(mapped.length / 10));
  });
});
