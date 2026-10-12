import * as fs from 'node:fs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { resetBreaker } from '../../src/breaker.js';
import type { RoutingTable } from '../../src/contracts.js';
import type { EventDraft, LogEvent } from '../../src/events.js';
import { apply, emptyState, LOG_FILE, RunLog, UnknownReference } from '../../src/log.js';
import { eventLogDir, replay } from '../../src/log.server.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import { answer } from '../../src/testing/script.js';
import { defineTool } from '../../src/tools/presets.js';
import { collect, exact, fakeSetup, final } from '../fake/agent.js';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    readFileSync: vi.fn(actual.readFileSync),
    createReadStream: vi.fn(actual.createReadStream),
  };
});

const scratch = mkdtempSync(join(tmpdir(), 'agent-log-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  resetBreaker();
  vi.mocked(fs.readFileSync).mockClear();
  vi.mocked(fs.createReadStream).mockClear();
});

let n = 0;
const freshDir = (): string => join(scratch, `d${(n += 1)}`);

/** A run's worth of drafts: a session, its turn, a task created and updated, the turn finished, the stop. */
const DRAFTS: EventDraft[] = [
  {
    type: 'run.started',
    continued: false,
    kind: 'agent',
    harnesses: [{ harness: 'fake-a', access: 'subscription' }],
    tools: [],
    tooling: 'full',
  },
  {
    type: 'session.created',
    sessionId: 's1',
    harness: 'fake-a',
    model: 'fake-model',
    tooling: 'full',
  },
  {
    type: 'model.attempted',
    sessionId: 's1',
    harness: 'fake-a',
    model: 'fake-model',
    outcome: 'ok',
  },
  { type: 'turn.started', sessionId: 's1', turnId: 's1.t1' },
  { type: 'task.created', taskId: 'k1', title: 'a task', status: 'open', by: 's1' },
  { type: 'task.updated', taskId: 'k1', status: 'done', note: 'n', by: 's1' },
  {
    type: 'turn.finished',
    sessionId: 's1',
    turnId: 's1.t1',
    outcome: 'done',
    usage: { input: 1, cached: 0, output: 1 },
    cost: { usd: 0.01, source: 'estimated' },
  },
  { type: 'run.stopped', outcome: 'done' },
];

function writeLog(drafts: readonly EventDraft[]): { file: string; log: RunLog } {
  const dir = freshDir();
  const log = new RunLog({ runId: 'r1', file: eventLogDir(dir).open('r1'), callbacks: [] });
  for (const draft of drafts) log.append(draft);
  return { file: join(dir, 'r1', LOG_FILE), log };
}

const lines = (file: string): string[] => readFileSync(file, 'utf8').trimEnd().split('\n');

/** The state the first `count` lines of `file` replay to. */
async function prefixState(file: string, count: number) {
  const prefix = join(freshDir() + '-prefix.jsonl');
  writeFileSync(prefix, `${lines(file).slice(0, count).join('\n')}\n`);
  return (await replay(prefix)).state;
}

