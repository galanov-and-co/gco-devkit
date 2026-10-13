// The Claude adapter on the replay double (D4, D17, D29 S1): the acknowledgement from init, turn ends and `continues`
// from the uuids the results name, the 64-uuid bound, the after-end state and the wake, cost deltas over the running
// total, a resumed start, and a gone transcript, with the counterfactual on an agent. The result and text frames come from the `input-text` recording
// (step 3.13), edited to stage each case; the gone transcript from the committed probe capture
// (`tests/fixtures/probe/`, copied from the plan's `probes/`).
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentFrom } from '../../../agent/src/agent.js';
import { resetBreaker } from '../../../agent/src/breaker.js';
import type { HarnessEvent, HarnessSession, SessionSpec } from '../../../agent/src/contracts.js';
import { claude } from '../../../agent/src/declarations/claude.js';
import type { LogEvent } from '../../../agent/src/events.js';
import { serverInternals } from '../../../agent/src/host.server.js';
import { onEvent } from '../../../agent/src/log.js';
import { eventLogDir } from '../../../agent/src/log.server.js';
import { filterTable } from '../../../agent/src/routing.js';
import { findResidue } from '../../../agent/tests/contract/scrub.js';
import { MAX_UNCOVERED, createClaudeHarness } from '../../src/adapter.js';
import { leftoverDir, transcriptFile } from '../../src/cleanup.js';
import { framesOf, replayQuery } from '../contract/replay/claude.js';
import type { ClaudeFrame } from '../live/claude-query.js';

const PROBES = join(import.meta.dirname, '..', 'fixtures', 'probe');
const scratch = mkdtempSync(join(tmpdir(), 'agent-claude-adapter-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  resetBreaker();
  vi.unstubAllEnvs();
});

const probe = (name: string) =>
  JSON.parse(readFileSync(join(PROBES, name), 'utf8')) as {
    msgs: (SDKMessage | { type: 'THROWN'; message: string })[];
  };

/** The stored login's answer, from step 3.7's probe. */
const LOGIN = framesOf('guard-login').find((f) => 'accountInfo' in f)!;

const RECORDED = framesOf('input-text').flatMap((f) => ('out' in f ? [f.out] : []));
/** The recording's result, the base every staged result edits: its uuid fields and queue count removed. */
const BASE: Record<string, unknown> = { ...RECORDED.find((m) => m.type === 'result')! };
for (const key of ['user_message_uuid', 'user_message_uuids', 'queued_turn_count'])
  delete BASE[key];
/** The recording's init message: the acknowledgement, with the session's id (D29 S1). */
const INIT = RECORDED.find((m) => m.type === 'system' && m.subtype === 'init')!;
const INIT_ID = (INIT as { session_id: string }).session_id;
/** The recording's assistant text message: output. */
const TEXT = RECORDED.find(
  (m) => m.type === 'assistant' && m.message.content.some((b) => b.type === 'text'),
)!;

const result = (fields: Partial<Record<string, unknown>>): SDKMessage =>
  ({ ...BASE, ...fields }) as SDKMessage;

/**
 * A recording of one `query()` call: start, the guard's answer, then `body`, with the recording's init after the
 * first push, where the CLI sends it, unless `init` is false.
 */
const call = (body: (ClaudeFrame | SDKMessage)[], q = 0, init = true): ClaudeFrame[] => {
  const frames = body.map((item): ClaudeFrame => ('q' in item ? { ...item, q } : { q, out: item }));
  if (init) frames.splice(frames.findIndex((f) => 'in' in f) + 1, 0, { q, out: INIT });
  return [{ q, start: {} }, { ...LOGIN, q }, ...frames];
};

const pushedIn = (uuid: string): ClaudeFrame => ({
  q: 0,
  in: {
    type: 'user',
    message: { role: 'user', content: '' },
    parent_tool_use_id: null,
    uuid,
  } as SDKUserMessage,
});

function spec(fields: Partial<SessionSpec> = {}): SessionSpec {
  return {
    model: 'haiku',
    effort: 'low',
    access: { kind: 'subscription' },
    tooling: 'none',
    builtin: null,
    tools: { specs: [], call: () => Promise.resolve({ ok: true, text: '' }) },
    workspace: false,
    mcp: {},
    keepTranscript: true,
    ...fields,
  };
}

function open(frames: ClaudeFrame[], fields: Partial<SessionSpec> = {}, input = 'input') {
  const replay = replayQuery(frames);
  const session = createClaudeHarness({ query: replay.query })({ runId: 'r' }).start(
    spec(fields),
    input,
  );
  return { replay, session, reader: reader(session) };
}

