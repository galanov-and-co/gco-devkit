// Codex's event translation (phase-4-codex.md step 10; D5, D12, D17, D29 S1 and S5): the acknowledgement at the
// `thread/start` or `thread/resume` answer, none on a failure before it, a retry's `start` on a new app-server,
// text, usage and the turn's end, and what the run's end removes.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import type { HarnessEvent } from '../../src/contracts.js';
import { RETRY_NOTE } from '../../src/declarations/defaults.js';
import type { Channel } from '../../src/harnesses/channel.js';
import { checkedRollout, createCodexHarness } from '../../src/harnesses/codex/adapter.js';
import type { ThreadTokenUsageUpdatedNotification } from '../../src/harnesses/codex/protocol/v2/ThreadTokenUsageUpdatedNotification.js';
import { RpcFailure } from '../../src/harnesses/codex/transport.js';
import { flush, HANG, HAPPY, ROLLOUT, THREAD, thread, turn, TURN } from '../fake/codex-server.js';
import { codexSpec, completed, onThread, startCodex } from '../fake/codex-session.js';

const types = (events: HarnessEvent[]): string[] => events.map((event) => event.type);

describe('the acknowledgement (D29 S1)', () => {
  it('the thread/start answer emits acknowledged{ sessionId: thread.id } before turn/start is sent', async () => {
    // The order the adapter acts in: each event as it is pushed, each frame as it is sent.
    const order: string[] = [];
    const started = startCodex(codexSpec(), 'hi', {
      setup: (server) => {
        server.hold('thread/start');
        server.onFrame((frame) => {
          if (frame.direction === 'sent')
            order.push(`sent ${(frame.message as { method: string }).method}`);
        });
      },
    });
    await flush(5);
    expect(started.server().holding('thread/start')).toBe(true);
    expect(started.events).toEqual([]);
    const original = started.session.events as Channel<HarnessEvent>;
    const realPush = original.push.bind(original);
    original.push = (event: HarnessEvent) => {
      order.push(`event ${event.type}`);
      realPush(event);
    };
    started.server().release('thread/start');
    await flush(3);
    expect(started.events[0]).toEqual({ type: 'acknowledged', sessionId: THREAD });
    expect(order.slice(-3)).toEqual(['sent thread/start', 'event acknowledged', 'sent turn/start']);
  });

  it('acknowledges in the same task as the answer, with turn/start sent right after it', async () => {
    const started = startCodex();
    await flush(5);
    const methods = started.server().methods();
    expect(methods.slice(-2)).toEqual(['thread/start', 'turn/start']);
    expect(types(started.events)).toEqual(['acknowledged']);
  });

  it('the thread/resume answer emits it with spec.resumeId, and no thread/start is sent', async () => {
    const resumed = '019a0000-0000-7000-8000-00000000cccc';
    const started = startCodex(codexSpec({ resumeId: resumed }));
    await flush(5);
    expect(started.events[0]).toEqual({ type: 'acknowledged', sessionId: resumed });
    const methods = started.server().methods();
    expect(methods).not.toContain('thread/start');
    expect(methods.slice(-2)).toEqual(['thread/resume', 'turn/start']);
    expect(started.server().paramsOf('thread/resume')[0]).toMatchObject({ threadId: resumed });
    expect(started.server().paramsOf('turn/start')[0]).toMatchObject({ threadId: resumed });
  });

  it('a thread/resume answer naming another thread is acknowledged with the id Codex returned: the core decides (D29 S11)', async () => {
    const started = startCodex(codexSpec({ resumeId: 'thread-asked' }), 'hi', {
      script: { ...HAPPY, 'thread/resume': thread('thread-other') },
    });
    await flush(5);
    expect(started.events[0]).toEqual({ type: 'acknowledged', sessionId: 'thread-other' });
    expect(types(started.events)).not.toContain('error');
  });

  it.each([
    ['a guard refusal', { 'account/read': { account: { type: 'apiKey' } } }],
    ['a model/list failure', { 'model/list': new RpcFailure(-32603, 'down') }],
    ['a thread/start error answer', { 'thread/start': new RpcFailure(-32600, 'bad config') }],
    ['a config/read error answer', { 'config/read': new RpcFailure(-32600, 'bad cwd') }],
  ])('%s emits no acknowledgement', async (_, over) => {
    const started = startCodex(codexSpec(), 'hi', { script: { ...HAPPY, ...over } });
    await flush(6);
    expect(types(started.events)).toEqual(['error']);
    expect(started.server().methods()).not.toContain('turn/start');
  });

  it('a thread/start error answer is invalid, but an internal error (-32603) or a transport failure there is transient', async () => {
    const internal = startCodex(codexSpec(), 'hi', {
      script: { ...HAPPY, 'thread/start': new RpcFailure(-32603, 'internal error') },
    });
    await flush(6);
    expect(internal.events).toEqual([
      { type: 'error', error: expect.objectContaining({ kind: 'transient' }) as unknown },
    ]);
    const refused = startCodex(codexSpec(), 'hi', {
      script: { ...HAPPY, 'thread/start': new RpcFailure(-32600, 'bad config') },
    });
    await flush(6);
    expect(refused.events).toEqual([
      { type: 'error', error: expect.objectContaining({ kind: 'invalid' }) as unknown },
    ]);
    const lost = startCodex(codexSpec(), 'hi', {
      script: {
        ...HAPPY,
        'thread/start': () => {
          throw new Error('pipe closed');
        },
      },
    });
    await flush(6);
    expect(lost.events).toEqual([
      { type: 'error', error: expect.objectContaining({ kind: 'transient' }) as unknown },
    ]);
  });

  it('a transport that cannot be made is the session’s error, and start() does not throw', async () => {
    const harness = createCodexHarness({
      transport: () => {
        throw new Error('no binary');
      },
    })({ runId: 'r' });
    const session = harness.start(codexSpec(), 'hi');
    const events: HarnessEvent[] = [];
    for await (const event of session.events) events.push(event);
    expect(events).toEqual([
      {
        type: 'error',
        error: expect.objectContaining({ kind: 'unknown', message: 'no binary' }) as unknown,
      },
    ]);
    await session.close();
  });
});

