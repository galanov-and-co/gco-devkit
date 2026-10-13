// The core's docs frames' inventory (D3), and the check every package's inventory runs (./docs-frames.ts): a recording for a vendor state that cannot be provoked on purpose carries
// `source: 'docs'` and its `ref`; `docs-frames.json` lists every one, so adding or replacing one is a visible diff.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { docsFrameProblems, readInventory, readRecordings } from './docs-frames.js';
import { RECORDINGS_DIR } from './record.js';

describe('docs frames (D3)', () => {
  const docs = (ref?: string) => ({
    source: 'docs',
    ...(ref === undefined ? {} : { ref }),
    vendor: 'v',
    case: 'c',
    frames: [],
  });

  it('the frames on disk equal the inventory', () => {
    expect(
      docsFrameProblems(readRecordings(RECORDINGS_DIR), readInventory(import.meta.dirname)),
    ).toEqual([]);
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