/** Reads a session's events on demand. */
function reader(session: HarnessSession) {
  const iterator = session.events[Symbol.asyncIterator]();
  const seen: HarnessEvent[] = [];
  return {
    seen,
    async until(type: HarnessEvent['type']): Promise<HarnessEvent> {
      for (;;) {
        const next = await iterator.next();
        if (next.done) throw new Error(`the events ended before ${type}`);
        seen.push(next.value);
        if (next.value.type === type) return next.value;
      }
    },
    async rest(): Promise<HarnessEvent[]> {
      for (;;) {
        const next = await iterator.next();
        if (next.done) return seen;
        seen.push(next.value);
      }
    },
  };
}

const turnEnds = (events: readonly HarnessEvent[]) =>
  events.filter((e): e is Extract<HarnessEvent, { type: 'turnEnd' }> => e.type === 'turnEnd');

const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : JSON.stringify(content);

describe('the probe fixtures', () => {
  it('are scrubbed', () => {
    for (const name of readdirSync(PROBES)) expect(findResidue(probe(name)), name).toEqual([]);
  });
});

/** One answered turn: the push, the text and its result. */
const answeredFrames = () => call([pushedIn('u1'), TEXT, result({ user_message_uuids: ['u1'] })]);

describe('the acknowledgement (D29 S1)', () => {
  const kindsOf = (events: readonly HarnessEvent[]) =>
    events.map((e) => (e.type === 'error' ? `error:${e.error.kind}` : e.type));

  it('is the init’s session_id, before the first text, once', async () => {
    // The init's id edited apart from the other frames': the acknowledgement takes it from init alone. A second init
    // after it, as the CLI sends at each later turn, adds none.
    const { session, reader: events } = open(
      framesOf('input-text').flatMap((f): ClaudeFrame[] =>
        'out' in f && f.out.type === 'system' && f.out.subtype === 'init'
          ? [{ ...f, out: { ...f.out, session_id: INIT_ID.replace(/^.{8}/, 'aaaaaaaa') } }, f]
          : [f],
      ),
    );
    await events.until('turnEnd');
    await session.close();
    const seen = await events.rest();
    expect(seen[0]).toEqual({
      type: 'acknowledged',
      sessionId: INIT_ID.replace(/^.{8}/, 'aaaaaaaa'),
    });
    expect(INIT_ID.startsWith('aaaaaaaa')).toBe(false);
    expect(seen.filter((e) => e.type === 'acknowledged')).toHaveLength(1);
    expect(seen.findIndex((e) => e.type === 'text')).toBeGreaterThan(0);
  });

  it('the command_lifecycle frames before init, which carry a session_id, give none', async () => {
    const frames = framesOf('error-invalid');
    const init = frames.findIndex((f) => 'out' in f && f.out.type === 'system');
    const before = frames.slice(0, init);
    // `command_lifecycle` is in no SDK message type: the CLI sends it at runtime only.
    const lifecycle = (f: ClaudeFrame) =>
      'out' in f && (f.out.type as string) === 'command_lifecycle';
    expect(before.filter(lifecycle)).toHaveLength(2);
    const { session, reader: events } = open([...before, { q: 0, end: 'throw', message: 'gone' }]);
    expect(kindsOf(await events.rest())).toEqual(['error:transient']);
    await session.close();
  });

  it('a process exit right after init, with no assistant frame, is transient after it', async () => {
    const { session, reader: events } = open(
      call([
        pushedIn('u1'),
        { q: 0, end: 'throw', message: 'Claude Code process terminated by signal SIGKILL' },
      ]),
    );
    expect(kindsOf(await events.rest())).toEqual(['acknowledged', 'error:transient']);
    await session.close();
  });

  it('an assistant frame before any init ends the attempt unknown, with no text', async () => {
    const { session, reader: events } = open(
      call([pushedIn('u1'), TEXT, result({ user_message_uuids: ['u1'] })], 0, false),
    );
    expect(kindsOf(await events.rest())).toEqual(['error:unknown']);
    await session.close();
  });

  it('a result before any init ends the attempt unknown, with no turnEnd', async () => {
    const { session, reader: events } = open(
      call([pushedIn('u1'), result({ user_message_uuids: ['u1'] })], 0, false),
    );
    expect(kindsOf(await events.rest())).toEqual(['error:unknown']);
    await session.close();
  });

  it('a resumed start on the p7 run 2 frames acknowledges with spec.resumeId', async () => {
    const msgs = probe('claude-p7-run2-resume.json').msgs as SDKMessage[];
    const init = msgs.find((m) => m.type === 'system' && m.subtype === 'init');
    const resumed = (init as { session_id: string }).session_id;
    const { session, reader: events } = open(call([pushedIn('u1'), ...msgs], 0, false), {
      resumeId: resumed,
    });
    expect(await events.until('acknowledged')).toEqual({
      type: 'acknowledged',
      sessionId: resumed,
    });
    await session.close();
  });

  it('before init: query() failing to start and accountInfo() throwing are transient, a guard refusal auth', async () => {
    const thrown = createClaudeHarness({
      query: () => {
        throw new Error('no CLI');
      },
    })({ runId: 'r' }).start(spec(), 'input');
    const replay = replayQuery(answeredFrames());
    const noAnswer = createClaudeHarness({
      query: (args) =>
        Object.assign(replay.query(args), {
          accountInfo: () => Promise.reject(new Error('the CLI exited')),
        }),
    })({ runId: 'r' }).start(spec(), 'input');
    const refused = open(framesOf('guard-anthropic-api-key'));
    const outcomes = [];
    for (const events of [reader(thrown), reader(noAnswer), refused.reader])
      outcomes.push(kindsOf(await events.rest()));
    expect(outcomes).toEqual([['error:transient'], ['error:transient'], ['error:auth']]);
    await Promise.all([thrown.close(), noAnswer.close(), refused.session.close()]);
  });

  it('an error carries no retryAfterMs: Claude names no retry delay', async () => {
    const { session, reader: events } = open(
      call([pushedIn('u1'), { q: 0, end: 'throw', message: 'gone' }]),
    );
    const error = (await events.rest()).find((e) => e.type === 'error');
    expect(error).toBeDefined();
    expect(error && 'error' in error ? error.error.retryAfterMs : 'none').toBeUndefined();
    await session.close();
  });
});