describe('append (D7)', () => {
  it('writes the line before the package acts: a crash in the act leaves the event on disk', async () => {
    const dir = freshDir();
    const log = new RunLog({ runId: 'r1', file: eventLogDir(dir).open('r1'), callbacks: [] });
    log.append(DRAFTS[0]!);
    const act = (): never => {
      log.append(DRAFTS[1]!);
      throw new Error('crash between append and act');
    };
    expect(act).toThrow('crash between append and act');
    const file = join(dir, 'r1', LOG_FILE);
    expect(lines(file).map((l) => (JSON.parse(l) as LogEvent).type)).toEqual([
      'run.started',
      'session.created',
    ]);
    const { state, recovered } = await replay(file);
    expect(recovered).toBeNull();
    expect(state.sessions.has('s1')).toBe(true);
  });

  it('numbers events from 1 and hands each to the callbacks; a throwing callback changes nothing', () => {
    const seen: number[] = [];
    const log = new RunLog({
      runId: 'r1',
      callbacks: [
        () => {
          throw new Error('host bug');
        },
        (event) => seen.push(event.seq),
      ],
    });
    for (const draft of DRAFTS.slice(0, 3)) log.append(draft);
    expect(seen).toEqual([1, 2, 3]);
    expect(log.file).toBeUndefined();
  });

  it('refuses an event naming something no earlier event created, and changes nothing', () => {
    const state = emptyState();
    const event = {
      seq: 1,
      at: '',
      runId: 'r',
      type: 'task.updated',
      taskId: 'nope',
      note: '',
      by: 's',
    } as LogEvent;
    expect(() => apply(state, event)).toThrow(UnknownReference);
    expect(state.lastSeq).toBe(0);
  });

  it('applies the later phases’ events, and refuses each one naming what no earlier event created', () => {
    const state = emptyState();
    let seq = 0;
    const event = (fields: Record<string, unknown>): LogEvent =>
      ({ seq: (seq += 1), at: '', runId: 'r', ...fields }) as unknown as LogEvent;
    const ok = (fields: Record<string, unknown>) => apply(state, event(fields));
    ok({
      type: 'run.started',
      continued: false,
      kind: 'agent',
      harnesses: [{ harness: 'h', access: 'subscription' }],
      tools: [],
      tooling: 'full',
    });
    expect(() =>
      apply(state, {
        seq: seq + 1,
        at: '',
        runId: 'r',
        type: 'session.created',
        sessionId: 's0',
        harness: 'other',
        model: 'm',
        tooling: 'full',
      }),
    ).toThrow(UnknownReference);
    ok({ type: 'session.created', sessionId: 's1', harness: 'h', model: 'm', tooling: 'full' });
    ok({
      type: 'session.created',
      sessionId: 's2',
      parentSessionId: 's1',
      category: 'review',
      harness: 'h',
      model: 'm',
      tooling: 'none',
    });
    ok({ type: 'message.sent', messageId: 'm1', from: 's1', to: 's2', text: 't' });
    ok({ type: 'message.delivered', messageId: 'm1' });
    ok({ type: 'task.created', taskId: 'k1', title: 't', status: 'open', by: 's1' });
    ok({
      type: 'task.created',
      taskId: 'k2',
      parentTaskId: 'k1',
      title: 't',
      status: 'open',
      by: 's1',
    });
    ok({ type: 'task.logged', taskId: 'k2', note: 'n', by: 's2' });
    const job = { endpoint: 'e', statusUrl: 's', responseUrl: 'r', cancelUrl: 'c' };
    ok({ type: 'job.submitted', jobId: 'j1', ...job });
    ok({ type: 'job.submitted', jobId: 'j2', sessionId: 's2', ...job });
    ok({
      type: 'job.finished',
      jobId: 'j2',
      outcome: 'done',
      files: [],
      cost: { source: 'unknown' },
    });
    ok({ type: 'session.closeFailed', sessionId: 's2', error: 'e' });
    ok({ type: 'run.recovered', droppedLines: 0, unfinishedTurns: [] });
    expect(state.sessions.get('s2')).toEqual({
      parentSessionId: 's1',
      category: 'review',
      harness: 'h',
      model: 'm',
      tooling: 'none',
    });
    expect(state.messages.get('m1')).toEqual({ from: 's1', to: 's2', text: 't', delivered: true });
    expect(state.steps).toBe(1);
    expect([...state.tasks.keys()]).toEqual(['k1', 'k2']);
    expect([...state.jobs.keys()]).toEqual(['j1', 'j2']);
    for (const bad of [
      {
        type: 'session.created',
        sessionId: 's3',
        parentSessionId: 'nope',
        harness: 'h',
        model: 'm',
        tooling: 'full',
      },
      // A fresh child's attempt and skip name their creator's call (D7, D29 S12).
      {
        type: 'model.attempted',
        callId: 'nope',
        item: 0,
        harness: 'h',
        model: 'm',
        outcome: 'error',
      },
      {
        type: 'harness.skipped',
        callId: 'nope',
        item: 0,
        harness: 'h',
        access: 'subscription',
        until: 'u',
      },
      {
        type: 'harness.skipped',
        sessionId: 'nope',
        harness: 'h',
        access: 'subscription',
        until: 'u',
      },
      { type: 'turn.started', sessionId: 'nope', turnId: 'nope.t1' },
      {
        type: 'turn.finished',
        sessionId: 's1',
        turnId: 'nope',
        outcome: 'done',
        usage: {},
        cost: {},
      },
      { type: 'model.attempted', sessionId: 'nope', harness: 'h', model: 'm', outcome: 'ok' },
      { type: 'message.sent', messageId: 'm2', from: 's1', to: 'nope', text: 't' },
      { type: 'message.delivered', messageId: 'nope' },
      {
        type: 'task.created',
        taskId: 'k3',
        parentTaskId: 'nope',
        title: 't',
        status: 'open',
        by: 's1',
      },
      { type: 'task.logged', taskId: 'nope', note: 'n', by: 's1' },
      { type: 'tool.calling', sessionId: 'nope', callId: 'c', tool: 't' },
      { type: 'tool.called', callId: 'nope', ok: true, ms: 0 },
      { type: 'job.submitted', jobId: 'j3', sessionId: 'nope', ...job },
      {
        type: 'job.finished',
        jobId: 'nope',
        outcome: 'done',
        files: [],
        cost: { source: 'unknown' },
      },
    ]) {
      const before = state.lastSeq;
      expect(() =>
        apply(state, { seq: before + 1, at: '', runId: 'r', ...bad } as unknown as LogEvent),
      ).toThrow(UnknownReference);
      expect(state.lastSeq).toBe(before);
    }
  });
});

