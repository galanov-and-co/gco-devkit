/**
 * The one pattern type the `ssr-format` island formats at runtime, declared for the compiled formatter as the
 * live-count fixture declares it (PD-80): `writeCompiledNumber` emits `./format-data/hy.js` for this list alone.
 * The page's own `{n, number}` uses the default options, up to three fraction digits, which lie outside it.
 */
export const SSR_FORMAT_PATTERN_TYPES = [
  { name: 'integer count with grouping', set: 'number', options: { maximumFractionDigits: 0 } },
] as const;

/** The options the island formats its count with after hydration: the declared type's. */
export const SSR_FORMAT_COUNT_OPTIONS = SSR_FORMAT_PATTERN_TYPES[0].options;
