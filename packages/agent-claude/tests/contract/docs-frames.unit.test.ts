// This package's docs frames' inventory (D3): `docs-frames.json` lists every recording under
// tests/contract/recordings/ that carries `source: 'docs'`, with its `ref`. The check is the core's.
import { describe, expect, it } from 'vitest';

import {
  docsFrameProblems,
  readInventory,
  readRecordings,
} from '../../../agent/tests/contract/docs-frames.js';
import { RECORDINGS_DIR } from '../../../agent/tests/contract/record.js';

describe('docs frames (D3)', () => {
  it('the frames on disk equal the inventory', () => {
    const recordings = readRecordings(RECORDINGS_DIR);
    expect(recordings.some((recording) => recording.file.startsWith('claude/'))).toBe(true);
    expect(docsFrameProblems(recordings, readInventory(import.meta.dirname))).toEqual([]);
  });
});
