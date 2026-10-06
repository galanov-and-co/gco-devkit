// Every request the real Pi sends for a conversation, through the adapter (tests/fake/pi-driven.ts): which requests
// a turn makes, when they are made, and what each carries.
import { describe, expect, it } from 'vitest';

import { drive } from '../fake/pi-driven.js';

const kinds = (requests: readonly { kind: string }[]) => requests.map((request) => request.kind);

describe('Pi’s compaction stays inside the turn', () => {
  it('a turn in Pi’s background band starts no compaction: no summary request is sent, by the turn’s end or after close()', async () => {
    // 85,000 is between the background threshold (78,848) and the blocking one (111,616) of a 128,000 window.
    const driven = await drive({ secondPromptTokens: 85_000 });
    expect(driven.sentAtThirdEnd).toEqual(['answer', 'answer', 'answer']);
    expect(driven.inFlightAtThirdEnd).toBe(0);
    expect(kinds(driven.requests)).toEqual(['answer', 'answer', 'answer']);
    expect(driven.turnEnds.map((end) => end.continues)).toEqual([false, false, false]);
  });

  it('a turn over the blocking threshold compacts first, inside the run: its end follows the summary call and carries its tokens', async () => {
    const driven = await drive({ secondPromptTokens: 120_000 });
    expect(driven.sentAtThirdEnd).toEqual(['answer', 'answer', 'summary', 'answer']);
    expect(driven.inFlightAtThirdEnd).toBe(0);
    expect(kinds(driven.requests)).toEqual(driven.sentAtThirdEnd);
    expect(driven.events.filter((event) => event.type === 'error')).toEqual([]);
    expect(driven.turnEnds.map((end) => [end.text, end.continues])).toEqual([
      ['ANSWER-1', false],
      ['ANSWER-2', false],
      ['ANSWER-4', false],
    ]);
    // The summary call and the answer, 10 in and 5 out each.
    expect(driven.turnEnds[2]!.usage).toEqual({ input: 20, cached: 0, output: 10 });
  });
});