describe('Claude turn ends and continues (D4)', () => {
  it('a result with queued_turn_count 1 then one with 0 gives two turnEnds, the first continuing', async () => {
    const { session, reader: events } = open(
      call([
        pushedIn('u1'),
        TEXT,
        result({ queued_turn_count: 1, user_message_uuids: ['u1'] }),
        result({ queued_turn_count: 0, user_message_uuids: ['u1'] }),
      ]),
    );
    await events.until('turnEnd');
    await events.until('turnEnd');
    await session.close();
    expect(turnEnds(await events.rest()).map((e) => e.continues)).toEqual([true, false]);
  });

  it('a push its result does not name continues until a later result lists it', async () => {
    const { session, reader: events } = open(
      call([
        pushedIn('u1'),
        TEXT,
        pushedIn('u2'),
        result({ queued_turn_count: 0, user_message_uuids: ['u1'] }),
        result({ queued_turn_count: 0, user_message_uuids: ['u1', 'u2'] }),
      ]),
    );
    await events.until('acknowledged');
    expect(await session.message('more')).toBe(true);
    await events.until('turnEnd');
    await events.until('turnEnd');
    await session.close();
    const ends = turnEnds(await events.rest());
    expect(ends.map((e) => [e.continues, e.coverage])).toEqual([
      [true, undefined],
      [false, undefined],
    ]);
  });

  it('a result naming neither uuid field with queued_turn_count 0 closes on the count', async () => {
    const { session, reader: events } = open(call([pushedIn('u1'), TEXT, result({})]));
    const end = await events.until('turnEnd');
    expect(end).toMatchObject({ continues: false, coverage: 'count' });
    await session.close();
  });

  it('a result echoing user_message_uuid alone (a delivery failure, sdk.d.ts l.5643-5647) closes on the count', async () => {
    const { session, reader: events } = open(
      call([pushedIn('u1'), TEXT, result({ user_message_uuid: 'u1' })]),
    );
    const end = await events.until('turnEnd');
    expect(end).toMatchObject({ continues: false, coverage: 'count' });
    await session.close();
  });

  it('a zeroed result of a task notification covers no push: the turn continues to the result that answers it', async () => {
    // Seen live before background work was turned off (D29): a resumed transcript's stopped background shell ended a
    // turn of its own, origin `task-notification`, zeroed and naming no uuid, before the turn answering the input.
    const notification = {
      origin: { kind: 'task-notification' },
      total_cost_usd: 0,
      num_turns: 0,
      result: '',
    };
    const { session, reader: events } = open(
      call([
        pushedIn('u1'),
        result({ ...notification, queued_turn_count: 0 }),
        TEXT,
        result({ user_message_uuids: ['u1'] }),
      ]),
    );
    await events.until('turnEnd');
    await events.until('turnEnd');
    await session.close();
    const ends = turnEnds(await events.rest());
    expect(ends.map((e) => [e.continues, e.coverage])).toEqual([
      [true, undefined],
      [false, undefined],
    ]);
  });

  it(`with ${String(MAX_UNCOVERED)} pushed uuids uncovered, the next message() is not accepted and pushes nothing`, async () => {
    const ins = Array.from({ length: MAX_UNCOVERED - 1 }, (_, i) => pushedIn(`m${String(i)}`));
    const {
      replay,
      session,
      reader: events,
    } = open(
      call([
        pushedIn('u0'),
        TEXT,
        ...ins,
        result({ user_message_uuids: ['u0', ...ins.map((f) => ('in' in f ? f.in.uuid! : ''))] }),
      ]),
    );
    await events.until('acknowledged');
    for (let i = 0; i < MAX_UNCOVERED - 1; i += 1)
      expect(await session.message(`m${String(i)}`)).toBe(true);
    expect(await session.message('one too many')).toBe(false);
    const end = await events.until('turnEnd');
    expect(end).toMatchObject({ continues: false });
    expect(replay.prompts[0]).toHaveLength(MAX_UNCOVERED);
    expect(replay.prompts[0]!.map((m) => textOf(m.message.content))).not.toContain('one too many');
    await session.close();
  });

  it('after the final turnEnd a message() is not accepted; turn() pushes, and a mid-turn message() is', async () => {
    const {
      replay,
      session,
      reader: events,
    } = open(
      call([
        pushedIn('u1'),
        TEXT,
        result({ user_message_uuids: ['u1'] }),
        pushedIn('u2'),
        TEXT,
        pushedIn('u3'),
        result({ user_message_uuids: ['u2', 'u3'] }),
      ]),
    );
    await events.until('turnEnd');
    expect(await session.message('late')).toBe(false);
    session.turn('wake');
    await events.until('text');
    expect(await session.message('mid')).toBe(true);
    const end = await events.until('turnEnd');
    expect(end).toMatchObject({ continues: false });
    expect(replay.prompts[0]!.map((m) => textOf(m.message.content))).toEqual([
      'input',
      'wake',
      'mid',
    ]);
    await session.close();
  });
});

