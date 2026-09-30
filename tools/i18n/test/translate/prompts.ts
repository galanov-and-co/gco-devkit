/**
 * The prompts a run sends, recorded by the fake client: the brief (step 4) and review (step 5) snapshots are the
 * first translate and first review prompt of one language in a freshly synced fixture.
 */
import { fakeClient } from '../../src/translate/client.js';
import { acceptedLabels } from '../../src/translate/lid/index.js';
import type { Label, LanguageId } from '../../src/translate/lid/index.js';
import type { Cell, FakeClient } from '../../src/translate/client.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, runSync } from '../helpers.js';

export const OPUS: Cell = { row: 'high-intelligence', provider: 'claude', model: 'opus', effort: 'high' };
export const SOL: Cell = { row: 'high-intelligence', provider: 'codex', model: 'gpt-5.6-sol', effort: 'high' };
export const CELLS = { translator: OPUS, reviewer: SOL };
export const KEEP = ['Nightale'];

/** Per fixture, a language: `sr` is Tier 1 and `gn` Tier 3; the others Tier 0. */
export const PROMPT_CASES: readonly (readonly [fixture: string, tag: string])[] = [
  ['web-only', 'fr'],
  ['manual-entry', 'fr'],
  ['plurals-other', 'tt'],
  ['transliterated', 'sr'],
  ['tier3', 'gn'],
];

/** The Tier 1 and Tier 3 cases the review snapshots cover. */
export const REVIEW_CASES = PROMPT_CASES.filter(([, tag]) => tag === 'sr' || tag === 'gn');

/**
 * A language identifier that reads every passage as `tag`'s accepted label, unless `read` names another; `call` counts
 * the `label` calls from 1. `texts` holds every passage it was given.
 */
export function fakeLid(tag: string, read?: (text: string, call: number) => string | undefined): LanguageId & { texts: string[] } {
  const texts: string[] = [];
  const accepted = acceptedLabels(tag)[0] as string;
  let calls = 0;
  return {
    texts,
    label(batch: readonly string[]): Promise<Label[]> {
      calls += 1;
      texts.push(...batch);
      return Promise.resolve(batch.map((text) => ({ label: read?.(text, calls) ?? accepted, p: 0.9 })));
    },
    close: () => Promise.resolve(),
  };
}

/** Every request of a run over `tag` alone in a freshly synced `fixture`. */
export async function requestsOf(fixture: string, tag: string): Promise<FakeClient['requests']> {
  const root = copyFixture(fixture);
  runSync(root);
  const client = fakeClient({ keep: KEEP });
  await translate(root, { client, cells: CELLS, only: [tag], lid: fakeLid(tag) });
  return client.requests;
}
