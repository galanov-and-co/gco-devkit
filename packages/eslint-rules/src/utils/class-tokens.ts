/**
 * Tailwind class-string shape, shared by `no-physical-direction-class` and the
 * exported-object visitor of `no-hardcoded-user-string`.
 */

/**
 * One token of Tailwind's class shape: lowercase letters, digits and `-:/.!`,
 * with any non-whitespace inside `[...]`, so an arbitrary value such as
 * `bg-[#1A1A2E]` or `w-[calc(100%-1rem)]` counts, and inside Tailwind 4's
 * custom-property shorthand `(...)`, as in `left-(--gutter)`.
 */
const CLASS_TOKEN = /^(?:[a-z0-9\-:/.!]|\[[^\s\]]*\]|\([^\s)]*\))+$/;

/** The whitespace-separated tokens of a string, empty ones dropped. */
export function tokensOf(text: string): string[] {
  return text.split(/\s+/).filter((token) => token.length > 0);
}

/** Whether one token has Tailwind's class shape. */
export function isClassToken(token: string): boolean {
  return CLASS_TOKEN.test(token);
}

/**
 * Whether `text` reads as a class string: two or more whitespace-separated
 * tokens, every one of Tailwind's class shape. A single token is never
 * class-shaped on its own: `'uppercase'` is as likely an event name as a class.
 */
export function isClassShaped(text: string): boolean {
  const tokens = tokensOf(text);
  return tokens.length >= 2 && tokens.every(isClassToken);
}

/**
 * Split a class token into its variants and its utility:
 * `md:hover:!-ml-4` → `{ variants: ['md', 'hover'], utility: 'ml-4' }`.
 * The important marker (`!`, leading or trailing) and the negative sign are
 * dropped from the utility. Colons inside `[...]` do not split.
 */
export function splitVariants(token: string): { variants: string[]; utility: string } {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of token) {
    if (char === '[') depth += 1;
    if (char === ']') depth = Math.max(0, depth - 1);
    if (char === ':' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  const utility = current.replace(/^!/, '').replace(/!$/, '').replace(/^-/, '');
  return { variants: parts, utility };
}