describe('Claude cost (D17)', () => {
  const costs = async (totals: number[], fields: Partial<SessionSpec> = {}) => {
    const body: (ClaudeFrame | SDKMessage)[] = [pushedIn('u1'), TEXT];
    for (const total of totals)
      body.push(
        result({ total_cost_usd: total, queued_turn_count: 1, user_message_uuids: ['u1'] }),
      );
    const { replay, session, reader: events } = open(call(body), fields);
    for (let left = totals.length; left > 0; left -= 1) await events.until('turnEnd');
    await session.close();
    const usd = turnEnds(events.seen).map((e) => Math.round((e.cost.usd ?? NaN) * 1e6) / 1e6);
    return { usd, sources: turnEnds(events.seen).map((e) => e.cost.source), replay };
  };

  it('two results at 0.10 and 0.25 give 0.10 and 0.15, estimated', async () => {
    const { usd, sources } = await costs([0.1, 0.25]);
    expect(usd).toEqual([0.1, 0.15]);
    expect(sources).toEqual(['estimated', 'estimated']);
  });

  it('a zeroed result adds nothing and is no baseline: 0.10, 0, 0.30 give 0.10, 0, 0.20', async () => {
    expect((await costs([0.1, 0, 0.3])).usd).toEqual([0.1, 0, 0.2]);
  });

  it('a total below the baseline adds nothing and is no baseline (D17): 0.10, 0.25, 0.20, 0.40 give 0.10, 0.15, 0, 0.15', async () => {
    expect((await costs([0.1, 0.25, 0.2, 0.4])).usd).toEqual([0.1, 0.15, 0, 0.15]);
  });

  it('a resumed start passes resume, pushes input first, and counts from the session’s cost so far', async () => {
    const { usd, replay } = await costs([0.4], { resumeId: 'transcript-1', costSoFar: 0.25 });
    expect(usd).toEqual([0.15]);
    expect(replay.options[0]).toMatchObject({ resume: 'transcript-1' });
    expect(textOf(replay.prompts[0]![0]!.message.content)).toBe('input');
  });
});

