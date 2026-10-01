/**
 * The review (design §4.4; decisions.md PD-18): a fresh session with the same brief, the English, the context and
 * the translation, judging each key on meaning, naturalness, consistency and fit. It answers a pass, or a corrected
 * text with a one-line reason, and a verdict on the language.
 */
import { briefSections, itemView } from './brief.js';
import type { BriefInput } from './brief.js';
import type { ReviewAnswer, ReviewItem, TranslateAnswer, Verdict } from './client.js';

export const REVIEW_INSTRUCTIONS = [
  'You review translations another model wrote, each beside its English. Judge each on meaning (nothing added,',
  'lost or changed), naturalness (a native speaker would have written it; no calques), consistency with the',
  'current translations\' terms and form of address, and fit (length, tone). Placeholders, tags, ICU structure and',
  'Keep terms must be as in the English. Where a unit has a "note", a check found that problem: correct it.',
].join('\n');

export const REVIEW_ANSWER = [
  'Answer with one JSON object and nothing else:',
  '{"verdict": {"value": "native" | "usable" | "cannot", "reason": "…"}, "items": [{"key": "…", "result": "pass"} | {"key": "…", "result": "corrected", "message": "…", "reason": "…"}]}',
  'One item per key above: "pass" when the translation is right as it is, otherwise "corrected" with the whole',
  'corrected message and a one-line reason. The verdict says whether this language can be written as a native',
  'would ("native"), understandably but not natively ("usable"), or not well enough to ship ("cannot").',
].join('\n');

// quality-check: error-reports
export interface ReviewPromptOptions {
  /** Extra instruction and answer text (the error-reports quality check). */
  readonly extra?: string;
}

/** The review prompt for `items`. */
export function reviewPrompt(
  input: BriefInput,
  items: readonly ReviewItem[],
  // quality-check: error-reports
  options: ReviewPromptOptions = {},
): string {
  const units = items.map((item) => ({ ...itemView(item), translation: item.translation }));
  let answer = REVIEW_ANSWER;
  // quality-check: error-reports
  if (options.extra !== undefined) answer = `${REVIEW_ANSWER}\n${options.extra}`;
  return [...briefSections(input), `# Review\n\n${REVIEW_INSTRUCTIONS}\n\n${JSON.stringify(units, null, 2)}`, `# Answer\n\n${answer}`].join('\n\n') + '\n';
}

const VERDICTS = new Set(['native', 'usable', 'cannot']);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The first JSON object in a reply: models may wrap it in a code fence or a sentence. */
export function jsonOf(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return undefined;
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as unknown;
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function verdictOf(raw: unknown): Verdict {
  if (isRecord(raw) && typeof raw['value'] === 'string' && VERDICTS.has(raw['value'])) {
    const value = raw['value'] as Verdict['value'];
    return typeof raw['reason'] === 'string' && raw['reason'] !== '' ? { value, reason: raw['reason'] } : { value };
  }
  // No readable verdict: the fail-closed reading of silence is not "native".
  return { value: 'usable', reason: 'no verdict in the answer' };
}

const itemsOf = (raw: Record<string, unknown> | undefined): Record<string, unknown>[] =>
  raw !== undefined && Array.isArray(raw['items']) ? (raw['items'] as unknown[]).filter(isRecord) : [];

/** A translate reply's answer; items without a string key and message are left out. */
export function parseTranslate(text: string): TranslateAnswer {
  const raw = jsonOf(text);
  const items = itemsOf(raw).flatMap((item) =>
    typeof item['key'] === 'string' && typeof item['message'] === 'string'
      ? [{ key: item['key'], message: item['message'], ...(typeof item['doubt'] === 'string' ? { doubt: item['doubt'] } : {}) }]
      : [],
  );
  return { verdict: verdictOf(raw?.['verdict']), items };
}

/** A review reply's answer; a correction without a message string is left out, so the key counts as unreviewed. */
export function parseReview(text: string): ReviewAnswer {
  const raw = jsonOf(text);
  const items = itemsOf(raw).flatMap((item): ReviewAnswer['items'][number][] => {
    const key = item['key'];
    if (typeof key !== 'string') return [];
    if (item['result'] === 'pass') return [{ key, result: 'pass' }];
    if (item['result'] === 'corrected' && typeof item['message'] === 'string') {
      const reason = typeof item['reason'] === 'string' ? { reason: item['reason'] } : {};
      return [{ key, result: 'corrected', message: item['message'], ...reason }];
    }
    return [];
  });
  return { verdict: verdictOf(raw?.['verdict']), items };
}