describe('a retry’s start (D29 S5)', () => {
  it('after an exit following the acknowledgement, the retry resumes the thread with RETRY_NOTE on a new app-server', async () => {
    const started = startCodex();
    await flush(5);
    started.server().exit(null, 'SIGKILL');
    await flush(3);
    expect(types(started.events)).toEqual(['acknowledged', 'error']);
    expect((started.events[1] as { error: { kind: string } }).error.kind).toBe('transient');
    await started.session.close();

    const retry = started.again(codexSpec({ resumeId: THREAD }), RETRY_NOTE);
    await flush(5);
    expect(retry.server()).not.toBe(started.server());
    const methods = retry.server().methods();
    expect(methods).not.toContain('thread/start');
    expect(retry.server().paramsOf('thread/resume')[0]).toMatchObject({ threadId: THREAD });
    expect(retry.server().paramsOf('turn/start')[0]).toMatchObject({
      threadId: THREAD,
      input: [{ type: 'text', text: RETRY_NOTE, text_elements: [] }],
    });
    expect(retry.events[0]).toEqual({ type: 'acknowledged', sessionId: THREAD });
  });

  it('a retried start is checked the same way: a model retired since fails invalid with no thread/resume', async () => {
    const started = startCodex(codexSpec({ resumeId: THREAD, model: 'gpt-retired' }));
    await flush(6);
    expect(started.events).toEqual([
      { type: 'error', error: expect.objectContaining({ kind: 'invalid' }) as unknown },
    ]);
    expect(started.server().methods()).not.toContain('thread/resume');
  });

  it('no Codex error carries a retry delay (the generated protocol has none, step 9)', async () => {
    const started = startCodex();
    await flush(5);
    started.server().emit(
      'turn/completed',
      completed('failed', {
        message: 'overloaded',
        codexErrorInfo: 'serverOverloaded',
        additionalDetails: null,
        misalignment: null,
      }),
    );
    await flush(3);
    const error = (started.events.at(-1) as { error: { kind: string; retryAfterMs?: number } })
      .error;
    expect(error.kind).toBe('transient');
    expect(error.retryAfterMs).toBeUndefined();
  });
});

