/**
 * One `Vary` value naming every header the given values name, each once (compared without case, the first spelling
 * kept) and in order; `*` when any value is `*`. A response built from another keeps the headers it varies on this
 * way, whatever the other varied on.
 */
export function mergeVary(...values: (string | null | undefined)[]): string {
  const names = new Map<string, string>();
  for (const value of values) {
    for (const raw of (value ?? '').split(',')) {
      const name = raw.trim();
      if (name === '*') return '*';
      if (name !== '' && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
    }
  }
  return [...names.values()].join(', ');
}
