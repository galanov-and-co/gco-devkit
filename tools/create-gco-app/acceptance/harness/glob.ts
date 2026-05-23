/**
 * A faithful equivalent of lefthook's `gobwas` glob matcher (execution plan
 * §6.5 — lefthook glob sanity).
 *
 * WHY a custom matcher. The scaffolded `lefthook.yml` declares
 * `glob_matcher: gobwas`, so lefthook compiles every hook `glob:` with
 * github.com/gobwas/glob. Lefthook calls `glob.Compile(pattern)` with NO
 * separator argument — and that is the load-bearing detail:
 *
 *  - With no separators, gobwas `*` and `?` match ANY character, INCLUDING
 *    `/`. So `frontend/main/src/*.{ts,tsx}` matches `frontend/main/src/x.ts`
 *    AND `frontend/main/src/config/x.ts` — i.e. `*` behaves like a recursive
 *    `**`. (The comment lefthook scaffolds into `lefthook.yml` —  "to match 0
 *    or more depth directories we use /*.{}" — describes exactly this.)
 *  - `{a,b,c}` is alternation.
 *  - `[...]` is a character class; `[!...]` / `[^...]` is negation.
 *  - `**` is also "match anything".
 *
 * A plain `minimatch`/`picomatch` matcher would NOT replicate this: their `*`
 * stops at `/` by default, so `frontend/main/src/*.css` would (wrongly) match
 * zero files even though gobwas matches `src/styles/global.css`. That is the
 * exact false-negative the §6.5 check must avoid.
 *
 * CHOICE: rather than add a Go dependency or a JS gobwas port (none is in the
 * dependency tree), we translate the gobwas pattern to a JS `RegExp`. The
 * lefthook globs the scaffolder emits use only `*`, `**`, `?`, `{…}` and
 * literal path text — a small, well-defined subset — so a direct
 * pattern→regex translation is exact for them. The translation is documented
 * token-by-token in `gobwasToRegExp` and unit-coverable.
 *
 * Matching is done against scaffold-relative POSIX paths (forward slashes),
 * which is how lefthook sees staged files.
 */

/**
 * Translate a gobwas glob pattern (compiled with no separators, lefthook's
 * mode) into an anchored `RegExp` that matches a whole path.
 *
 * Supported tokens (the full set the scaffolder emits):
 *  - `*`  → `.*`   (matches any run of chars, crosses `/` — no-separator mode)
 *  - `**` → `.*`   (same as `*` in no-separator mode)
 *  - `?`  → `.`    (any single char, crosses `/`)
 *  - `{a,b,c}` → `(?:a|b|c)`  (alternation; commas split, nested braces error)
 *  - `[abc]` / `[a-z]` / `[!..]` / `[^..]` → JS char class
 *  - every other char → escaped literal
 */
export function gobwasToRegExp(pattern: string): RegExp {
  let out = '';
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '*') {
      // `*` or `**` — both "anything" in no-separator mode.
      if (pattern[i + 1] === '*') i++;
      out += '.*';
      i++;
      continue;
    }
    if (ch === '?') {
      out += '.';
      i++;
      continue;
    }
    if (ch === '{') {
      const close = pattern.indexOf('}', i);
      if (close === -1) {
        throw new Error(`gobwas glob: unterminated '{' in "${pattern}"`);
      }
      const body = pattern.slice(i + 1, close);
      if (body.includes('{')) {
        throw new Error(`gobwas glob: nested '{' unsupported in "${pattern}"`);
      }
      const alts = body.split(',').map((alt) => escapeRegExp(alt));
      out += `(?:${alts.join('|')})`;
      i = close + 1;
      continue;
    }
    if (ch === '[') {
      const close = pattern.indexOf(']', i);
      if (close === -1) {
        throw new Error(`gobwas glob: unterminated '[' in "${pattern}"`);
      }
      let body = pattern.slice(i + 1, close);
      // gobwas negation is `!`; JS uses `^`.
      if (body.startsWith('!')) body = '^' + body.slice(1);
      out += `[${body}]`;
      i = close + 1;
      continue;
    }
    out += escapeRegExp(ch ?? '');
    i++;
  }
  return new RegExp(`^${out}$`);
}

/** Escape a literal string for safe inclusion in a RegExp. */
function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True when `relPath` (a scaffold-relative POSIX path) matches the gobwas
 * `pattern`. This is the single predicate the §6.5 lefthook test uses.
 */
export function gobwasMatch(pattern: string, relPath: string): boolean {
  return gobwasToRegExp(pattern).test(relPath);
}

/**
 * Count how many of `relPaths` match a gobwas `pattern`. The §6.5 "did real
 * work" assertion needs `>= 1` for every hook glob.
 */
export function countGobwasMatches(
  pattern: string,
  relPaths: readonly string[],
): number {
  const re = gobwasToRegExp(pattern);
  let n = 0;
  for (const p of relPaths) if (re.test(p)) n++;
  return n;
}
