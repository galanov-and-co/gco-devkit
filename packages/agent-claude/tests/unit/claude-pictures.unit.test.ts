// P6 (D16): a picture part of `run()`'s input is bytes or an `https` link, with an optional `detail`. Claude passes a
// link through and refuses a part naming `detail`, `invalid`, `sent: false`. Pi's side, where `detail` is sent, is
// that package's tests/unit/pictures.unit.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HarnessInput, HarnessSession, SessionSpec } from '../../../agent/src/contracts.js';
import type { AgentError } from '../../../agent/src/errors.js';
import { PIXEL } from '../../../agent/tests/fake/fal-queue.js';
import { contentOf, createClaudeHarness } from '../../src/adapter.js';

const LINK = 'https://pictures.example/p.png?X-Amz-Signature=secret-part';
const b64 = Buffer.from(PIXEL).toString('base64');

afterEach(() => vi.restoreAllMocks());

const SPEC: SessionSpec = {
  model: 'haiku',
  access: { kind: 'subscription' },
  tooling: 'none',
  builtin: null,
  tools: { specs: [], call: () => Promise.resolve({ ok: true, text: '' }) },
  workspace: false,
  mcp: {},
  keepTranscript: true,
};

const DETAILED: HarnessInput = [
  { type: 'text', text: 'look' },
  { type: 'image', mediaType: 'image/png', data: PIXEL, detail: 'low' },
];

async function eventsOf(session: HarnessSession): Promise<unknown[]> {
  const events: unknown[] = [];
  for await (const event of session.events) events.push(event);
  await session.close();
  return events;
}

describe('a picture on Claude (P6)', () => {
  it('Claude sends a link as a URL source and bytes as base64', () => {
    expect(
      contentOf([
        { type: 'image', data: new URL(LINK) },
        { type: 'image', mediaType: 'image/png', data: PIXEL },
      ]),
    ).toEqual([
      { type: 'image', source: { type: 'url', url: LINK } },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64 } },
    ]);
  });

  it('Claude refuses a part naming detail as invalid, sent: false, and starts nothing', async () => {
    const query = vi.fn();
    const session = createClaudeHarness({ query })({ runId: 'r' }).start(SPEC, DETAILED);
    const events = await eventsOf(session);
    expect(events).toEqual([
      {
        type: 'error',
        error: expect.objectContaining({ kind: 'invalid', sent: false }) as unknown,
      },
    ]);
    expect((events[0] as { error: AgentError }).error.message).toBe(
      'claude takes no detail on a picture: image part 1 names one',
    );
    expect(query).not.toHaveBeenCalled();
  });
});
