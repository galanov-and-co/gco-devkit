/**
 * Which `astro preview` servers belong to one frontend directory, found by
 * process, never by port.
 *
 * The port says nothing about whose server it is: Astro moves past a taken
 * port, so two checkouts or lanes running at once each get their own, and a
 * port-based sweep would stop the other run's server. A server belongs to the
 * directory when its command line carries `--root <dir>` (the scaffolded a11y
 * script starts Astro that way, and Astro forwards it to the daemon it forks)
 * or when the directory's `.astro/preview.json` names it.
 *
 * Pure, so the a11y rows' leak guard can be proved red and green in a unit
 * test: a matcher that never matches would leave those rows green.
 */

/** `s` as a literal inside a regular expression. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The pids, as strings, of the `astro preview` processes in `psListing` that
 * belong to one of `roots`.
 *
 * @param psListing - `ps -axww -o pid=,command=` output.
 * @param roots - the directory in each form a command line may name it (as
 *   given, and its realpath: on macOS `/var` is `/private/var`).
 * @param lockPids - the pid each root's `.astro/preview.json` records. Counted
 *   only while that pid is still an astro preview: a stale lock can name a
 *   reused pid.
 */
export function ownedPreviewPids(
  psListing: string,
  roots: readonly string[],
  lockPids: readonly number[],
): string[] {
  const previews = new Map<string, string>();
  for (const line of psListing.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (match && /\bastro\b/.test(match[2]!) && /\spreview(\s|$)/.test(match[2]!)) {
      previews.set(match[1]!, match[2]!);
    }
  }
  const owned = new Set<string>();
  for (const [pid, command] of previews) {
    if (
      roots.some((root) => new RegExp(`--root[ =]${escapeRegExp(root)}/?(\\s|$)`).test(command))
    ) {
      owned.add(pid);
    }
  }
  for (const pid of lockPids) {
    if (previews.has(String(pid))) owned.add(String(pid));
  }
  return [...owned];
}
