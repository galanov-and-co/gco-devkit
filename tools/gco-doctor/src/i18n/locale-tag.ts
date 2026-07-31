/**
 * The single definition of a well-formed locale tag.
 *
 * Three callers need one and must not disagree: the `create --locale` flags, the
 * `gco-doctor` i18n rule that checks a hand-edited `.gco.spec.json`, and the T1
 * acceptance sweep over every scaffold's emitted manifest. A second definition
 * is how `--locale` came to reject tags the doctor accepted.
 *
 * `Intl.getCanonicalLocales` alone is not enough, in either direction:
 *
 * - BCP 47 allows a 4–8 letter primary subtag (reserved / registered for future
 *   use), so `english` and `German` pass it unchanged — exactly the typo a
 *   `--locale` flag invites. No assigned ISO 639 language code is longer than 3
 *   letters.
 * - It also blesses Unicode extension sequences: `en-US-u-ca-buddhist` is
 *   canonical BCP 47, and would become the catalog filename
 *   `messages/en-US-u-ca-buddhist.json`. A calendar preference is not a market.
 *
 * So the shape is pinned as well: a 2–3 letter language subtag followed by
 * script/region/variant subtags of 2–8 characters each. The single-letter
 * singleton (`-u-`, `-t-`, `-x-`) that opens every extension sequence cannot
 * match it.
 */
const WELL_FORMED_TAG = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/**
 * Canonicalize a locale tag (`pt-br` → `pt-BR`), so a tag has exactly one
 * spelling in the manifest and in every surface derived from it.
 *
 * Returns `null` when the tag is not a well-formed BCP 47 locale tag. Callers
 * decide what that means: the CLI refuses to scaffold, the doctor reports it.
 */
export function canonicalizeLocaleTag(tag: string): string | null {
  let canonical: string | undefined;
  try {
    [canonical] = Intl.getCanonicalLocales(tag);
  } catch {
    return null;
  }
  if (canonical === undefined || !WELL_FORMED_TAG.test(canonical)) return null;
  return canonical;
}