describe('what Claude reports for a turn an error cut off (D17)', () => {
  const errorOf = (events: readonly HarnessEvent[]) =>
    events.find((e): e is Extract<HarnessEvent, { type: 'error' }> => e.type === 'error')!;

  it('the recorded retry-transient turn, cut off by the CLI’s death: its assistant frame’s tokens, no cost', async () => {
    // The first query() of the recording: one assistant frame (10 input, 13341 cache-creation, 0 cache-read and 4
    // output tokens), then the iterator throws. No result frame, so no total_cost_usd.
    const frames = framesOf('retry-transient').filter((f) => f.q === 0);
    const { session, reader: events } = open(frames);
    const error = errorOf(await events.rest());
    expect(error.error.kind).toBe('transient');
    expect(error.usage).toEqual({ input: 13351, cached: 0, output: 4 });
    expect(error).not.toHaveProperty('cost');
    await session.close();
  });

  it('counts an assistant message once however many frames carry it, and each message of the turn', async () => {
    const frame = (id: string, input: number, output: number): SDKMessage =>
      ({
        ...TEXT,
        message: {
          ...(TEXT as { message: object }).message,
          id,
          usage: { input_tokens: input, cache_read_input_tokens: 5, output_tokens: output },
        },
      }) as SDKMessage;
    const { session, reader: events } = open(
      call([
        pushedIn('u1'),
        frame('m1', 100, 1),
        frame('m1', 100, 1),
        frame('m2', 20, 3),
        { q: 0, end: 'throw', message: 'Claude Code process terminated by signal SIGKILL' },
      ]),
    );
    expect(errorOf(await events.rest()).usage).toEqual({ input: 120, cached: 10, output: 4 });
    await session.close();
  });

  it('a turn cut off with no assistant frame reports nothing', async () => {
    const { session, reader: events } = open(
      call([
        pushedIn('u1'),
        { q: 0, end: 'throw', message: 'Claude Code process terminated by signal SIGKILL' },
      ]),
    );
    const error = errorOf(await events.rest());
    expect(error).not.toHaveProperty('usage');
    expect(error).not.toHaveProperty('cost');
    await session.close();
  });

  it('an error result reports its own usage and its share of the running total', async () => {
    const { session, reader: events } = open(
      call([
        pushedIn('u1'),
        TEXT,
        result({
          subtype: 'error_during_execution',
          is_error: true,
          errors: ['the execution failed'],
          total_cost_usd: 0.35,
          usage: { input_tokens: 1778, cache_read_input_tokens: 30, output_tokens: 167 },
        }),
      ]),
      { costSoFar: 0.25 },
    );
    const error = errorOf(await events.rest());
    expect(error.error.message).toBe('the execution failed');
    expect(error.usage).toEqual({ input: 1778, cached: 30, output: 167 });
    expect(error.cost?.source).toBe('estimated');
    expect(error.cost?.usd).toBeCloseTo(0.1, 10);
    await session.close();
  });

  it('a zeroed error result reports nothing: no tokens, and a total no higher than the baseline', async () => {
    const { session, reader: events } = open(
      call([
        pushedIn('u1'),
        result({
          subtype: 'error_during_execution',
          is_error: true,
          errors: ['the execution failed'],
          total_cost_usd: 0,
          usage: { input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 },
        }),
      ]),
    );
    const error = errorOf(await events.rest());
    expect(error.error.message).toBe('the execution failed');
    expect(error).not.toHaveProperty('usage');
    expect(error).not.toHaveProperty('cost');
    await session.close();
  });

  it('the frames of a turn that ended do not count toward a later turn’s error', async () => {
    const { session, reader: events } = open(
      call([
        pushedIn('u1'),
        TEXT,
        result({ queued_turn_count: 1, user_message_uuids: ['u1'] }),
        { q: 0, end: 'throw', message: 'Claude Code process terminated by signal SIGKILL' },
      ]),
    );
    expect(errorOf(await events.rest())).not.toHaveProperty('usage');
    await session.close();
  });
});

describe('what Claude reports for a stopped and for a killed turn (D17)', () => {
  it('the recorded stop: the result the CLI answers the interrupt with ends the turn with its tokens and its cost', async () => {
    const { session, reader: events } = open(framesOf('stop'));
    await events.until('text');
    session.interrupt();
    const end = await events.until('turnEnd');
    // The recording's result: 614 input and 664 output tokens, total_cost_usd 0.004924.
    expect(end).toMatchObject({
      usage: { input: 614, cached: 0, output: 664 },
      cost: { source: 'estimated' },
    });
    expect((end as { cost: { usd: number } }).cost.usd).toBeCloseTo(0.004924, 10);
    await session.close();
  });

  it('the recorded kill: no result follows the abort, so no turn end and no cost is reported', async () => {
    const { replay, session, reader: events } = open(framesOf('kill'));
    await events.until('text');
    session.kill();
    // The recording holds nothing after the abort: whatever the session still emits is read for a few turns of the loop.
    void events.rest();
    for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(replay.calls.abort).toBe(1);
    expect(turnEnds(events.seen)).toEqual([]);
    expect(events.seen.filter((e) => e.type === 'error' && e.cost !== undefined)).toEqual([]);
    await session.close();
  });
});

