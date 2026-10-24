/** Positive evidence from pnpm's append-only reporter, never its exit code alone. */
export function resolutionPerformed(output: string): boolean {
  const lines = output.replaceAll('\r', '\n');
  return (
    /^Progress: resolved\s+\d+/m.test(lines) &&
    !/^Already up to date\b/m.test(lines) &&
    !/^Lockfile is up to date, resolution step is skipped\b/m.test(lines)
  );
}
