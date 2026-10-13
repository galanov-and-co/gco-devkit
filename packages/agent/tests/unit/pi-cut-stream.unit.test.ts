// G1. A response stream cut mid-answer is `transient`, by either error it gives against fal over TLS
// (package-measurements.md §4): `terminated` through an HTTP/1.1 tunnel, `Stream ended without finish_reason` on a
// direct HTTP/2 connection. The core sends the turn again, up to `RETRIES` times.
import { describe, expect, it } from 'vitest';

import { RETRIES } from '../../src/declarations/defaults.js';
import type { LogEvent } from '../../src/events.js';
import { classifyError } from '../../src/harnesses/pi/errors.js';
import {
  answer,
  chatFetch,
  chunk,
  cutAfter,
  type ChatAnswer,
  type ChatFetch,
} from '../fake/chat-fetch.js';
import { mockAgent, openPi, PI } from '../fake/pi-mock.js';

const USAGE = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.000152 };

interface Final {
  readonly type: string;
  readonly text?: string;
  readonly kind?: string;
  readonly message?: string;
  readonly attempts?: readonly unknown[];
}

async function run(fetch: typeof globalThis.fetch, firstByteMs?: number) {
  const { agent, logged } = mockAgent({
    open: openPi,
    fetch,
    ...(firstByteMs === undefined ? {} : { firstByteMs }),
  });
  let last: unknown;
  for await (const event of agent.run({ input: 'count to three', model: PI, tooling: 'none' }))
    last = event;
  const turns = logged.filter(
    (event): event is Extract<LogEvent, { type: 'turn.finished' }> =>
      event.type === 'turn.finished',
  );
  return { last: last as Final, turns };
}

const scripted = async (chat: ChatFetch, firstByteMs?: number) => ({
  ...(await run(chat.fetch, firstByteMs)),
  calls: chat.calls.length,
});

describe('a cut response stream (G1)', () => {
  it.each(['terminated', 'terminated: other side closed'])(
    'Pi’s string for it, %j, is transient',
    (detail) => {
      expect(classifyError(detail)).toMatchObject({ kind: 'transient', message: detail });
    },
  );

  it('a word that only holds it is not', () => {
    expect(classifyError('the job was terminated by its owner').kind).toBe('unknown');
  });

  it('the turn is sent again, and the run ends with the second answer', async () => {
    const { last, turns, calls } = await scripted(
      chatFetch(cutAfter('one, two'), answer('one, two, three', USAGE)),
    );
    expect(last).toMatchObject({ type: 'done', text: 'one, two, three' });
    expect(calls).toBe(2);
    expect(turns.map((turn) => turn.outcome)).toEqual(['error', 'done']);
    expect(turns[0]).toMatchObject({ error: { kind: 'transient', message: 'terminated' } });
  });

  it('a stream that ends with no finish reason is sent again too', async () => {
    const ended: ChatAnswer = {
      kind: 'stream',
      chunks: [chunk({ role: 'assistant', content: 'one' }, null)],
    };
    const { last, calls } = await scripted(chatFetch(ended, answer('one, two, three', USAGE)));
    expect(last).toMatchObject({ type: 'done', text: 'one, two, three' });
    expect(calls).toBe(2);
  });

  it('is sent RETRIES times more and no further: four requests, then a transient error', async () => {
    const { last, turns, calls } = await scripted(
      chatFetch(cutAfter('a'), cutAfter('b'), cutAfter('c'), cutAfter('d'), answer('late', USAGE)),
    );
    expect(RETRIES).toBe(3);
    expect(calls).toBe(1 + RETRIES);
    expect(last).toMatchObject({ type: 'error', kind: 'transient', message: 'terminated' });
    expect(turns.map((turn) => turn.outcome)).toEqual(['error', 'error', 'error', 'error']);
  });
});