describe('a gone transcript on a resumed start (D4, D15)', () => {
  /** p7 run 4 as it stands: the error_during_execution result, then the throw. */
  const run4 = (q = 0): ClaudeFrame[] =>
    call(
      probe('claude-p7-run4-resume-nopersist.json').msgs.map((m): ClaudeFrame | SDKMessage =>
        m.type === 'THROWN' ? { q, end: 'throw', message: m.message } : m,
      ),
      q,
      false,
    );

  it('is invalid naming "transcript not found", before any acknowledgement; on a fresh start, transient', async () => {
    const resumed = open(run4(), { resumeId: 'transcript-1' });
    expect(await resumed.reader.rest()).toEqual([
      {
        type: 'error',
        error: expect.objectContaining({
          kind: 'invalid',
          message: 'transcript not found',
        }) as unknown,
      },
    ]);
    await resumed.session.close();
    const fresh = open(run4());
    expect(
      (await fresh.reader.rest()).map((e) => (e.type === 'error' ? e.error.kind : e.type)),
    ).toEqual(['transient']);
    await fresh.session.close();
  });

  describe('the counterfactual on an agent with one category of two claude cells', () => {
    const table = {
      pair: {
        kind: 'text' as const,
        cells: [
          { harness: 'claude', model: 'haiku', effort: 'low' as const, priority: 0 },
          { harness: 'claude', model: 'sonnet', effort: 'low' as const, priority: 1 },
        ],
      },
    };
    const agentOn = (frames: ClaudeFrame[], dir: string) => {
      // No wait before a retry (D29 S5).
      const internals = { ...serverInternals(), retryDelaysMs: [0, 0, 0] };
      const replay = replayQuery(frames);
      const logged: LogEvent[] = [];
      const agent = createAgentFrom(
        {
          build: 'server',
          harnesses: [claude],
          providers: [],
          adapters: { claude: createClaudeHarness({ query: replay.query }) },
          table,
          routes: filterTable(table, [claude], 'server'),
        },
        {
          harnesses: { claude: { auth: 'subscription' } },
          eventLog: [eventLogDir(dir), onEvent((event) => logged.push(event))],
        },
        internals,
      );
      return { agent, replay, logged };
    };
    const answer = (q: number): ClaudeFrame[] =>
      call([pushedIn('a1'), TEXT, result({ user_message_uuids: ['a1'] })], q);

    it('the control: a fresh run moves to the next cell, making a second query()', async () => {
      const { agent, replay } = agentOn([...run4(0), ...answer(1)], join(scratch, 'control'));
      const run = agent.run({ input: 'go', model: 'pair' });
      for await (const event of run) void event;
      expect(replay.options.map((o) => o.model)).toEqual(['haiku', 'sonnet']);
    });

    it('an API-error message after init is transient, retried on the same cell by resuming its session (D29 S5)', async () => {
      // The live error-invalid capture, its typed error made `overloaded` (transient): the message carries a text block.
      const failed = framesOf('error-invalid').map((frame): ClaudeFrame => {
        if (!('out' in frame) || frame.out.type !== 'assistant') return frame;
        return { ...frame, out: { ...frame.out, error: 'overloaded' } as SDKMessage };
      });
      expect(
        failed.some(
          (f) =>
            'out' in f &&
            f.out.type === 'assistant' &&
            f.out.message.content.some((b) => b.type === 'text'),
        ),
      ).toBe(true);
      const init = failed.find(
        (f) => 'out' in f && f.out.type === 'system' && f.out.subtype === 'init',
      );
      const id = (init as { out: { session_id: string } }).out.session_id;
      // The retry resumes the session, so its init names the same id.
      const resumed = answer(1).map((f): ClaudeFrame =>
        'out' in f && f.out.type === 'system'
          ? { ...f, out: { ...f.out, session_id: id } as SDKMessage }
          : f,
      );
      const { agent, replay, logged } = agentOn(
        [...failed, ...resumed],
        join(scratch, 'api-error'),
      );
      const events = [];
      for await (const event of agent.run({ input: 'go', model: 'pair' })) events.push(event);
      expect(replay.options.map((o) => [o.model, o.resume])).toEqual([
        ['haiku', undefined],
        ['haiku', id],
      ]);
      expect(
        logged
          .filter((e) => e.type === 'model.attempted')
          .map((e) => ('outcome' in e ? e.outcome : '')),
      ).toEqual(['ok', 'ok']);
      expect(logged.filter((e) => e.type === 'session.created')).toHaveLength(1);
      expect(logged.find((e) => e.type === 'session.created')).toMatchObject({ sessionId: id });
      expect(events.at(-1)).toMatchObject({ type: 'done' });
    });

    it('a continued run resumes on the recorded cell, makes no second query(), and stops with invalid', async () => {
      const dir = join(scratch, 'resumed');
      mkdirSync(join(dir, 'gone'), { recursive: true });
      const lines = [
        {
          type: 'run.started',
          continued: false,
          kind: 'agent',
          harnesses: [{ harness: 'claude', access: 'subscription' }],
          tools: [],
          tooling: 'full',
        },
        {
          type: 'session.created',
          sessionId: 'transcript-gone',
          category: 'pair',
          harness: 'claude',
          model: 'haiku',
          effort: 'low',
          tooling: 'full',
        },
        {
          type: 'model.attempted',
          sessionId: 'transcript-gone',
          category: 'pair',
          harness: 'claude',
          model: 'haiku',
          effort: 'low',
          outcome: 'ok',
        },
        { type: 'run.stopped', outcome: 'stopped' },
      ].map((line, i) => ({ seq: i + 1, at: '2026-10-04T00:00:00.000Z', runId: 'gone', ...line }));
      writeFileSync(
        join(dir, 'gone', 'events.jsonl'),
        lines.map((l) => `${JSON.stringify(l)}\n`).join(''),
      );
      const { agent, replay, logged } = agentOn([...run4(0), ...answer(1)], dir);
      const events = [];
      for await (const event of agent.run({ input: 'go on', model: 'pair', runId: 'gone' }))
        events.push(event);
      expect(replay.options).toHaveLength(1);
      expect(replay.options[0]).toMatchObject({
        model: 'haiku',
        effort: 'low',
        resume: 'transcript-gone',
      });
      expect(logged.filter((e) => e.type === 'run.stopped')).toEqual([
        expect.objectContaining({ outcome: 'error' }),
      ]);
      expect(events.at(-1)).toMatchObject({
        type: 'error',
        kind: 'invalid',
        message: expect.stringContaining('transcript not found') as string,
      });
    });

    it('a resumed start whose init names another id is a failed resume, unknown (D29 S1)', async () => {
      const dir = join(scratch, 'mismatch');
      mkdirSync(join(dir, 'other'), { recursive: true });
      const cell = { category: 'pair', harness: 'claude', model: 'haiku', effort: 'low' };
      const lines = [
        {
          type: 'run.started',
          continued: false,
          kind: 'agent',
          harnesses: [{ harness: 'claude', access: 'subscription' }],
          tools: [],
          tooling: 'full',
        },
        { type: 'session.created', sessionId: 'transcript-edited', ...cell, tooling: 'full' },
        { type: 'model.attempted', sessionId: 'transcript-edited', ...cell, outcome: 'ok' },
        { type: 'run.stopped', outcome: 'stopped' },
      ].map((line, i) => ({ seq: i + 1, at: '2026-10-04T00:00:00.000Z', runId: 'other', ...line }));
      writeFileSync(
        join(dir, 'other', 'events.jsonl'),
        lines.map((l) => `${JSON.stringify(l)}\n`).join(''),
      );
      const msgs = probe('claude-p7-run2-resume.json').msgs as SDKMessage[];
      const init = msgs.find((m) => m.type === 'system' && m.subtype === 'init');
      const actual = (init as { session_id: string }).session_id;
      const { agent, replay, logged } = agentOn(call([pushedIn('u1'), ...msgs], 0, false), dir);
      const events = [];
      for await (const event of agent.run({ input: 'go on', model: 'pair', runId: 'other' }))
        events.push(event);
      expect(replay.options).toHaveLength(1);
      expect(replay.options[0]).toMatchObject({ resume: 'transcript-edited' });
      expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'unknown' });
      expect(JSON.stringify(logged)).toContain(
        `claude resumed session transcript-edited as ${actual}`,
      );
    });
  });
});