describe('the turn’s events', () => {
  it('passes text deltas, ends the turn with the final message, tokens and an unknown cost (D17)', async () => {
    const started = startCodex();
    await flush(5);
    const server = started.server();
    server.emit('turn/started', onThread({ turn: { id: TURN, status: 'inProgress', items: [] } }));
    server.emit(
      'item/started',
      onThread({ item: { type: 'agentMessage', id: 'm1', text: '', phase: null } }),
    );
    server.emit('item/agentMessage/delta', onThread({ itemId: 'm1', delta: 'Hel' }));
    server.emit('item/agentMessage/delta', onThread({ itemId: 'm1', delta: '' }));
    server.emit('item/agentMessage/delta', onThread({ itemId: 'm1', delta: 'lo' }));
    server.emit(
      'item/completed',
      onThread({ item: { type: 'agentMessage', id: 'm1', text: 'Hello', phase: null } }),
    );
    for (const last of [
      { inputTokens: 100, cachedInputTokens: 40, outputTokens: 7 },
      { inputTokens: 50, cachedInputTokens: 50, outputTokens: 3 },
    ])
      server.emit(
        'thread/tokenUsage/updated',
        onThread({
          tokenUsage: {
            total: { ...last, totalTokens: 0, reasoningOutputTokens: 0 },
            last: { ...last, totalTokens: 0, reasoningOutputTokens: 0 },
            modelContextWindow: null,
          },
        }),
      );
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    expect(started.events).toEqual([
      { type: 'acknowledged', sessionId: THREAD },
      { type: 'text', delta: 'Hel' },
      { type: 'text', delta: 'lo' },
      {
        type: 'turnEnd',
        text: 'Hello',
        usage: { input: 60, cached: 90, output: 10 },
        cost: { source: 'unknown' },
        continues: false,
      },
    ]);
  });

  const tokens = (last: { inputTokens: number; cachedInputTokens: number; outputTokens: number }) =>
    onThread({
      tokenUsage: {
        total: { ...last, totalTokens: 0, reasoningOutputTokens: 0 },
        last: { ...last, totalTokens: 0, reasoningOutputTokens: 0 },
        modelContextWindow: null,
      },
    });

  it('an exit that cuts a turn off after a model call reports that call’s tokens on the error, with no cost', async () => {
    const started = startCodex();
    await flush(5);
    const server = started.server();
    server.emit('turn/started', onThread({ turn: { id: TURN, status: 'inProgress', items: [] } }));
    server.emit(
      'thread/tokenUsage/updated',
      tokens({ inputTokens: 100, cachedInputTokens: 40, outputTokens: 7 }),
    );
    server.exit(null, 'SIGKILL');
    await flush(3);
    const error = started.events.at(-1)!;
    expect(error).toMatchObject({ type: 'error', usage: { input: 60, cached: 40, output: 7 } });
    expect(error).not.toHaveProperty('cost');
  });

  it('a stopped turn reports the tokens its model calls used before the interrupt on its aborted error, with no cost', async () => {
    const started = startCodex();
    await flush(5);
    const server = started.server();
    server.emit(
      'thread/tokenUsage/updated',
      tokens({ inputTokens: 100, cachedInputTokens: 40, outputTokens: 7 }),
    );
    started.session.interrupt();
    await flush(3);
    server.emit('turn/completed', completed('interrupted'));
    await flush(3);
    const error = started.events.at(-1)!;
    expect(error).toMatchObject({
      type: 'error',
      error: { kind: 'aborted' },
      usage: { input: 60, cached: 40, output: 7 },
    });
    expect(error).not.toHaveProperty('cost');
  });

  it('a killed turn ends with no turn end and no cost', async () => {
    const started = startCodex();
    await flush(5);
    const server = started.server();
    server.emit(
      'thread/tokenUsage/updated',
      tokens({ inputTokens: 100, cachedInputTokens: 40, outputTokens: 7 }),
    );
    started.session.kill();
    await flush(5);
    expect(started.done()).toBe(true);
    expect(started.events.filter((event) => event.type === 'turnEnd')).toEqual([]);
    expect(started.events.filter((e) => e.type === 'error' && e.cost !== undefined)).toEqual([]);
  });

  it('a failed turn reports the tokens its model calls used on the error', async () => {
    const started = startCodex();
    await flush(5);
    const server = started.server();
    server.emit(
      'thread/tokenUsage/updated',
      tokens({ inputTokens: 30, cachedInputTokens: 10, outputTokens: 2 }),
    );
    server.emit(
      'turn/completed',
      completed('failed', { message: 'boom', codexErrorInfo: 'other' }),
    );
    await flush(3);
    expect(started.events.at(-1)).toMatchObject({
      type: 'error',
      usage: { input: 20, cached: 10, output: 2 },
    });
  });

  it('an exit before any token report, as the recorded cut-off turns are, reports no usage', async () => {
    const started = startCodex();
    await flush(5);
    started
      .server()
      .emit('turn/started', onThread({ turn: { id: TURN, status: 'inProgress', items: [] } }));
    started.server().exit(null, 'SIGKILL');
    await flush(3);
    const error = started.events.at(-1)!;
    expect(error.type).toBe('error');
    expect(error).not.toHaveProperty('usage');
    expect(error).not.toHaveProperty('cost');
  });

  /** Process `n` of a Codex recording: its notifications in order, and where its `turn/start` answer fell. */
  const recorded = (name: string, n: number) => {
    const file = join(import.meta.dirname, '../contract/recordings/codex', `${name}.json`);
    const { frames } = (
      JSON.parse(readFileSync(file, 'utf8')) as {
        frames: {
          frames: {
            received?: { id?: number; method?: string; params?: unknown; result?: unknown };
          }[];
        }[];
      }
    ).frames[n]!;
    const received = frames.flatMap((frame) => (frame.received ? [frame.received] : []));
    const answer = received.findIndex(
      (message) => (message.result as { turn?: unknown } | undefined)?.turn !== undefined,
    );
    const notes = (from: number, to: number) =>
      received
        .slice(from, to)
        .flatMap((m) => (m.method !== undefined && m.id === undefined ? [m] : []));
    return {
      turnStart: received[answer]!.result,
      before: notes(0, answer),
      after: notes(answer + 1, received.length),
    };
  };

  it.each([
    ['continue', 1, { input: 964, cached: 1792, output: 6 }],
    ['continue-undelivered', 2, { input: 417, cached: 2816, output: 17 }],
  ] as const)(
    'the recorded resume of %s: the previous turn’s token report, replayed before the new turn starts, is not counted',
    async (name, process, own) => {
      const { turnStart, before, after } = recorded(name, process);
      const replayed = before.filter((m) => m.method === 'thread/tokenUsage/updated');
      // The recording does hold the replay: a report naming the previous turn, before this turn's `turn/start` answer.
      expect(replayed).toHaveLength(1);
      const newTurn = (turnStart as { turn: { id: string } }).turn.id;
      const mine = after
        .filter((m) => m.method === 'thread/tokenUsage/updated')
        .map((m) => m.params as ThreadTokenUsageUpdatedNotification);
      expect(mine.every((params) => params.turnId === newTurn)).toBe(true);
      expect((replayed[0]!.params as ThreadTokenUsageUpdatedNotification).turnId).not.toBe(newTurn);
      const expected = { input: 0, cached: 0, output: 0 };
      for (const { tokenUsage } of mine) {
        expected.input += tokenUsage.last.inputTokens - tokenUsage.last.cachedInputTokens;
        expected.cached += tokenUsage.last.cachedInputTokens;
        expected.output += tokenUsage.last.outputTokens;
      }
      expect(expected).toEqual(own);
      const threadId = (replayed[0]!.params as ThreadTokenUsageUpdatedNotification).threadId;
      const started = startCodex(codexSpec({ resumeId: threadId }), 'hi', {
        script: { ...HAPPY, 'turn/start': turnStart },
        setup: (server) => server.hold('turn/start'),
      });
      await flush(5);
      const server = started.server();
      for (const message of before) server.emit(message.method!, message.params);
      await flush(3);
      server.release('turn/start');
      await flush(3);
      for (const message of after) server.emit(message.method!, message.params);
      await flush(5);
      const ends = started.events.filter((event) => event.type === 'turnEnd');
      expect(ends).toHaveLength(1);
      expect(ends[0]).toMatchObject({ usage: expected });
    },
  );

  it('a turn resumed after a cut-off one counts its own model calls only: the cut-off turn’s report is replayed, and was already logged', async () => {
    const cut = startCodex();
    await flush(5);
    cut
      .server()
      .emit(
        'thread/tokenUsage/updated',
        tokens({ inputTokens: 100, cachedInputTokens: 40, outputTokens: 7 }),
      );
    cut.server().exit(null, 'SIGKILL');
    await flush(3);
    expect(cut.events.at(-1)).toMatchObject({
      type: 'error',
      usage: { input: 60, cached: 40, output: 7 },
    });

    const next = '019a0000-0000-7000-8000-00000000dddd';
    const resumed = startCodex(codexSpec({ resumeId: THREAD }), 'hi', {
      script: { ...HAPPY, 'turn/start': turn(next) },
      setup: (server) => server.hold('turn/start'),
    });
    await flush(5);
    const server = resumed.server();
    // Codex replays the previous turn's report on the resumed thread, before the new turn's id is known.
    server.emit(
      'thread/tokenUsage/updated',
      tokens({ inputTokens: 100, cachedInputTokens: 40, outputTokens: 7 }),
    );
    server.release('turn/start');
    await flush(3);
    server.emit('thread/tokenUsage/updated', {
      ...tokens({ inputTokens: 50, cachedInputTokens: 0, outputTokens: 3 }),
      turnId: next,
    });
    server.emit('turn/completed', completed('completed', null, next));
    await flush(3);
    expect(resumed.events.at(-1)).toMatchObject({
      type: 'turnEnd',
      usage: { input: 50, cached: 0, output: 3 },
    });
  });

  it('a token report that names the turn before its id is known is counted once the id is', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      setup: (server) => server.hold('turn/start'),
    });
    await flush(5);
    const server = started.server();
    server.emit(
      'thread/tokenUsage/updated',
      tokens({ inputTokens: 30, cachedInputTokens: 10, outputTokens: 2 }),
    );
    server.release('turn/start');
    await flush(3);
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    expect(started.events.at(-1)).toMatchObject({
      type: 'turnEnd',
      usage: { input: 20, cached: 10, output: 2 },
    });
  });

  it('a report naming another turn, arriving once the current turn’s id is known, is not counted in it', async () => {
    const started = startCodex();
    await flush(5);
    const server = started.server();
    server.emit('turn/started', onThread({ turn: { id: TURN, status: 'inProgress', items: [] } }));
    server.emit(
      'thread/tokenUsage/updated',
      tokens({ inputTokens: 50, cachedInputTokens: 0, outputTokens: 3 }),
    );
    server.emit('thread/tokenUsage/updated', {
      ...tokens({ inputTokens: 100, cachedInputTokens: 40, outputTokens: 7 }),
      turnId: '019a0000-0000-7000-8000-00000000eeee',
    });
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    expect(started.events.at(-1)).toMatchObject({
      type: 'turnEnd',
      usage: { input: 50, cached: 0, output: 3 },
    });
  });

  it('a report naming the turn that arrives after its turn/completed, while the clean is out, is counted in its turn end', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      setup: (server) => server.hold('thread/backgroundTerminals/clean'),
    });
    await flush(5);
    const server = started.server();
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    server.emit(
      'thread/tokenUsage/updated',
      tokens({ inputTokens: 30, cachedInputTokens: 10, outputTokens: 2 }),
    );
    server.release('thread/backgroundTerminals/clean');
    await flush(3);
    expect(started.events.at(-1)).toMatchObject({
      type: 'turnEnd',
      usage: { input: 20, cached: 10, output: 2 },
    });
  });

  it('an exit during the clean, after the turn end reported the tokens, reports none again', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      setup: (server) => server.hold('thread/backgroundTerminals/clean'),
    });
    await flush(5);
    const server = started.server();
    server.emit(
      'thread/tokenUsage/updated',
      tokens({ inputTokens: 100, cachedInputTokens: 40, outputTokens: 7 }),
    );
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    server.exit(null, 'SIGKILL');
    await flush(5);
    const [end, error] = started.events.slice(-2);
    expect(end).toMatchObject({ type: 'turnEnd', usage: { input: 60, cached: 40, output: 7 } });
    expect(error!.type).toBe('error');
    expect(error).not.toHaveProperty('usage');
  });

  it('ignores a notification for another thread', async () => {
    const started = startCodex();
    await flush(5);
    started
      .server()
      .emit('item/agentMessage/delta', { threadId: 'other', turnId: TURN, delta: 'x' });
    started.server().emit('turn/completed', { ...completed('completed'), threadId: 'other' });
    await flush(3);
    expect(types(started.events)).toEqual(['acknowledged']);
  });

  it('sends our tools as dynamicTools and their calls to the core', async () => {
    const schema = { type: 'object', properties: {} };
    const started = startCodex(
      codexSpec({
        tools: {
          specs: [{ name: 'record', description: 'Records.', input: schema }],
          call: () => Promise.resolve({ ok: true, text: 'ok' }),
        },
      }),
    );
    await flush(5);
    expect(started.server().paramsOf('thread/start')[0]?.['dynamicTools']).toEqual([
      {
        type: 'function',
        name: 'record',
        description: 'Records.',
        inputSchema: schema,
        deferLoading: false,
      },
    ]);
  });

  it('sends a text, image and file input as Codex user input', async () => {
    const started = startCodex(codexSpec(), [
      { type: 'text', text: 'look' },
      { type: 'image', mediaType: 'image/png', data: new Uint8Array([1, 2, 3]) },
      { type: 'file', name: 'a.txt', path: '/tmp/a.txt' },
    ]);
    await flush(5);
    expect(started.server().paramsOf('turn/start')[0]?.['input']).toEqual([
      { type: 'text', text: 'look', text_elements: [] },
      { type: 'image', url: 'data:image/png;base64,AQID' },
      { type: 'text', text: 'The file a.txt is at /tmp/a.txt', text_elements: [] },
    ]);
  });

  it('a turn/start error answer ends the session invalid', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      script: { ...HAPPY, 'turn/start': new RpcFailure(-32600, 'bad input') },
    });
    await flush(6);
    expect(started.events).toEqual([
      { type: 'acknowledged', sessionId: THREAD },
      { type: 'error', error: expect.objectContaining({ kind: 'invalid' }) as unknown },
    ]);
  });
});

