import { compileSource, PSEUDO_SENTINEL, pseudoLocalize } from '@galanov-and-co/i18n/build';
import { LANGUAGES } from '@galanov-and-co/i18n/registry';
import { describe, expect, it } from 'vitest';

import { scriptProblem, textOf } from '../src/check/validate.js';

const text = (message: string): string => {
  const { catalog, problems } = compileSource({ k: { message, context: 'c' } });
  expect(problems).toEqual([]);
  return textOf(catalog['k']);
};

describe('the script validator (decisions.md PD-21)', () => {
  it.each([
    ['ru', 'This is an English sentence.'],
    ['ru', 'Welcome to Nightale'],
    ['ar', 'Visit example now'],
    ['ja', 'Hello {count}'],
  ])('fails %s on %j: an English sentence still fails, keep terms stripped', (tag, message) => {
    expect(scriptProblem(text(message), tag, ['Nightale'])).toMatch(/which is not/);
  });

  // PD-21's cases: a keep term inside Russian, a URL in Arabic, {count} in Japanese.
  it.each([
    ['ar', 'زر https://example.com/path أو اكتب إلى help@example.com'],
    ['ja', '{count} 件のお知らせ'],
    ['ja', 'ストーリー: 3 — 「夜」'],
    ['ko', '이야기 {count}개'],
    ['zh-Hant', '故事 <b>{count}</b> 個'],
    ['ru', 'Добро пожаловать в Nightale!'],
    ['hi', 'नमस्ते, {name}! 123'],
  ])('passes %s on %j (placeholders, tags, URLs, emails, digits, punctuation and keep terms stripped)', (tag, message) => {
    expect(scriptProblem(text(message), tag, ['Nightale'])).toBeUndefined();
  });

  it('reads every branch of a plural and the text inside tags, never argument names', () => {
    const found = text('{n, plural, one {# <b>story</b>} other {# stories}} for {name}');
    expect(found.replace(/\s+/g, ' ').trim()).toBe('story stories for');
  });

  it('fails the pseudo-locales\' sentinel in every real language, and never in en-XA or ar-XB', () => {
    for (const tag of ['fr', 'ru', 'ar', 'ja', 'vi', 'he']) {
      expect(scriptProblem(text(`${PSEUDO_SENTINEL}{name}`), tag, [])).toMatch(/pseudo-locale sentinel/);
    }
    for (const tag of ['en-XA', 'ar-XB'] as const) {
      expect(scriptProblem(text(pseudoLocalize('Hello, {name}!', tag)), tag, [])).toBeUndefined();
    }
  });

  // The brief shows the native name to both models (translate/brief.ts): `os` carried Latin æ, the letter step 10's
  // run then disputed 17 keys over. `sr` names its Cyrillic and Latin spellings on purpose.
  it("finds every registry native name in its language's own script, sr's two spellings apart", () => {
    const foreign = LANGUAGES.filter((language) => scriptProblem(language.nativeName, language.code, []) !== undefined).map((language) => language.code);
    expect(foreign).toEqual(['sr']);
  });
});
