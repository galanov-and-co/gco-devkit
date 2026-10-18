/**
 * A tag's language, script and region as the matcher reads them, before any alias table. A leaf with no registry
 * data, so `mode.ts` tells a pseudo-locale by its region without bundling the language rows.
 */

export interface Subtags {
  /** Lowercase, before alias rewriting. */
  readonly language: string;
  readonly script: string | undefined;
  readonly region: string | undefined;
}

/**
 * Parse and canonically case a tag's language, script and region, or `undefined` for a malformed one (`en_US`, `*`,
 * `english`). Surrounding whitespace is trimmed; variants and extensions are accepted and dropped.
 */
export function parseSubtags(value: string): Subtags | undefined {
  const subtags = value.trim().split('-');
  const first = subtags[0] ?? '';
  if (!/^[A-Za-z]{2,3}$/.test(first)) return undefined;
  const language = first.toLowerCase();
  let script: string | undefined;
  let region: string | undefined;
  let i = 1;
  if (/^[A-Za-z]{4}$/.test(subtags[i] ?? '')) {
    const s = subtags[i] ?? '';
    script = s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
    i += 1;
  }
  if (/^(?:[A-Za-z]{2}|\d{3})$/.test(subtags[i] ?? '')) {
    region = (subtags[i] ?? '').toUpperCase();
    i += 1;
  }
  for (; i < subtags.length; i += 1) {
    const subtag = subtags[i] ?? '';
    if (/^[0-9A-Za-z]$/.test(subtag)) break; // an extension or private use: the rest is its payload
    if (!/^(?:[0-9A-Za-z]{5,8}|\d[0-9A-Za-z]{3})$/.test(subtag)) return undefined;
  }
  if (i < subtags.length && subtags.slice(i).some((subtag) => !/^[0-9A-Za-z]{1,8}$/.test(subtag))) return undefined;
  return { language, script, region };
}
