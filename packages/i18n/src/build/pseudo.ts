/**
 * The pseudo-locales' fixed transforms, which `gco-i18n translate` writes instead of calling a model:
 *
 * - `en-XA`: every literal letter accented, the message bracketed and padded by about 30%, so clipped, concatenated
 *   or hard-coded text shows;
 * - `ar-XB`: every literal run forced right to left (RLO … PDF), the message wrapped in RLM marks and bracket pairs
 *   mirrored, so RTL layout is exercised.
 *
 * Both open with `PSEUDO_SENTINEL`, which real text cannot contain: the scan for pseudo text asserts on it, not on
 * accents or bidi marks, which real French, Vietnamese, Arabic and Hebrew carry too.
 *
 * Only literal text changes. The message is parsed with source locations, and each literal's source span is
 * rewritten in place: placeholders, tags, ICU structure, number and date styles and the escaping quotes stay byte for
 * byte, and nothing the transform inserts is ICU syntax.
 */
import { parse } from '@formatjs/icu-messageformat-parser';

import { ACCENTED, MIRRORED, bracketAndPad, forceRightToLeft, markRightToLeft } from '../pseudo/transform.js';
import type { PseudoTag } from '../pseudo/transform.js';
import { rewriteLiterals } from './literals.js';
import type { Located, Span } from './literals.js';

export { PSEUDO_SENTINEL } from '../pseudo/transform.js';
export type { PseudoTag } from '../pseudo/transform.js';

export interface PseudoOptions {
  /** Terms left as they are (the spec's `keep`). */
  readonly keep?: readonly string[];
}

const PLURAL = 6;

/**
 * The source spans of the plural and selectordinal variants `tag` never selects (`ar-XB` selects Arabic's
 * categories, which have no ordinal "one"), each from its keyword to the whitespace after its closing brace: the
 * compiler refuses them, as it would in a real translation.
 */
function unselectedSpans(message: string, elements: readonly Located[], tag: string, spans: Span[] = []): Span[] {
  for (const element of elements) {
    if (element.children !== undefined) unselectedSpans(message, element.children, tag, spans);
    const categories = element.type === PLURAL ? new Intl.PluralRules(tag, { type: element.pluralType ?? 'cardinal' }).resolvedOptions().pluralCategories : undefined;
    for (const [key, option] of Object.entries(element.options ?? {})) {
      const removed = categories !== undefined && !key.startsWith('=') && !(categories as readonly string[]).includes(key);
      if (removed && option.location !== undefined) {
        let end = option.location.end.offset;
        while (/\s/.test(message[end] ?? '')) end += 1;
        spans.push({ start: message.lastIndexOf(key, option.location.start.offset), end });
      } else unselectedSpans(message, option.value, tag, spans);
    }
  }
  return spans;
}

/** `message` without `spans`. */
function without(message: string, spans: readonly Span[]): string {
  let out = message;
  for (const { start, end } of [...spans].sort((a, b) => b.start - a.start)) out = out.slice(0, start) + out.slice(end);
  return out;
}

/** Maps each character of `text` outside the keep terms; quotes and escapes are not letters, so they stay. */
function mapText(text: string, map: (ch: string) => string, keep: readonly string[]): string {
  let out = '';
  for (let i = 0; i < text.length; ) {
    const term = keep.find((t) => t !== '' && text.startsWith(t, i));
    if (term !== undefined) {
      out += term;
      i += term.length;
    } else {
      out += map(text[i]!);
      i += 1;
    }
  }
  return out;
}

/**
 * `message` (English ICU) as `tag`'s pseudo text.
 * @throws when `message` is not valid ICU, as the compiler would report it.
 */
export function pseudoLocalize(message: string, tag: PseudoTag, options: PseudoOptions = {}): string {
  const keep = options.keep ?? [];
  if (tag === 'ar-XB') {
    const selected = without(message, unselectedSpans(message, parse(message, { captureLocation: true }), tag));
    const body = rewriteLiterals(selected, (text) => (text.trim() === '' ? text : forceRightToLeft(mapText(text, (ch) => MIRRORED[ch] ?? ch, keep))));
    return markRightToLeft(body);
  }
  let letters = 0;
  const body = rewriteLiterals(message, (text) =>
    mapText(
      text,
      (ch) => {
        const accented = ACCENTED[ch];
        if (accented === undefined) return ch;
        letters += 1;
        return accented;
      },
      keep,
    ),
  );
  return bracketAndPad(body, letters);
}