describe('replay and recovery (D7)', () => {
  it('equals the live state, reading the file through a line stream, never readFileSync', async () => {
    const { file, log } = writeLog(DRAFTS);
    vi.mocked(fs.readFileSync).mockClear();
    const { state, recovered } = await replay(file);
    expect(recovered).toBeNull();
    expect(state).toEqual(log.state);
    expect(fs.readFileSync).not.toHaveBeenCalled();
    expect(fs.createReadStream).toHaveBeenCalledWith(file, { encoding: 'utf8' });
  });

  it('a torn last line replays to the lines before it: unparseable, one dropped', async () => {
    const { file } = writeLog(DRAFTS);
    writeFileSync(file, `${lines(file).join('\n')}\n{"seq":9,"at":"2026-`);
    const { state, recovered } = await replay(file);
    expect(recovered).toEqual({ droppedLines: 1, reason: 'unparseable', unfinishedTurns: [] });
    expect(state).toEqual(await prefixState(file, DRAFTS.length));
  });

  it('a mid-file seq gap keeps the lines before it: sequence, it and every later line dropped', async () => {
    const { file } = writeLog(DRAFTS);
    const all = lines(file);
    const gap = { ...(JSON.parse(all[4]!) as LogEvent), seq: 9 };
    writeFileSync(
      file,
      `${[...all.slice(0, 4), JSON.stringify(gap), ...all.slice(5)].join('\n')}\n`,
    );
    const { state, recovered } = await replay(file);
    expect(recovered).toEqual({
      droppedLines: 4,
      reason: 'sequence',
      unfinishedTurns: [{ sessionId: 's1', turnId: 's1.t1' }],
    });
    const before = await prefixState(file, 4);
    expect([...state.sessions]).toEqual([...before.sessions]);
    expect(state.lastSeq).toBe(4);
    expect(state.turns.get('s1.t1')).toMatchObject({
      finished: false,
      outcome: 'unknown',
      cost: { source: 'unknown' },
    });
  });

  it('a mid-file task.updated for a task never created: unknown-reference, it and every later line dropped', async () => {
    const drafts = DRAFTS.filter((d) => d.type !== 'task.created');
    const { file } = writeLog([...drafts.slice(0, 4)]);
    const all = lines(file);
    const orphan = {
      seq: 5,
      at: '2026-10-03T00:00:00.000Z',
      runId: 'r1',
      type: 'task.updated',
      taskId: 'k9',
      note: 'n',
      by: 's1',
    };
    const later = {
      seq: 6,
      at: '2026-10-03T00:00:00.000Z',
      runId: 'r1',
      type: 'run.stopped',
      outcome: 'done',
    };
    writeFileSync(file, `${[...all, JSON.stringify(orphan), JSON.stringify(later)].join('\n')}\n`);
    const { state, recovered } = await replay(file);
    expect(recovered).toEqual({
      droppedLines: 2,
      reason: 'unknown-reference',
      unfinishedTurns: [{ sessionId: 's1', turnId: 's1.t1' }],
    });
    expect(state.lastSeq).toBe(4);
    expect(state.stopped).toBeUndefined();
    expect([...state.sessions]).toEqual([...(await prefixState(file, 4)).sessions]);
  });

  it('a session.created naming a harness its run.started did not list, or none: unknown-reference, dropped', async () => {
    for (const harness of ['fake-z', undefined]) {
      const { file } = writeLog(DRAFTS.slice(0, 1));
      const created = {
        seq: 2,
        at: '2026-10-03T00:00:00.000Z',
        runId: 'r1',
        type: 'session.created',
        sessionId: 's1',
        ...(harness === undefined ? {} : { harness }),
        model: 'fake-model',
        tooling: 'full',
      };
      writeFileSync(file, `${[...lines(file), JSON.stringify(created)].join('\n')}\n`);
      const { state, recovered } = await replay(file);
      expect(recovered).toEqual({
        droppedLines: 1,
        reason: 'unknown-reference',
        unfinishedTurns: [],
      });
      expect(state.sessions.size).toBe(0);
    }
  });

  it('a line of an unknown type, or not an object, is unparseable', async () => {
    for (const bad of ['{"seq":2,"at":"x","runId":"r1","type":"nope"}', 'null', '[]']) {
      const { file } = writeLog(DRAFTS.slice(0, 1));
      writeFileSync(file, `${lines(file).join('\n')}\n${bad}\n`);
      expect((await replay(file)).recovered).toEqual({
        droppedLines: 1,
        reason: 'unparseable',
        unfinishedTurns: [],
      });
    }
  });

  it('names each unfinished turn by session and turn id: a torn log with one turn started, never finished', async () => {
    const { file } = writeLog(DRAFTS.slice(0, 4));
    writeFileSync(file, `${lines(file).join('\n')}\n{"seq":5,"at":"2026-`);
    const { recovered } = await replay(file);
    expect(recovered).toEqual({
      droppedLines: 1,
      reason: 'unparseable',
      unfinishedTurns: [{ sessionId: 's1', turnId: 's1.t1' }],
    });
  });

  it('marks unfinished turns unknown, with no dropped line', async () => {
    const { file } = writeLog(DRAFTS.slice(0, 4));
    const { state, recovered } = await replay(file);
    expect(recovered).toEqual({
      droppedLines: 0,
      unfinishedTurns: [{ sessionId: 's1', turnId: 's1.t1' }],
    });
    expect(state.steps).toBe(1);
  });
});

