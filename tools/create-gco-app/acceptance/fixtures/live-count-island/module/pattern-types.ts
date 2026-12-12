/**
 * The pattern types the live-count island formats at runtime, declared:
 * a compiled formatter is measured for these types only, and an empty list is a refusal. Each entry is the
 * formatter set and the options the island passes. The compiled formatter covers this list.
 */
export const LIVE_COUNT_PATTERN_TYPES = [
  { name: 'integer count with grouping', set: 'number', options: { maximumFractionDigits: 0 } },
] as const;

/** The options `LiveCount.svelte` formats with: the one declared type's. */
export const LIVE_COUNT_OPTIONS = LIVE_COUNT_PATTERN_TYPES[0].options;

/**
 * A number type the list does not declare: a percent. `LiveCountShare.svelte` formats with it beside the count, so
 * its page formats the number set through FormatJS alone.
 */
export const UNDECLARED_PERCENT_OPTIONS = { style: 'percent' } as const;
