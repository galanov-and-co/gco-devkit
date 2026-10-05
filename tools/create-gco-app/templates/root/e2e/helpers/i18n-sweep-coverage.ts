/**
 * The pseudo-locale sweep's coverage judgement (`i18n-sweep.e2e.test.ts`): which of the strings read from a page
 * are not pseudo-localized. It imports nothing, so it can be tested without a browser.
 */

export interface Locus {
  readonly kind: 'text' | 'attribute' | 'title' | 'meta' | 'json-ld';
  readonly where: string;
  readonly value: string;
}

/**
 * The innermost pseudo-localized message, so that a message nested in another, through an argument, is removed
 * first: `en-XA`'s sentinel and bracket pair, or `ar-XB`'s sentinel and right-to-left marks, around everything the
 * message rendered, its arguments included.
 */
const INNERMOST_RUN = /⁣⁣(?:\[(?:(?!⁣⁣)[^\]])*\]|‏(?:(?!⁣⁣)[^‏])*‏)/gu;

/**
 * Metadata that is exactly one unreplaced scaffold token: copy nobody has written yet. Its key is
 * `"translate": false` in `i18n/en.json`, so the pseudo-locales hold the token as it stands, and `gco-doctor`
 * is the gate that reports it. Once it is replaced, the copy must be pseudo-localized like any other.
 */
const UNWRITTEN = /^__PLACEHOLDER_[A-Z]+(?:_[A-Z]+)*__$/u;
const unwritten = (locus: Locus): boolean =>
  (locus.kind === 'meta' || locus.kind === 'json-ld') && UNWRITTEN.test(locus.value);

/**
 * The loci with a letter left once every pseudo-localized run and the site name are removed, an unwritten
 * token aside.
 */
export function uncovered(loci: readonly Locus[], siteName: string): string[] {
  const name = new RegExp(
    `(?<!\\p{L})${siteName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\p{L})`,
    'gu',
  );
  return loci.flatMap((locus) => {
    if (unwritten(locus)) return [];
    let rest = locus.value;
    for (let before = ''; before !== rest;) {
      before = rest;
      rest = rest.replace(INNERMOST_RUN, ' ');
    }
    rest = rest.replace(name, ' ');
    return /\p{L}/u.test(rest) ? [`${locus.where}: ${JSON.stringify(locus.value)}`] : [];
  });
}
