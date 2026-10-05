// The docs frames' inventory (D3): a recording for a vendor state that cannot be provoked on purpose carries
// `source: 'docs'` and its `ref`; `docs-frames.json` lists every one, so adding or replacing one is a visible diff.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

import { RECORDINGS_DIR } from './record.js';

export interface DocsFrameEntry {
  /** The recording's path under `tests/contract/recordings/`. */
  readonly file: string;
  /** The vendor doc URL, or the source path at the pinned version. */
  readonly ref: string;
}

interface RecordingFile {
  readonly file: string;
  readonly content: unknown;
}

/** Every difference between the docs frames on disk and the inventory, and every docs frame without a `ref`. */
function docsFrameProblems(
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

function readRecordings(dir: string): RecordingFile[] {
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

describe('docs frames (D3)', () => {
  const docs = (ref?: string) => ({
    source: 'docs',
    ...(ref === undefined ? {} : { ref }),
    vendor: 'v',
    case: 'c',
    frames: [],
  });

  it('the frames on disk equal the inventory', () => {
    const inventory = JSON.parse(
      readFileSync(join(import.meta.dirname, 'docs-frames.json'), 'utf8'),
    ) as DocsFrameEntry[];
    expect(docsFrameProblems(readRecordings(RECORDINGS_DIR), inventory)).toEqual([]);
  });

  it('fails on a docs frame without ref', () => {
    expect(
      docsFrameProblems(
        [{ file: 'a/error-limit.json', content: docs() }],
        [{ file: 'a/error-limit.json', ref: 'x' }],
      ),
    ).toEqual(['a/error-limit.json: a docs frame without ref']);
  });

  it('fails on any difference between the docs frames and the inventory', () => {
    const recordings = [
      { file: 'a/error-limit.json', content: docs('https://vendor.example/limits') },
      { file: 'a/error-refusal.json', content: docs('src/errors.ts@1.2.3') },
      { file: 'a/input-text.json', content: { source: 'live', frames: [] } },
    ];
    expect(
      docsFrameProblems(recordings, [
        { file: 'a/error-limit.json', ref: 'https://vendor.example/other' },
        { file: 'a/input-text.json', ref: 'x' },
      ]),
    ).toEqual([
      "a/error-limit.json: ref https://vendor.example/limits differs from docs-frames.json's https://vendor.example/other",
      'a/error-refusal.json: a docs frame missing from docs-frames.json',
      'a/input-text.json: in docs-frames.json but not a docs frame on disk',
    ]);
    expect(
      docsFrameProblems(recordings.slice(0, 2), [
        { file: 'a/error-limit.json', ref: 'https://vendor.example/limits' },
        { file: 'a/error-refusal.json', ref: 'src/errors.ts@1.2.3' },
      ]),
    ).toEqual([]);
  });

  it('reads recordings under a directory, and none from a missing one', () => {
    expect(readRecordings(join(import.meta.dirname, 'no-such-dir'))).toEqual([]);
  });
});
