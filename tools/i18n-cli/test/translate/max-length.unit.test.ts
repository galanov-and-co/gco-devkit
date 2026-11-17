/**
 * `maxLength` is counted in code points (README "`check`"), by `check` and by `translate`'s validator alike, so the
 * brief must tell the model the same unit. In an abugida or an emoji ZWJ sequence a code point count runs above
 * the graphemes a reader sees: Malayalam "ഡൗൺലോഡ്" is 7 code points and 4 graphemes, Devanagari "क्षमा" 5 and 2,
 * and 👨‍👩‍👧 5 and 1.
 */
import { compileSource } from '@galanov-and-co/i18n/build';
import { describe, expect, it } from 'vitest';

import { INSTRUCTIONS } from '../../src/translate/brief.js';
import { validate } from '../../src/translate/validate.js';

// The test's oracle for what a reader sees: it checks a count the tool must not use.
// eslint-disable-next-line no-restricted-syntax -- grapheme segmentation, which `@galanov-and-co/i18n` does not offer
const graphemes = (text: string): number => [...new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(text)].length;

function problems(tag: string, translation: string, maxLength: number): string[] {
  const english = { message: 'Download', context: 'A button.', maxLength };
  return validate(translation, { key: 'k', tag, english, source: compileSource({ k: english }), keep: [] });
}

describe('maxLength', () => {
  it.each([
    ['ml', 'ഡൗൺലോഡ്', 7, 4],
    ['hi', 'क्षमा', 5, 2],
    ['ml', 'ഡൗൺ 👨‍👩‍👧', 9, 4],
  ])('refuses %s %j over a limit its graphemes fit: %i code points', (tag, translation, points, seen) => {
    expect(graphemes(translation)).toBe(seen);
    expect(problems(tag, translation, points - 1)).toContain(`${points} code points, over maxLength ${points - 1}`);
    expect(problems(tag, translation, points)).toEqual([]);
  });

  it('is described to the model in the unit the validator counts', () => {
    expect(INSTRUCTIONS).toMatch(/maxLength, counted in Unicode code points/);
    expect(INSTRUCTIONS).not.toMatch(/characters of the text a reader sees/);
  });
});
