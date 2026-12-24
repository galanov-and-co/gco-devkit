import { describe, expect, it } from 'vitest';

import { fromCustomer } from '../src/index.js';

/** What a mail program may turn into a link: a scheme, a mail address, a dotted name in any script, an IP address. */
const LINK =
  /:\/\/\S|[/\\]{2}\S|\S[@＠﹫]\S|[^\s.][.․。．｡﹒][\p{Cf}\p{M}]*\p{Alphabetic}|\d+(?:\.\d+){3}/u;

describe('fromCustomer', () => {
  it.each([
    ['https://example.com/win?a=b', 'https:// example. com/win?a=b'],
    ['http://localhost:8080', 'http:// localhost:8080'],
    ['Win at www.example.com!', 'Win at www. example. com!'],
    ['EXAMPLE.COM', 'EXAMPLE. COM'],
    ['www.3com.com', 'www. 3com. com'],
    ['anna@example.com', 'anna@ example. com'],
    ['mailto:anna@localhost', 'mailto:anna@ localhost'],
    ['пример.рф', 'пример. рф'],
    ['例え。テスト', '例え。 テスト'],
    ['ｅｘａｍｐｌｅ．ｃｏｍ', 'ｅｘａｍｐｌｅ． ｃｏｍ'],
    ['anna＠example․com', 'anna＠ example․ com'],
    ['anna﹫example﹒com', 'anna﹫ example﹒ com'],
    ['example.Ⓒom', 'example. Ⓒom'],
    ['مثال.إختبار', 'مثال. إختبار'],
    ['example.\u200Dcom', 'example. \u200Dcom'],
    ['http://192.168.0.1', 'http:// 192. 168. 0. 1'],
    ['\\\\server\\share', '\\\\ server\\share'],
    ['<a href="//example.com">', '<a href="// example. com">'],
  ])('leaves no link in %s', (text, harmless) => {
    expect(text).toMatch(LINK);
    expect(fromCustomer(text)).toBe(harmless);
    expect(harmless).not.toMatch(LINK);
  });

  it.each([
    'arm-1',
    'Müller GmbH & Co. KG',
    'Web 2.0, v1.2.3',
    'Really?! Yes... (etc.)',
    'AC/DC at 10:30',
    '@anna',
    '.NET',
    'مرحبا بالعالم',
    '日本語の名前。',
  ])('keeps %s as it is', (text) => {
    expect(fromCustomer(text)).toBe(text);
  });

  it('makes one line of it', () => {
    expect(fromCustomer(' build\r\nserver\t\u2028 two\u0000 ')).toBe('build server two');
  });

  it('takes out what would turn round the rest of the line', () => {
    expect(fromCustomer('build\u202E\u2067 server')).toBe('build server');
  });

  it('cuts to 60 characters', () => {
    expect(fromCustomer('x'.repeat(60))).toBe('x'.repeat(60));
    expect(fromCustomer('x'.repeat(61))).toBe('x'.repeat(60));
    expect(fromCustomer(`a${'\u0301'.repeat(100)}`)).toHaveLength(60);
  });

  it.each([
    ['a letter of two code units', '𝒳'],
    ['a letter with an accent of its own', 'e\u0301'],
    ['a letter with a vowel sign', 'कि'],
    ['a joined emoji', '👩🏽‍💻'],
    ['a flag', '🇻🇳'],
  ])('doesn’t split %s', (_, letter) => {
    const start = 'x'.repeat(59);
    expect(fromCustomer(`${start}${letter}`)).toBe(start);
    const fits = 'x'.repeat(60 - letter.length);
    expect(fromCustomer(`${fits}${letter}y`)).toBe(`${fits}${letter}`);
  });

  it.each(['/', '1', '.', 'x@'])('takes no time over a huge text of "%s"', (part) => {
    const start = performance.now();
    fromCustomer(part.repeat(100_000));
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('leaves no link wherever the cut falls', () => {
    for (let start = 0; start <= 60; start++) {
      const text = `${'x'.repeat(start)} https://www.example.com or anna@example.com`;
      expect(fromCustomer(text).length).toBeLessThanOrEqual(60);
      expect(fromCustomer(text)).not.toMatch(LINK);
    }
  });
});
