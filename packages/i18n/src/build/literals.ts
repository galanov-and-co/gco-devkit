/**
 * Rewriting an ICU message's literal text in place, for the fixed transforms (pseudo-locales, transliteration). The
 * message is parsed with source locations, and each literal element's source span is rewritten: placeholders, tags,
 * ICU structure, number and date styles and the escaping quotes outside a span stay byte for byte.
 */
import { parse } from '@formatjs/icu-messageformat-parser';

export interface Span {
  readonly start: number;
  readonly end: number;
}

/** The parser's elements, as far as the transforms read them. */
export interface Located {
  readonly type: number;
  readonly pluralType?: Intl.PluralRuleType;
  readonly location?: { readonly start: { readonly offset: number }; readonly end: { readonly offset: number } };
  readonly children?: readonly Located[];
  readonly options?: Readonly<Record<string, { readonly value: readonly Located[]; readonly location?: Located['location'] }>>;
}

const LITERAL = 0;

/** The source span of every literal element, at any depth, in source order. */
function literalSpans(elements: readonly Located[], spans: Span[] = []): Span[] {
  for (const element of elements) {
    if (element.type === LITERAL && element.location !== undefined) {
      spans.push({ start: element.location.start.offset, end: element.location.end.offset });
    }
    if (element.children !== undefined) literalSpans(element.children, spans);
    for (const option of Object.values(element.options ?? {})) literalSpans(option.value, spans);
  }
  return spans.sort((a, b) => a.start - b.start);
}

/**
 * `message` with each literal span replaced by `rewrite(span source)`. The span source is raw ICU: an apostrophe may
 * be doubled (`''`) or quote a syntax character.
 * @throws when `message` is not valid ICU.
 */
export function rewriteLiterals(message: string, rewrite: (text: string) => string): string {
  const elements = parse(message, { captureLocation: true }) as unknown as Located[];
  let out = '';
  let at = 0;
  for (const { start, end } of literalSpans(elements)) {
    out += message.slice(at, start) + rewrite(message.slice(start, end));
    at = end;
  }
  return out + message.slice(at);
}

/** URLs and email addresses, which a transform leaves as they are (decisions.md PD-21 strips them the same way). */
const PROTECTED = /\b(?:https?:\/\/|www\.)\S+|\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/gu;

/**
 * `text` with `rewrite` applied to each run outside the `keep` terms, URLs and email addresses, which stay as they
 * are. Each run is passed whole, so a transform's context rules see its neighbours.
 */
export function rewriteUnprotected(text: string, keep: readonly string[], rewrite: (run: string) => string): string {
  const spans: Span[] = [];
  for (const match of text.matchAll(PROTECTED)) spans.push({ start: match.index, end: match.index + match[0].length });
  for (const term of keep) {
    if (term === '') continue;
    for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + term.length)) spans.push({ start: i, end: i + term.length });
  }
  spans.sort((a, b) => a.start - b.start);
  let out = '';
  let at = 0;
  for (const { start, end } of spans) {
    if (start < at) {
      // Overlapping a protected span already copied: copy what extends past it.
      if (end > at) out += text.slice(at, end);
      at = Math.max(at, end);
      continue;
    }
    out += rewrite(text.slice(at, start)) + text.slice(start, end);
    at = end;
  }
  return out + rewrite(text.slice(at));
}