describe('kill, close and the leftovers on the replay double (D16, D20)', () => {
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const answered = () => call([pushedIn('u1'), TEXT, result({ user_message_uuids: ['u1'] })]);

  it('kill() aborts the query once, through its abortController', async () => {
    const { replay, session, reader: events } = open(answered());
    await events.until('turnEnd');
    expect(replay.calls.abort).toBe(0);
    session.kill();
    session.kill();
    expect(replay.calls.abort).toBe(1);
    await session.close();
  });

  it('the double keeps its iterator open after the last frame, until close()', async () => {
    const { replay, session, reader: events } = open(answered());
    await events.until('turnEnd');
    const ending = events.rest();
    const first = await Promise.race([ending.then(() => 'ended'), tick().then(() => 'open')]);
    expect(first).toBe('open');
    await session.close();
    await ending;
    expect(replay.calls.close).toBe(1);
  });

  /**
   * One harness, as one run holds it: a session acknowledged then closed, as a retry's or an idle `close()` is, then
   * a resumed session on the same id, then the run's `end()`; whether the transcript and the folder are there at each
   * point.
   */
  const transcript = async (
    first: 'retry' | 'idle',
    keepTranscript: boolean,
  ): Promise<{ afterClose: boolean[]; afterResume: boolean[]; afterEnd: boolean[] }> => {
    const config = mkdtempSync(join(scratch, 'config-'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', config);
    const place = { cwd: process.cwd(), sessionId: INIT_ID };
    const folder = leftoverDir({ CLAUDE_CONFIG_DIR: config }, place);
    const file = transcriptFile({ CLAUDE_CONFIG_DIR: config }, place);
    mkdirSync(join(folder, 'tool-results'), { recursive: true });
    writeFileSync(file, '{}\n');
    const there = (): boolean[] => [existsSync(file), existsSync(folder)];
    const firstBody =
      first === 'retry'
        ? call([
            pushedIn('u1'),
            { q: 0, end: 'throw', message: 'Claude Code process terminated by signal SIGKILL' },
          ])
        : call([pushedIn('u1'), TEXT, result({ user_message_uuids: ['u1'] })]);
    const replay = replayQuery([
      ...firstBody,
      ...call([pushedIn('u2'), TEXT, result({ user_message_uuids: ['u2'] })], 1),
    ]);
    const harness = createClaudeHarness({ query: replay.query })({ runId: 'r' });
    const one = harness.start(spec({ keepTranscript }), 'input');
    const oneEvents = reader(one);
    await oneEvents.until(first === 'retry' ? 'error' : 'turnEnd');
    await one.close();
    const afterClose = there();
    const two = harness.start(spec({ keepTranscript, resumeId: INIT_ID }), 'again');
    await reader(two).until('turnEnd');
    await two.close();
    const afterResume = there();
    await harness.end?.();
    return { afterClose, afterResume, afterEnd: there() };
  };

  it('keeps the transcript and the folder after a retry’s close(), removes both at the run’s end', async () => {
    expect(await transcript('retry', false)).toEqual({
      afterClose: [true, true],
      afterResume: [true, true],
      afterEnd: [false, false],
    });
  });

  it('keeps the transcript and the folder after an idle close(), removes both at the run’s end', async () => {
    expect(await transcript('idle', false)).toEqual({
      afterClose: [true, true],
      afterResume: [true, true],
      afterEnd: [false, false],
    });
  });

  it('keeps both at the run’s end with an eventLogDir', async () => {
    expect(await transcript('idle', true)).toEqual({
      afterClose: [true, true],
      afterResume: [true, true],
      afterEnd: [true, true],
    });
  });

  it('end() removes nothing for a session never acknowledged', async () => {
    const config = mkdtempSync(join(scratch, 'config-'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', config);
    const place = { cwd: process.cwd(), sessionId: INIT_ID };
    const file = transcriptFile({ CLAUDE_CONFIG_DIR: config }, place);
    mkdirSync(join(config, 'projects', place.cwd.replace(/[^A-Za-z0-9]/g, '-')), {
      recursive: true,
    });
    writeFileSync(file, '{}\n');
    const replay = replayQuery(call([pushedIn('u1'), TEXT], 0, false));
    const harness = createClaudeHarness({ query: replay.query })({ runId: 'r' });
    const one = harness.start(spec({ keepTranscript: false }), 'input');
    await reader(one).until('error');
    await one.close();
    await harness.end?.();
    expect(existsSync(file)).toBe(true);
  });

  it('end() rejects as close() did when a removal fails: the refusal of an id that is not one', async () => {
    const config = mkdtempSync(join(scratch, 'config-'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', config);
    const bad = '../escape';
    const frames = call([pushedIn('u1'), TEXT, result({ user_message_uuids: ['u1'] })]).map(
      (f): ClaudeFrame =>
        'out' in f && f.out.type === 'system' && f.out.subtype === 'init'
          ? { ...f, out: { ...f.out, session_id: bad } }
          : f,
    );
    const harness = createClaudeHarness({ query: replayQuery(frames).query })({ runId: 'r' });
    const one = harness.start(spec({ keepTranscript: false }), 'input');
    await reader(one).until('turnEnd');
    await one.close();
    await expect(harness.end!()).rejects.toThrow(/not a session id/);
  });
});
