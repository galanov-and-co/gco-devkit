import { describe, expect, it } from 'vitest';

import { androidStringResource, resolveAndroidString } from './android-string.js';

/**
 * Each row: the element text a version of `@expo/config-plugins`' Android locale writer emitted for
 * a value, and the string aapt2 37.0.0 compiled from it (`aapt2 compile` + `link`, then
 * `dump resources`), measured for gco-devkit#1713. 58.0.13 wrapped the raw value in quotes;
 * 58.0.14 escapes it and quotes only to keep whitespace.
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
];

describe('resolveAndroidString', () => {
  it.each(MEASURED)('%s resolves as aapt2 compiled it', (_, source, aapt2) => {
    expect(resolveAndroidString(source)).toBe(aapt2);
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
      '<string name="app_name">"Acme Rides Android (ar)"</string>',
      '<string name="app_name">Acme Rides Android (ar)</string>',
    ]) {
      expect(androidStringResource(xml(body), 'app_name')).toBe('Acme Rides Android (ar)');
    }
  });

  it('tells a different value apart', () => {
    expect(
      androidStringResource(xml('<string name="app_name">Acme Rides Android</string>'), 'app_name'),
    ).not.toBe('Acme Rides Android (ar)');
  });

  it('is undefined when the file has no element of that name', () => {
    expect(
      androidStringResource(xml('<string name="app_names">x</string>'), 'app_name'),
    ).toBeUndefined();
    expect(androidStringResource('', 'app_name')).toBeUndefined();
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
