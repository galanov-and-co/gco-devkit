/**
 * A unit's course through the review rounds, as `translate` runs a batch and the drill's re-review runs one: the
 * translator's answer read, then each review answer applied.
 */
import type { ReviewAnswer } from './client.js';
import { foldLookalikes } from './lookalikes.js';

/** What the rounds keep for one unit. */
export interface Reviewed {
  /** The text the rounds started from: the translator's answer as read, or a catalog's value. */
  readonly first: string;
  /** The text under review. */
  current: string;
  /** The last version that passed the validators. */
  valid?: string;
  /** The look-alike letters folded in `valid`: what a run counts when it writes the unit. */
  folded?: number;
  problems: string[];
  result?: 'pass' | 'corrected' | 'disputed';
  reason?: string;
}

/**
 * A model's message as the rounds take it: its look-alike letters folded (`letters` of them), and the validators'
 * problems with that text.
 */
export type Read = (message: string) => { message: string; problems: string[]; letters: number };

/** `Read` for `tag`: the fold outside `keep`, then `check`. */
export function reader(tag: string, keep: readonly string[], check: (message: string) => string[]): Read {
  return (answer) => {
    const { message, letters } = foldLookalikes(answer, tag, keep);
    return { message, problems: check(message), letters };
  };
}

/** A unit's state from the translator's answer; with none, it starts empty and failing. */
export function received(answer: string | undefined, read: Read): Reviewed {
  if (answer === undefined) return { first: '', current: '', problems: ['the translator returned no translation'] };
  const { message, problems, letters } = read(answer);
  return { first: message, current: message, problems, ...(problems.length === 0 ? { valid: message, folded: letters } : {}) };
}

/**
 * Applies one review answer to `state`; returns whether the unit is settled. A pass of a valid text settles it. A
 * correction is read and validated and waits for the next round. One that differs from the text reviewed only by
 * look-alike letters, so that it reads as that text, changed nothing: a pass when that text is valid, and otherwise
 * recorded as what it was. What the `last` round leaves unsettled is disputed.
 */
export function judge(state: Reviewed, answer: ReviewAnswer['items'][number] | undefined, { last, read }: { last: boolean; read: Read }): boolean {
  const correction = answer?.result === 'corrected' && answer.message !== undefined ? read(answer.message) : undefined;
  const unchanged = correction?.message === state.current && answer?.message !== state.current;
  if ((answer?.result === 'pass' || unchanged) && state.problems.length === 0) {
    state.result = state.current === state.first ? 'pass' : 'corrected';
    return true;
  }
  if (correction !== undefined && !unchanged) {
    state.current = correction.message;
    state.problems = correction.problems;
    if (correction.problems.length === 0) {
      state.valid = correction.message;
      state.folded = correction.letters;
    }
    state.reason = answer?.reason ?? 'corrected without a reason';
  } else if (answer === undefined) state.reason = 'the reviewer returned no judgement';
  else state.reason = `${unchanged ? 'corrected look-alike letters alone' : 'passed'}, but ${state.problems.join('; ')}`;
  if (last) state.result = 'disputed';
  return last;
}