describe('background terminals are cleaned at each turn’s end (D29 Phase 4 execution)', () => {
  const CLEAN = 'thread/backgroundTerminals/clean';

  it.each([
    ['completed', completed('completed'), 'turnEnd'],
    ['interrupted', completed('interrupted'), 'error'],
    ['failed', completed('failed', { message: 'boom', codexErrorInfo: 'other' }), 'error'],
  ])(
    'a %s turn sends the clean for the thread, and the core sees the end only after its answer',
    async (_status, params, last) => {
      const started = startCodex(codexSpec(), 'hi', { setup: (server) => server.hold(CLEAN) });
      await flush(5);
      started.server().emit('turn/completed', params);
      await flush(5);
      expect(started.server().paramsOf(CLEAN)).toEqual([{ threadId: THREAD }]);
      expect(types(started.events)).toEqual(['acknowledged']);
      started.server().release(CLEAN);
      await flush(5);
      expect(types(started.events)).toEqual(['acknowledged', last]);
    },
  );

  it('a usage-limit failure cleans before it reads the rate limits', async () => {
    const started = startCodex();
    await flush(5);
    started
      .server()
      .emit(
        'turn/completed',
        completed('failed', { message: 'limit', codexErrorInfo: 'usageLimitExceeded' }),
      );
    await flush(8);
    const methods = started.server().methods();
    expect(methods.slice(-2)).toEqual([CLEAN, 'account/rateLimits/read']);
  });

  it('a clean the server refuses still ends the turn', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      script: { ...HAPPY, [CLEAN]: new RpcFailure(-32600, 'no such thread') },
    });
    await flush(5);
    started.server().emit('turn/completed', completed('completed'));
    await flush(5);
    expect(types(started.events)).toEqual(['acknowledged', 'turnEnd']);
  });

  it('a session killed while the clean is out emits no turn end', async () => {
    const started = startCodex(codexSpec(), 'hi', { setup: (server) => server.hold(CLEAN) });
    await flush(5);
    started.server().emit('turn/completed', completed('completed'));
    await flush(3);
    started.session.kill();
    await flush(3);
    started.server().release(CLEAN);
    await flush(5);
    expect(types(started.events)).not.toContain('turnEnd');
    expect(started.done()).toBe(true);
  });

  it('a session killed while the clean is out sends nothing after it', async () => {
    const started = startCodex(codexSpec(), 'hi', { setup: (server) => server.hold(CLEAN) });
    await flush(5);
    started
      .server()
      .emit(
        'turn/completed',
        completed('failed', { message: 'limit', codexErrorInfo: 'usageLimitExceeded' }),
      );
    await flush(3);
    started.session.kill();
    await flush(3);
    started.server().release(CLEAN);
    await flush(5);
    expect(started.server().methods().at(-1)).toBe(CLEAN);
  });
});

