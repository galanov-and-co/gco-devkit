/**
 * Native digits to ASCII (decisions.md PD-41 A2): the formatters print native
 * digits in `fa` and `ar`, so users type them into fields a numeric parse or a
 * digit strip reads.
 */

const DECIMAL = /\p{Nd}/u;
const DECIMALS = /\p{Nd}/gu;

/**
 * A digit's value. Unicode encodes every decimal digit set as ten contiguous
 * code points from its zero, so the value is the distance from the start of the
 * run of digits, modulo ten (runs of adjacent sets, such as the mathematical
 * digits, stay aligned).
 */
function digitValue(digit: string): number {
  const cp = digit.codePointAt(0) ?? 0;
  let start = cp;
  while (DECIMAL.test(String.fromCodePoint(start - 1))) start -= 1;
  return (cp - start) % 10;
}

/** Maps every `\p{Nd}` digit to ASCII 0–9 and changes nothing else. */
export function toAsciiDigits(s: string): string {
  return s.replace(DECIMALS, (d) => String(digitValue(d)));
}
