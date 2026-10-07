/**
 * The error-report weights, span shape and word count the drill reads (decisions.md PD-131): moved unchanged from the
 * error-reports check the tool carried through 3.0.1, which `translate` no longer has.
 */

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
