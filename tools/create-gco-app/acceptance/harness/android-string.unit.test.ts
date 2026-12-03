import { describe, expect, it } from 'vitest';

import { androidStringResource, resolveAndroidString } from './android-string.js';

/**
 * Each row: the element text a version of `@expo/config-plugins`' Android locale writer emitted for
 * a value, and the string aapt2 37.0.0 compiled from it (`aapt2 compile` + `link`, then
 * `dump resources`), measured for gco-devkit#1713. 58.0.13 wrapped the raw value in quotes;
 * 58.0.14 escapes it and quotes only to keep whitespace. The last rows are edges aapt2 accepts.
 */
const MEASURED: readonly (readonly [label: string, source: string, aapt2: string])[] = [
  ['58.0.13 plain', '"Acme Rides Android (ar)"', 'Acme Rides Android (ar)'],
  ['58.0.13 apostrophe', `"Joe's Rides"`, "Joe's Rides"],
  ['58.0.13 double quote', '"The "Best" Rides"', 'The Best Rides'],
  ['58.0.13 leading @', '"@Acme"', '@Acme'],
  ['58.0.13 leading ?', '"?Acme"', '?Acme'],
  ['58.0.13 backslash', '"A\\B"', 'AB'],
  ['58.0.13 double space', '"Acme  Rides"', 'Acme  Rides'],
  ['58.0.13 leading space', '" Acme"', ' Acme'],
  ['58.0.13 newline', '"Acme\nRides"', 'Acme\nRides'],
  ['58.0.13 entities', '"A &amp; B &lt;C&gt;"', 'A & B <C>'],
  ['58.0.14 plain', 'Acme Rides Android (ar)', 'Acme Rides Android (ar)'],
  ['58.0.14 apostrophe', "Joe\\'s Rides", "Joe's Rides"],
  ['58.0.14 double quote', 'The \\"Best\\" Rides', 'The "Best" Rides'],
  ['58.0.14 leading @', '\\@Acme', '@Acme'],
  ['58.0.14 leading ?', '\\?Acme', '?Acme'],
  ['58.0.14 backslash', 'A\\\\B', 'A\\B'],
  ['58.0.14 double space', '"Acme  Rides"', 'Acme  Rides'],
  ['58.0.14 leading space', '" Acme"', ' Acme'],
  ['58.0.14 trailing space', '"Acme "', 'Acme '],
  ['58.0.14 newline', 'Acme\\nRides', 'Acme\nRides'],
  ['58.0.14 tab', 'Acme\\tRides', 'Acme\tRides'],
  ['58.0.14 entities', 'A &amp; B &lt;C&gt;', 'A & B <C>'],
  ['58.0.14 arabic', 'رحلات أكمي', 'رحلات أكمي'],
  // The row's fixture, as each writer spells it.
  ['58.0.13 fixture', `"Acme's Rides Android (ar)"`, "Acme's Rides Android (ar)"],
  ['58.0.14 fixture', "Acme\\'s Rides Android (ar)", "Acme's Rides Android (ar)"],
  // Edges aapt2 accepts.
  ['quoted apostrophe', `"Acme's Rides"`, "Acme's Rides"],
  ['leading @, unescaped', '@Acme', '@Acme'],
  ['? and @ mid-text', 'A ? B @ C', 'A ? B @ C'],
  ['numeric entity', 'A &#65; B', 'A A B'],
  ['short \\u at the end', '\\u41', 'A'],
  ['trailing backslash', 'A\\', 'A'],
  ['unclosed quote', 'A "B', 'A B'],
  ['raw >', 'A > B', 'A > B'],
  ['unknown escape', 'x\\qy', 'xqy'],
  ['empty', '', ''],
];

/** Text aapt2 37.0.0 refuses (compile or link), measured the same way, with the reason it gave. */
const REFUSED: readonly (readonly [source: string, aapt2: string, thrown: RegExp])[] = [
  ["Acme's Rides Android (ar)", 'unescaped apostrophe in string', /unescaped apostrophe/],
  ["Acme's Rides", 'unescaped apostrophe in string', /unescaped apostrophe/],
  [`Acme's \\"Best\\" Rides`, 'unescaped apostrophe in string', /unescaped apostrophe/],
  ['?Acme', 'resource attr/Acme not found', /leading unescaped \?/],
  ['A & B', 'xml parser error: not well-formed', /bare &/],
  ['A &foo; B', 'xml parser error: undefined entity', /undefined entity &foo;/],
  ['A < B', 'xml parser error: not well-formed', /raw </],
  ['\\u00G1x', 'invalid unicode escape sequence in string', /invalid unicode escape/],
];

describe('resolveAndroidString', () => {
  it.each(MEASURED)('%s resolves as aapt2 compiled it', (_, source, aapt2) => {
    expect(resolveAndroidString(source)).toBe(aapt2);
  });

  it.each(REFUSED)('%s throws, as aapt2 refuses it (%s)', (source, _, thrown) => {
    expect(() => resolveAndroidString(source)).toThrow(thrown);
  });

  it('refuses inner markup, which aapt2 would read as a styled string', () => {
    expect(() => resolveAndroidString('A <b>B</b>')).toThrow(/raw </);
  });

  it('collapses unquoted whitespace and trims the ends', () => {
    expect(resolveAndroidString('  Acme \n  Rides  ')).toBe('Acme Rides');
  });

  it('decodes a \\u escape and a numeric entity', () => {
    expect(resolveAndroidString('\\u0041&#x42;&#67;')).toBe('ABC');
  });
});

describe('androidStringResource', () => {
  const xml = (body: string) => `<resources>\n  ${body}\n</resources>\n`;

  it('reads the named element whichever way the writer spelled it', () => {
    for (const body of [
      `<string name="app_name">"Acme's Rides Android (ar)"</string>`,
      '<string name="app_name">Acme\\\'s Rides Android (ar)</string>',
    ]) {
      expect(androidStringResource(xml(body), 'app_name')).toBe("Acme's Rides Android (ar)");
    }
  });

  it('tells a different value apart', () => {
    expect(
      androidStringResource(xml('<string name="app_name">Acme Rides Android</string>'), 'app_name'),
    ).toBe('Acme Rides Android');
  });

  it('is undefined when the file has no element of that name', () => {
    expect(
      androidStringResource(xml('<string name="app_names">x</string>'), 'app_name'),
    ).toBeUndefined();
    expect(androidStringResource('', 'app_name')).toBeUndefined();
  });

  it('ignores a commented-out element', () => {
    expect(
      androidStringResource(
        xml('<!-- <string name="app_name">old</string> --><string name="app_name">new</string>'),
        'app_name',
      ),
    ).toBe('new');
  });

  it('throws where aapt2 refuses the element text', () => {
    expect(() =>
      androidStringResource(xml(`<string name="app_name">Acme's Rides</string>`), 'app_name'),
    ).toThrow(/unescaped apostrophe/);
  });

  it('throws on a duplicate', () => {
    expect(() =>
      androidStringResource(
        xml('<string name="app_name">a</string><string name="app_name">b</string>'),
        'app_name',
      ),
    ).toThrow(/2 <string name="app_name">/);
  });
});
