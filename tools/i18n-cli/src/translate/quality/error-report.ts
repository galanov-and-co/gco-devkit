/**
 * Error reports (phase-9-translate.md Design "Quality checks"; decisions.md PD-85 item 1, PD-86), behind
 * `--experimental-quality-checks error-reports`. On Tier 1 and up, a language's first review call of each first-pass
 * batch also returns, per item, a list of error spans; re-reviews and retries ask for none. A span that is not a
 * substring of the translation, or carries an unknown severity or category, is dropped and counted as malformed. An
 * item whose answer carries no list (none at all, or not an array) counts as one malformed list, and its words stay
 * out of the totals, so a reviewer ignoring the instruction does not read as error-free.
 *
 * The first review's spans weigh minor × 1 + major × 5 + critical × 10 points. The lockfile's language record
 * accumulates, per translator cell and across runs, the points, the English words of the reviewed items and the span
 * counts (`error-reports`), never deleting an entry; the score is points per 100 words over the entries of the cells
 * behind the language's current translations. Neither `check` nor the qualification threshold reads it until the
 * drill adopts it (phase-12-drill.md "Quality checks").
 */
import { getLanguage } from '@galanov-and-co/i18n/registry';

import type { Lock, ModelCell } from '../../lock/format.js';
import type { ReviewItem } from '../client.js';
import { addToCell, countingCells } from '../qualify.js';
import type { CellTotals } from '../qualify.js';
import { jsonOf } from '../review.js';
import type { QualityReport } from './report.js';

export const ERROR_REPORTS = 'error-reports';

