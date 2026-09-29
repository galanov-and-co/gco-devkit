/**
 * The one split of a message into text and tagged spans (decisions.md PD-02).
 * `t.html` and `t.jsx` both render it; neither entry exports it.
 */

/** A tag of the message with its content, split the same way. */
export interface Span {
  readonly tag: string;
  readonly children: readonly Part[];
}
export type Part = string | Span;

/** A tag handler for the formatter: it records the span and renders nothing. */
export const spanOf =
  (tag: string) =>
  (children: Part[]): Span => ({ tag, children });

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** HTML-escapes `&<>"'`; U+2068 and U+2069 pass through. */
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

/**
 * The split rendered as HTML: every text node escaped, each span given to its
 * mapping with its escaped inner HTML. A mapping's return is trusted.
 */
export function toHtml(parts: readonly Part[], tags: Readonly<Record<string, (innerHtml: string) => string>>): string {
  let out = '';
  for (const part of parts) {
    out += typeof part === 'string' ? escapeHtml(part) : String((Object.hasOwn(tags, part.tag) ? tags[part.tag] : undefined)?.(toHtml(part.children, tags)));
  }
  return out;
}