describe('edges of the session', () => {
  it('a server that never started is transient, naming why', async () => {
    const started = startCodex(codexSpec(), 'hi', { script: { ...HAPPY, initialize: HANG } });
    await flush(3);
    started.server().exit(null, null, 'spawn ENOENT');
    await flush(3);
    expect(started.events).toEqual([
      {
        type: 'error',
        error: expect.objectContaining({
          kind: 'transient',
          message: 'the Codex app-server did not start: spawn ENOENT',
        }) as unknown,
      },
    ]);
  });

  it('a transport factory throwing a non-Error is the session’s unknown error', async () => {
    const harness = createCodexHarness({
      transport: () => {
        throw 'no binary'; // eslint-disable-line @typescript-eslint/only-throw-error
      },
    })({ runId: 'r' });
    const events: HarnessEvent[] = [];
    for await (const event of harness.start(codexSpec(), 'hi').events) events.push(event);
    expect(events).toEqual([
      {
        type: 'error',
        error: expect.objectContaining({ kind: 'unknown', message: 'no binary' }) as unknown,
      },
    ]);
  });

  it('ignores a notification before the thread exists, and a second turn/completed', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      setup: (server) => server.hold('thread/start'),
    });
    await flush(5);
    started.server().emit('item/agentMessage/delta', onThread({ delta: 'early' }));
    started.server().emit('item/agentMessage/delta', { delta: 'no thread named' });
    started.server().release('thread/start');
    await flush(3);
    started.server().emit('turn/completed', completed('completed'));
    started.server().emit('turn/completed', completed('completed'));
    await flush(3);
    expect(types(started.events)).toEqual(['acknowledged', 'turnEnd']);
  });

  it('a tool call with no arguments reaches the core with {}', async () => {
    const args: unknown[] = [];
    const started = startCodex(
      codexSpec({
        tools: {
          specs: [],
          call: (call) => {
            args.push(call.args);
            return Promise.resolve({ ok: true, text: '' });
          },
        },
      }),
    );
    await flush(5);
    await started
      .server()
      .ask('item/tool/call', { callId: 'c', tool: 't', arguments: null, threadId: THREAD });
    expect(args).toEqual([{}]);
  });

  it('a turn/start that fails while the session closes ends it without an error', async () => {
    const started = startCodex(codexSpec(), 'hi', { setup: (server) => server.hold('turn/start') });
    await flush(5);
    await started.session.close();
    await flush(3);
    expect(types(started.events)).toEqual(['acknowledged']);
    expect(started.done()).toBe(true);
  });

  it('a turn/start refused while the session closes emits no error', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      script: { ...HAPPY, 'turn/start': new RpcFailure(-32600, 'closing') },
      setup: (server) => {
        server.exitOnEof = false;
        server.hold('turn/start');
      },
    });
    await flush(5);
    const closing = started.session.close();
    started.server().release('turn/start');
    await flush(3);
    expect(types(started.events)).toEqual(['acknowledged']);
    started.server().exit(0, null);
    await closing;
  });

  it('an interrupt or kill after the session ended does nothing', async () => {
    const started = startCodex();
    await flush(5);
    started.server().emit('turn/completed', completed('interrupted'));
    await flush(3);
    started.session.interrupt();
    started.session.kill();
    started.session.kill();
    await flush(3);
    expect(started.server().methods()).not.toContain('turn/interrupt');
    expect(types(started.events)).toEqual(['acknowledged', 'error']);
  });
});