export const SEVERITIES = ['minor', 'major', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const CATEGORIES = ['accuracy', 'fluency', 'terminology', 'style', 'locale convention', 'other'] as const;

/** The weights (PD-86): a plan-editor choice, kept as one constant; the drill does not tune them. */
export const WEIGHTS: Readonly<Record<Severity, number>> = { minor: 1, major: 5, critical: 10 };

export interface ErrorSpan {
  readonly severity: Severity;
  readonly category: (typeof CATEGORIES)[number];
  /** A substring of the translation, or empty for an omission. */
  readonly span: string;
}

/** The instruction appended to a first review's answer shape. */
export const SPAN_ANSWER = [
  'On every item, also list each error you find in the translation you were given, as',
  '"errors": [{"severity": "minor" | "major" | "critical", "category": "accuracy" | "fluency" | "terminology" | "style" | "locale convention" | "other", "span": "…"}]:',
  'the span is the exact erroneous text copied from that translation, or "" for an omission; "errors": [] when there is none.',
].join('\n');

/** Whether `tag`'s first reviews ask for spans: Tier 1 and up (Tier 0 is ungated, PD-85 item 4). */
export const wantsSpans = (tag: string): boolean => (getLanguage(tag)?.tier ?? 0) >= 1;

const BRANCHED = /\{\s*\w+\s*,\s*(?:plural|selectordinal|select)\s*,((?:[^{}]|\{[^{}]*\})*)\}/;

/**
 * The English words of a message: whitespace-separated runs of its text with a letter or digit, a plural or select
 * read on its `other` branch (innermost first), each other argument and each `#` one word, tags dropped.
 */
export function wordsOf(english: string): number {
  let text = english.replace(/<\/?[\w-]+\s*\/?>/g, ' ').replace(/\{\s*\w+\s*(?:,\s*\w+\s*(?:,[^{}]*)?)?\}/g, ' x ');
  for (let match = BRANCHED.exec(text); match !== null; match = BRANCHED.exec(text)) {
    const other = /(?:^|\s)other\s*\{([^{}]*)\}/.exec(match[1] as string);
    text = text.replace(match[0], ` ${other?.[1] ?? ''} `);
  }
  text = text.replace(/#/g, ' x ');
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

export const pointsOf = (spans: readonly ErrorSpan[]): number => spans.reduce((n, s) => n + WEIGHTS[s.severity], 0);

export interface ParsedSpans {
  /** The well-formed spans, by key: only the items whose answer carried a list. */
  readonly byKey: ReadonlyMap<string, readonly ErrorSpan[]>;
  readonly malformed: number;
  /** The characters of the reply's span lists, as JSON. */
  readonly characters: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function spanOf(raw: unknown, translation: string): ErrorSpan | undefined {
  if (!isRecord(raw)) return undefined;
  const { severity, category, span } = raw;
  const known = (SEVERITIES as readonly unknown[]).includes(severity) && (CATEGORIES as readonly unknown[]).includes(category);
  return known && typeof span === 'string' && translation.includes(span) ? { severity: severity as Severity, category: category as ErrorSpan['category'], span } : undefined;
}

/** The spans of a first review's reply, checked against the translations it was given. */
export function parseSpans(text: string, items: readonly ReviewItem[]): ParsedSpans {
  const raw = jsonOf(text);
  const answered = raw !== undefined && Array.isArray(raw['items']) ? (raw['items'] as unknown[]).filter(isRecord) : [];
  const answers = new Map(answered.flatMap((answer) => (typeof answer['key'] === 'string' ? [[answer['key'], answer] as const] : [])));
  const byKey = new Map<string, ErrorSpan[]>();
  let malformed = 0;
  let characters = 0;
  for (const { key, translation } of items) {
    const errors = answers.get(key)?.['errors'];
    if (errors !== undefined) characters += [...JSON.stringify(errors)].length;
    if (!Array.isArray(errors)) {
      malformed += 1;
      continue;
    }
    const spans = errors.flatMap((e) => spanOf(e, translation) ?? []);
    malformed += errors.length - spans.length;
    byKey.set(key, spans);
  }
  return { byKey, malformed, characters };
}

const FIELD = 'error-reports';

/** `tag`'s accumulated totals, one entry per translator cell. */
export const totalsOf = (lock: Lock, tag: string): readonly CellTotals[] => (lock.languages[tag]?.[FIELD] as CellTotals[] | undefined) ?? [];

/**
 * Adds one first review's real items to `tag`'s totals on the translator `cell`, and writes each item's record to
 * the report; an item whose answer carried no span list adds nothing, and its record's `spans` is null.
 */
export function recordSpans(lock: Lock, tag: string, input: { cell: ModelCell; items: readonly ReviewItem[]; spans: ParsedSpans; report?: QualityReport }): void {
  const add: Record<string, number> = { points: 0, words: 0, minor: 0, major: 0, critical: 0 };
  for (const item of input.items) {
    const spans = input.spans.byKey.get(item.key);
    const words = wordsOf(item.english);
    if (spans === undefined) {
      input.report?.write({ type: 'item', language: tag, key: item.key, words, spans: null });
      continue;
    }
    add['points'] = (add['points'] as number) + pointsOf(spans);
    add['words'] = (add['words'] as number) + words;
    for (const span of spans) add[span.severity] = (add[span.severity] as number) + 1;
    input.report?.write({ type: 'item', language: tag, key: item.key, words, spans });
  }
  const record = lock.languages[tag] ?? { keys: 0, failing: 0 };
  lock.languages[tag] = { ...record, [FIELD]: addToCell(totalsOf(lock, tag), input.cell, add) };
}

/** A score: points per 100 English words; null over no scored words, which is no reading, not an error-free one. */
export interface Score {
  readonly points: number;
  readonly words: number;
  readonly score: number | null;
}

const scoreOf = (points: number, words: number): Score => ({ points, words, score: words === 0 ? null : (points * 100) / words });

/**
 * `tag`'s score over the entries that count (`countingCells`), with each counting cell's own, since an adopted check
 * fails on any counting entry that fails; undefined when no entry counts.
 */
export function errorScore(lock: Lock, tag: string): (Score & { readonly cells: readonly (ModelCell & Score)[] }) | undefined {
  const counting = countingCells(totalsOf(lock, tag), lock.entries[tag] ?? {});
  if (counting.length === 0) return undefined;
  const cells = counting.map((c) => ({ row: c.row, provider: c.provider, model: c.model, ...scoreOf(Number(c['points']), Number(c['words'])) }));
  return { ...scoreOf(cells.reduce((n, c) => n + c.points, 0), cells.reduce((n, c) => n + c.words, 0)), cells };
}
