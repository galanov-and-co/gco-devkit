/**
 * The values the `hy` E2E fixture formats (phase-7-cldr-data.md step 9, plan.md Phase 7 Q4), and what each surface
 * must print for them in Armenian. The numbers are CLDR 48's, as Node 26 (ICU 78.3, CLDR 48.0) prints them with its own
 * `hy` data, and the date is CLDR 49's, as the pinned FormatJS prints it: Node's own `hy` date differs from it, so
 * every runtime formats `hy` dates through FormatJS (the i18n README, "Re-probing the engines"). `U+00A0` groups the
 * digits.
 */
export const NUMBER = 1234567.891;
export const COUNT = 1234567;
/** 2026-01-15 at noon UTC, formatted with `DATE_OPTIONS`. */
export const DAY_ISO = '2026-01-15T12:00:00.000Z';
export const DATE_OPTIONS = { dateStyle: 'long', timeZone: 'UTC' } as const;
/** The declared compiled type (the live-count fixture's): an integer count with grouping. */
export const COUNT_OPTIONS = { maximumFractionDigits: 0 } as const;

export const HY_NUMBER = '1 234 567,891';
export const HY_COUNT = '1 234 567';
export const HY_DATE = '2026 թ. հունվարի 15';