describe('the run’s end removes each recorded rollout (D16, D29)', () => {
  const home = mkdtempSync(join(tmpdir(), 'codex-end-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const rollout = (id: string) => {
    const dir = join(home, 'sessions', '2026', '10', '05');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `rollout-2026-10-05T00-00-00-${id}.jsonl`);
    writeFileSync(file, '{}\n');
    return file;
  };

  it('removes the rollout thread/start named, with keepTranscript false, and keeps it with true', async () => {
    const removed = rollout(THREAD);
    const gone = startCodex(
      codexSpec({ keepTranscript: false, childEnv: { CODEX_HOME: home } }),
      'hi',
      {
        script: { ...HAPPY, 'thread/start': thread(THREAD, removed) },
      },
    );
    await flush(5);
    await gone.session.close();
    await gone.harness.end?.();
    expect(existsSync(removed)).toBe(false);

    const kept = rollout(THREAD);
    const stays = startCodex(
      codexSpec({ keepTranscript: true, childEnv: { CODEX_HOME: home } }),
      'hi',
      {
        script: { ...HAPPY, 'thread/start': thread(THREAD, kept) },
      },
    );
    await flush(5);
    await stays.session.close();
    await stays.harness.end?.();
    expect(existsSync(kept)).toBe(true);
  });

  it('a resume Codex answers with another thread records no rollout: end() removes nothing this run did not create', async () => {
    const other = rollout('thread-other');
    const resumed = startCodex(
      codexSpec({
        resumeId: 'thread-asked',
        keepTranscript: false,
        childEnv: { CODEX_HOME: home },
      }),
      'hi',
      { script: { ...HAPPY, 'thread/resume': thread('thread-other', other) } },
    );
    await flush(5);
    await resumed.session.close();
    await resumed.harness.end?.();
    expect(existsSync(other)).toBe(true);
  });

  it('a resume Codex answers with the thread asked for removes its rollout', async () => {
    const own = rollout(THREAD);
    const resumed = startCodex(
      codexSpec({ resumeId: THREAD, keepTranscript: false, childEnv: { CODEX_HOME: home } }),
      'hi',
      { script: { ...HAPPY, 'thread/resume': thread(THREAD, own) } },
    );
    await flush(5);
    await resumed.session.close();
    await resumed.harness.end?.();
    expect(existsSync(own)).toBe(false);
  });

  it('rejects a path that is not this thread’s rollout under CODEX_HOME/sessions, and removes nothing', async () => {
    const elsewhere = startCodex(
      codexSpec({ keepTranscript: false, childEnv: { CODEX_HOME: home } }),
      'hi',
      {
        script: { ...HAPPY, 'thread/start': thread(THREAD, ROLLOUT) },
      },
    );
    await flush(5);
    await elsewhere.session.close();
    await expect(elsewhere.harness.end?.()).rejects.toThrow(
      /not this thread’s rollout|not this thread's rollout/,
    );
  });

  it.each([
    ['outside sessions/', (h: string) => join(h, `rollout-${THREAD}.jsonl`), THREAD],
    ['sessions/ itself', (h: string) => join(h, 'sessions'), THREAD],
    ['a relative path', () => `sessions/rollout-${THREAD}.jsonl`, THREAD],
    [
      'a parent escape',
      (h: string) => join(h, 'sessions', '..', '..', `rollout-${THREAD}.jsonl`),
      THREAD,
    ],
    ['another thread’s file', (h: string) => join(h, 'sessions', 'rollout-other.jsonl'), THREAD],
    ['no thread id', (h: string) => join(h, 'sessions', 'rollout-.jsonl'), ''],
  ])('checkedRollout refuses %s', (_, path, id) => {
    expect(() => checkedRollout(path(home), home, id)).toThrow(/is not this thread/);
  });

  it('checkedRollout passes the thread’s own rollout', () => {
    const file = join(home, 'sessions', '2026', '10', '05', `rollout-x-${THREAD}.jsonl`);
    expect(checkedRollout(file, home, THREAD)).toBe(file);
  });

  it('a session with no rollout path removes nothing and resolves', async () => {
    const none = startCodex(codexSpec({ keepTranscript: false }), 'hi', {
      script: { ...HAPPY, 'thread/start': thread(THREAD, null) },
    });
    await flush(5);
    await none.session.close();
    await expect(none.harness.end?.()).resolves.toBeUndefined();
  });
});