describe('what the log never holds (D7, D15)', () => {
  it('no event carries a key named in a tool call’s arguments', async () => {
    const tool = defineTool({
      name: 'probe',
      description: 'probe',
      input: { type: 'object', properties: { argKeySentinel: { type: 'string' } } },
      handler: () => 'resultSentinel',
    });
    const dir = freshDir();
    const { agent, logged } = fakeSetup({
      attempts: [
        {
          turns: [
            [
              { type: 'toolCall', name: 'probe', args: { argKeySentinel: 'argValueSentinel' } },
              ...answer('done'),
            ],
          ],
        },
      ],
      config: { tools: [tool], eventLog: [eventLogDir(dir)] },
    });
    const run = agent.run({ input: 'hostInputSentinel', model: exact(), runId: 'r-args' });
    expect(final(await collect(run))).toMatchObject({ type: 'done' });
    expect(logged.map((e) => e.type)).toContain('tool.called');
    const bytes = readFileSync(join(dir, 'r-args', LOG_FILE), 'utf8');
    for (const sentinel of [
      'argKeySentinel',
      'argValueSentinel',
      'resultSentinel',
      'hostInputSentinel',
    ]) {
      expect(bytes).not.toContain(sentinel);
      expect(JSON.stringify(logged)).not.toContain(sentinel);
    }
  });

  it('a run with an API key writes no event holding it, in the file or to onEvent; run.started names access and provider', async () => {
    const sentinel = 'sk-sentinel-0123456789';
    const table: RoutingTable = {
      paid: {
        kind: 'text',
        cells: [{ harness: 'fake-k', model: 'm', effort: 'low', priority: 0 }],
      },
    };
    const dir = freshDir();
    const { agent, logged, fake } = fakeSetup({
      harnesses: [
        {
          declaration: fakeDeclaration({
            id: 'fake-k',
            auth: ['apiKey'],
            textProtocols: ['openai-chat'],
          }),
          attempts: [{ turns: [answer('ok')] }],
          auth: { provider: 'test', apiKey: sentinel },
        },
      ],
      table,
      config: { eventLog: [eventLogDir(dir)] },
    });
    expect(
      final(await collect(agent.run({ input: 'x', model: 'paid', runId: 'r-key' }))),
    ).toMatchObject({ type: 'done' });
    const start = fake.callsOf('start')[0] as { spec: { access: unknown } };
    expect(start.spec.access).toMatchObject({ kind: 'apiKey', provider: 'test', apiKey: sentinel });
    expect(readFileSync(join(dir, 'r-key', LOG_FILE), 'utf8')).not.toContain(sentinel);
    expect(JSON.stringify(logged)).not.toContain(sentinel);
    const started = logged.find((e) => e.type === 'run.started');
    expect(started?.type === 'run.started' && started.harnesses).toEqual([
      { harness: 'fake-k', access: 'apiKey', provider: 'test' },
    ]);
  });
});
