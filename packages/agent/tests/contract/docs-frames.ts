// The docs frames' inventory (D3), as each package holding recordings checks its own: a recording for a vendor state
// that cannot be provoked on purpose carries `source: 'docs'` and its `ref`, and the package's `docs-frames.json`
// lists every one, so adding or replacing one is a visible diff. The core's is ./docs-frames.unit.test.ts; a harness
// package's is its own tests/contract/docs-frames.unit.test.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

export interface DocsFrameEntry {
  /** The recording's path under `tests/contract/recordings/`. */
  readonly file: string;
  /** The vendor doc URL, or the source path at the pinned version. */
  readonly ref: string;
}

export interface RecordingFile {
  readonly file: string;
  readonly content: unknown;
}

/** Every difference between the docs frames on disk and the inventory, and every docs frame without a `ref`. */
export function docsFrameProblems(
  recordings: readonly RecordingFile[],
  inventory: readonly DocsFrameEntry[],
): string[] {
  const problems: string[] = [];
  const onDisk = new Map<string, string | undefined>();
  for (const { file, content } of recordings) {
    const { source, ref } = (content ?? {}) as { source?: unknown; ref?: unknown };
    if (source !== 'docs') continue;
    if (typeof ref !== 'string' || ref === '') problems.push(`${file}: a docs frame without ref`);
    onDisk.set(file, typeof ref === 'string' ? ref : undefined);
  }
  for (const [file, ref] of onDisk) {
    const entry = inventory.find((e) => e.file === file);
    if (entry === undefined) problems.push(`${file}: a docs frame missing from docs-frames.json`);
    else if (ref !== undefined && entry.ref !== ref)
      problems.push(`${file}: ref ${ref} differs from docs-frames.json's ${entry.ref}`);
  }
  for (const entry of inventory) {
    if (!onDisk.has(entry.file))
      problems.push(`${entry.file}: in docs-frames.json but not a docs frame on disk`);
  }
  return problems;
}

export function readRecordings(dir: string): RecordingFile[] {
  let names: string[];
  try {
    names = readdirSync(dir, { recursive: true, encoding: 'utf8' });
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith('.json'))
    .map((name) => ({
      file: relative(dir, join(dir, name)),
      content: JSON.parse(readFileSync(join(dir, name), 'utf8')) as unknown,
    }));
}

/** The inventory beside a package's recordings: `<contract>/docs-frames.json`. */
export function readInventory(contract: string): DocsFrameEntry[] {
  return JSON.parse(readFileSync(join(contract, 'docs-frames.json'), 'utf8')) as DocsFrameEntry[];
}
