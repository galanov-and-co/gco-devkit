/**
 * Unit test for `src/utils/i18n/split-around-token.ts` — the mechanism that lets
 * ONE catalog message carry an emphasised fragment without inline markup
 * (`portfolio/rules/i18n.md` §3).
 *
 * The property that matters is the degenerate case: a translation that drops the
 * placeholder must lose the EMPHASIS, never the TEXT. A helper that returned the
 * matched parts only would silently delete a sentence in one language.
 */
import { splitAroundToken } from '@/utils/i18n/split-around-token';

describe('splitAroundToken', () => {
  it('returns the parts around the token, token included', () => {
    expect(splitAroundToken('Edit src/app/index.tsx to get started.', 'src/app/index.tsx')).toEqual(
      ['Edit ', 'src/app/index.tsx', ' to get started.'],
    );
  });

  it('keeps the whole sentence when the token is absent', () => {
    expect(splitAroundToken('Nada que editar.', 'src/app/index.tsx')).toEqual(['Nada que editar.']);
  });

  it('handles a token at the start and at the end', () => {
    expect(splitAroundToken('X marks it', 'X')).toEqual(['', 'X', ' marks it']);
    expect(splitAroundToken('it ends in X', 'X')).toEqual(['it ends in X'.slice(0, -1), 'X', '']);
  });

  it('splits every occurrence', () => {
    expect(splitAroundToken('a X b X c', 'X')).toEqual(['a ', 'X', ' b ', 'X', ' c']);
  });

  it('never loses characters', () => {
    const text = 'Edit src/app/index.tsx to get started.';
    expect(splitAroundToken(text, 'src/app/index.tsx').join('')).toBe(text);
  });

  it('does not loop forever on an empty token', () => {
    expect(splitAroundToken('anything', '')).toEqual(['anything']);
  });
});
