/**
 * Serbian Cyrillic to Latin (Gaj's alphabet; decisions.md PD-22), letter for letter: `љ`, `њ` and `џ` become the
 * digraphs `lj`, `nj` and `dž`, written `LJ` beside another capital and `Lj` otherwise.
 */
const LOWER: Readonly<Record<string, string>> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', ђ: 'đ', е: 'e', ж: 'ž', з: 'z', и: 'i', ј: 'j', к: 'k', л: 'l', љ: 'lj',
  м: 'm', н: 'n', њ: 'nj', о: 'o', п: 'p', р: 'r', с: 's', т: 't', ћ: 'ć', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'č',
  џ: 'dž', ш: 'š',
};

/** The table, for the transliteration's identity (a table change retranslates by hash). */
export const SR_TABLE: Readonly<Record<string, string>> = LOWER;

const isUpper = (ch: string | undefined): boolean => ch !== undefined && ch !== ch.toLowerCase();

/** `text` in Serbian Latin; any character outside the table stays as it is. */
export function serbianToLatin(text: string): string {
  const chars = [...text];
  return chars
    .map((ch, i) => {
      const lower = ch.toLowerCase();
      const latin = LOWER[lower];
      if (latin === undefined) return ch;
      if (ch === lower) return latin;
      // A capital digraph: all capitals beside another capital (ЉУБАВ, АЉ), title case otherwise (Љубав).
      const allCaps = isUpper(chars[i + 1]) || (isUpper(chars[i - 1]) && !/\p{L}/u.test(chars[i + 1] ?? ''));
      return allCaps ? latin.toUpperCase() : (latin[0] as string).toUpperCase() + latin.slice(1);
    })
    .join('');
}
