/**
 * The `gco-i18n` commands a message prints for a reader to run. A `translate` run that calls a model needs the owner's
 * go-ahead and its two caps, and exits 2 before any call without them, so a printed command for one carries the three
 * flags. What needs no model names a command that spends nothing: `sync` for the copies, `translate --max-calls 0`
 * for a pseudo-locale or a transliterated language.
 */

/** Writes the copies of the `translate: false` texts, with every other file sync owns. */
export const SYNC = 'gco-i18n sync';

/** Writes what a transform writes from the values on disk, and calls no model. */
export const TRANSLATE_WITHOUT_MODEL = 'gco-i18n translate --max-calls 0';

/** The flags every `gco-i18n translate` run that calls a model needs: the go-ahead id and its call and output-token caps. */
export const GO_AHEAD_FLAGS = '--go-ahead <id> --max-calls <n> --max-output-tokens <n>';

/** `gco-i18n translate` with the go-ahead flags, then `rest` (further flags) when given. */
export const translateWithGoAhead = (rest?: string): string =>
  `gco-i18n translate ${GO_AHEAD_FLAGS}${rest === undefined || rest === '' ? '' : ` ${rest}`}`;
