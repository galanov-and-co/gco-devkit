/** One review answer applied to a unit (src/translate/rounds.ts), where a run-level test cannot reach the branch. */
import { describe, expect, it } from 'vitest';

import { judge, reader, received } from '../../src/translate/rounds.js';

/** Ossetian's reader with a validator that wants `{name}` in the text. */
const read = reader('os', [], (message) => (message.includes('{name}') ? [] : ['drops {name}']));

describe('judge', () => {
  it('takes a look-alike-only correction of a valid text as a pass, and counts the letters of the text kept', () => {
    const state = received('Æгас цу, {name}!', read);
    expect(state).toMatchObject({ current: 'Ӕгас цу, {name}!', valid: 'Ӕгас цу, {name}!', folded: 1, problems: [] });
    expect(judge(state, { key: 'k', result: 'corrected', message: 'Æгас цу, {name}!', reason: 'the letter' }, { last: false, read })).toBe(true);
    expect(state).toMatchObject({ result: 'pass', valid: 'Ӕгас цу, {name}!', folded: 1 });
    expect(state.reason).toBeUndefined();
  });

  it('does not pass a look-alike-only correction of a text the validators refuse, and records what the reviewer did', () => {
    const state = received('Æгас цу!', read);
    expect(state).toMatchObject({ current: 'Ӕгас цу!', problems: ['drops {name}'] });
    expect(state.valid).toBeUndefined();
    const answer = { key: 'k', result: 'corrected' as const, message: 'Æгас цу!', reason: 'the letter' };
    expect(judge(state, answer, { last: false, read })).toBe(false);
    expect(state.result).toBeUndefined();
    expect(state.reason).toBe('corrected look-alike letters alone, but drops {name}');
    expect(judge(state, answer, { last: true, read })).toBe(true);
    expect(state).toMatchObject({ result: 'disputed', reason: 'corrected look-alike letters alone, but drops {name}' });
  });

  it('records a pass of a refused text as a pass, and a missing answer as none', () => {
    const state = received('Ӕгас цу!', read);
    expect(judge(state, { key: 'k', result: 'pass' }, { last: false, read })).toBe(false);
    expect(state.reason).toBe('passed, but drops {name}');
    expect(judge(state, undefined, { last: true, read })).toBe(true);
    expect(state).toMatchObject({ result: 'disputed', reason: 'the reviewer returned no judgement' });
  });

  it('counts the letters of the correction it takes, and keeps the count of the last valid text when a later one is refused', () => {
    const state = received('Ӕгас цу, {name}!', read);
    expect(state.folded).toBe(0);
    judge(state, { key: 'k', result: 'corrected', message: 'Æ æ, {name}!', reason: 'a' }, { last: false, read });
    expect(state).toMatchObject({ valid: 'Ӕ ӕ, {name}!', folded: 2 });
    judge(state, { key: 'k', result: 'corrected', message: 'æ æ æ', reason: 'b' }, { last: true, read });
    expect(state).toMatchObject({ current: 'ӕ ӕ ӕ', valid: 'Ӕ ӕ, {name}!', folded: 2, result: 'disputed' });
  });
});
