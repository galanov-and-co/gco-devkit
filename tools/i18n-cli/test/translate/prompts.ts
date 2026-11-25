/**
 * The prompts a run sends, recorded by the fake client: the brief (step 4) and review (step 5) snapshots are the
 * first translate and first review prompt of one language in a freshly synced fixture.
 */
import { fakeClient } from '../../src/translate/client.js';
import type { Cell, FakeClient } from '../../src/translate/client.js';
import { acceptedLabels } from '../../src/translate/lid/index.js';
import type { Label, LanguageId } from '../../src/translate/lid/index.js';
import { DEFAULT_ROW, RETRY_ROW } from '../../src/translate/route.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, readJson, runSync, writeJson } from '../helpers.js';

export const OPUS: Cell = { row: DEFAULT_ROW, provider: 'claude', model: 'opus', effort: 'high' };
export const SOL: Cell = { row: DEFAULT_ROW, provider: 'codex', model: 'gpt-6-sol', effort: 'high' };
export const CELLS = { translator: OPUS, reviewer: SOL };
export const FABLE: Cell = { row: RETRY_ROW, provider: 'claude', model: 'fable', effort: 'high' };
export const ASTRA: Cell = { row: RETRY_ROW, provider: 'codex', model: 'astra', effort: 'high' };
/** The option-C retry row's cells. */
export const RETRY = { translator: FABLE, reviewer: ASTRA };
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
 * A language identifier that reads every passage as its language's accepted label, unless `read` names another;
 * `call` counts the `label` calls from 1. `texts` holds every passage it was given. `tag`, when given, is the only
 * language it expects.
 */
export function fakeLid(tag?: string, read?: (text: string, call: number) => string | undefined): LanguageId & { texts: string[] } {
  const texts: string[] = [];
  let calls = 0;
  return {
    texts,
    label(batch: readonly string[], language: string): Promise<Label[]> {
      if (tag !== undefined && language !== tag) throw new Error(`fakeLid(${tag}) asked to label ${language}`);
      calls += 1;
      texts.push(...batch);
      const accepted = acceptedLabels(language)[0]!;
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

/** The tier-3 fixture with `tag` added to its web component and `keep` as its keep terms, synced. */
export function tier3With(tag: string, keep: readonly string[] = KEEP): string {
  const root = copyFixture('tier3');
  const spec = readJson<{ i18n: { keep: readonly string[] }; components: { i18n: { add: string[] } }[] }>(root, '.gco.spec.json');
  spec.i18n.keep = keep;
  (spec.components[0] as { i18n: { add: string[] } }).i18n.add.push(tag);
  writeJson(root, '.gco.spec.json', spec);
  runSync(root);
  return root;
}

/**
 * The tier3 fixture with its English lengthened so that each value is one language-ID reads (30–59 code points without
 * the keep terms): a key alone makes no passage, and keys together make one. Synced.
 */
export function tier3Read(): string {
  const root = copyFixture('tier3');
  const en = readJson<Record<string, { message: string; maxLength?: number }>>(root, 'i18n/en.json');
  en['home.title'] = { ...en['home.title']!, message: 'Welcome to the stories you read each night', maxLength: 60 };
  en['home.greeting'] = { ...en['home.greeting']!, message: 'Hello, {name}! Your stories are waiting.' };
  en['library.count'] = { ...en['library.count']!, message: '{count, plural, one {# story is waiting in your library} other {# stories are waiting in your library}}' };
  writeJson(root, 'i18n/en.json', en);
  runSync(root);
  return root;
}
