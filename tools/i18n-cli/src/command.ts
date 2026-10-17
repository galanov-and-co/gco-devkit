/**
 * The `gco-i18n translate` command a message prints for a reader to run. A run needs the owner's go-ahead and its two
 * caps, and exits 2 before any call without them, so every printed command carries the three flags.
 */

/** The flags every `gco-i18n translate` run needs: the go-ahead id and its call and output-token caps. */
export const GO_AHEAD_FLAGS = '--go-ahead <id> --max-calls <n> --max-output-tokens <n>';

/** `gco-i18n translate` with the go-ahead flags, then `rest` (further flags) when given. */
export const translateWithGoAhead = (rest?: string): string =>
  `gco-i18n translate ${GO_AHEAD_FLAGS}${rest === undefined || rest === '' ? '' : ` ${rest}`}`;
