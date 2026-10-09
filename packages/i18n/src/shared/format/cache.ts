/**
 * Formatter memoization.
 *
 * `Intl` constructors are among the most expensive calls in a render path —
 * each one resolves locale data. Constructing them per call inside a list is a
 * measurable stall on a mid-range device, so every wrapper in this package
 * shares one cached constructor per (locale, options) pair.
 *
 * The key is the locale, a space, then a JSON encoding of the options. A space
 * cannot occur in a `LocaleTag` — the validator admits only letters, digits and
 * hyphens — so the two halves can never be confused for one another. It is
 * deliberately a printable character: an earlier revision separated them with a
 * literal NUL, which made this file binary to git, so it rendered no diff on a
 * pull request and could not be three-way merged.
 *
 * Two option objects differing only in key order key differently; that costs one
 * extra cached formatter and never returns a wrong one.
 */

/**
 * How many formatters one wrapper caches before the cache is dropped.
 *
 * A project's locale set is small and its option sets are usually a handful of
 * literals, so this is never reached in normal use. It exists because the
 * `get*` functions are exported: an options object built from data — a per-row
 * `maximumFractionDigits`, say — would otherwise grow the map without bound for
 * the life of the process. Clearing wholesale rather than evicting one entry
 * keeps this to three lines, and the cost of being wrong is a few
 * reconstructions.
 */
const MAX_CACHED_FORMATTERS = 256;

const caches = new Set<Map<string, unknown>>();

/**
 * Drops cached formatters, since registered FormatJS data changes what a constructor builds: every one, or only those
 * whose key's locale `affected` holds for. Each locale is asked once per call.
 */
export function clearFormatterCaches(affected?: (locale: string) => boolean): void {
  const verdicts = new Map<string, boolean>();
  for (const cache of caches) {
    if (affected === undefined) {
      cache.clear();
      continue;
    }
    for (const key of cache.keys()) {
      const space = key.indexOf(' ');
      const locale = space === -1 ? key : key.slice(0, space);
      let verdict = verdicts.get(locale);
      if (verdict === undefined) {
        verdict = affected(locale);
        verdicts.set(locale, verdict);
      }
      if (verdict) cache.delete(key);
    }
  }
}

/** Wrap an `Intl` constructor so repeated calls reuse one instance. */
export function memoizeFormatter<TFormatter, TOptions extends object>(
  construct: (locale: string, options: TOptions | undefined) => TFormatter,
): (locale: string, options?: TOptions) => TFormatter {
  const cache = new Map<string, TFormatter>();
  caches.add(cache);

  return (locale: string, options?: TOptions): TFormatter => {
    const key = options === undefined ? locale : `${locale} ${JSON.stringify(options)}`;
    const cached = cache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    if (cache.size >= MAX_CACHED_FORMATTERS) {
      cache.clear();
    }
    const formatter = construct(locale, options);
    cache.set(key, formatter);
    return formatter;
  };
}
