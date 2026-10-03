/**
 * Slice a RESOLVED message around a non-translated token so one fragment of it
 * can be rendered differently — an emphasised file path, a highlighted code
 * span — without putting markup in the catalog.
 *
 * WHY NOT INLINE MARKUP: `portfolio/rules/i18n.md` §3 restricts message syntax to plain
 * interpolation and ICU plural/select, and permits inline markup ONLY where the
 * alternative is concatenation. It is not, here: the message stays ONE key
 * (`Edit {path} to get started.`), the translator controls the whole sentence
 * including where the placeholder sits, and this function slices the string
 * the message runtime already resolved. Nothing translated is ever concatenated, so word
 * order cannot drift — which is the property §2's no-concatenation rule exists
 * to protect. Keeping markup out of the catalog is also what keeps it readable
 * by the web runtime, which speaks a different markup syntax
 * (`portfolio/overview/i18n.md`, "Why the message runtimes differ by platform").
 *
 * The token is the INTERPOLATED value, never a translated fragment — a file
 * path is developer-facing and stays untranslated (§2).
 *
 * @returns The alternating parts, token included. A translation that drops the
 *   placeholder yields the sentence as a single part: the emphasis is lost, no
 *   text is.
 */
export function splitAroundToken(text: string, token: string): string[] {
  if (token === '') return [text];

  const parts: string[] = [];
  let rest = text;
  let at = rest.indexOf(token);
  while (at !== -1) {
    parts.push(rest.slice(0, at), token);
    rest = rest.slice(at + token.length);
    at = rest.indexOf(token);
  }
  parts.push(rest);
  return parts;
}
