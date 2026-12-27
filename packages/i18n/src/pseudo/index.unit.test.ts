import { describe, expect, it } from 'vitest';

import { pseudoLocalize } from '../build/pseudo.js';
import { pseudoText } from './index.js';

describe('pseudoText', () => {
  for (const tag of ['en-XA', 'ar-XB'] as const) {
    it(`${tag}: gives plain text what the message transform gives it`, () => {
      expect(pseudoText('See (all) [notes] for today', tag)).toBe(pseudoLocalize('See (all) [notes] for today', tag));
    });
  }

  it.each([
    ["Don't stop", "Ðöñ'ţ šţöþ one"],
    ['Hello, {name}', 'Ĥéļļö, {ñåɱé} one'],
    ['<b>bold</b>', '<ƀ>ƀöļð</ƀ> one'],
    ["'{'", "'{'"],
  ])('en-XA: reads %s as text, not as a message', (text, body) => {
    expect(pseudoText(text, 'en-XA')).toBe(`\u2063\u2063[${body}]`);
  });

  it.each(["Don't stop", 'Hello, {name}', '<b>bold</b>', "'{'"])('ar-XB: reads %s as text, not as a message', (text) => {
    expect(pseudoText(text, 'ar-XB')).toBe(`\u2063\u2063\u200F\u202E${text}\u202C\u200F`);
  });
});
