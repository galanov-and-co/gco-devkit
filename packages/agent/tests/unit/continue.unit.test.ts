// Continuing a run (RFC §13, D4, D7, D29): the refusals, replay and repair of a damaged log, which sessions wake
// and with what, a never-started session's fresh start, a resumed session's one cell, and the step cap on a wake.
// Each case reads the fake's own call record: every woken session gets one `start`, never a `turn()` before it.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentConfig } from '../../src/agent.js';
import { resetBreaker, trip } from '../../src/breaker.js';
import { RESTART_NOTE, unknownOutcome } from '../../src/continue.js';
import type { HarnessDeclaration, RoutingTable } from '../../src/contracts.js';
import type { LogEvent } from '../../src/events.js';
import { apply, emptyState } from '../../src/log.js';
import { eventLogDir, replayFile } from '../../src/log.server.js';
import { messageText } from '../../src/messages.js';
import { fakeDeclaration, type FakeCall } from '../../src/testing/harness.js';
import { answer, failsBeforeAck, oneShot, type FakeAttempt } from '../../src/testing/script.js';
import { sessionTools, taskTools } from '../../src/tools/presets.js';
import {
  collect,
  exact,
  fakeSetup,
  final,
  ofType,
  reading,
  releaseAfterClose,
  stallAt,
  waitFor,
} from '../fake/agent.js';

const scratch = mkdtempSync(join(tmpdir(), 'agent-continue-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  resetBreaker();
  vi.useRealTimers();
});

let dirs = 0;
const freshDir = (): string => join(scratch, `d${(dirs += 1)}`);
const logPath = (dir: string, runId: string): string => join(dir, runId, 'events.jsonl');

const readLog = (file: string): LogEvent[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as LogEvent);

/** A hand-written log: each event gets the next `seq`, a fixed `at` and the run id. */
class LogBuilder {
  private readonly lines: Record<string, unknown>[] = [];

  constructor(private readonly runId: string) {}

  add(type: string, fields: Record<string, unknown> = {}): this {
    this.lines.push({
      seq: this.lines.length + 1,
      at: '2026-10-04T00:00:00.000Z',
      runId: this.runId,
      type,
      ...fields,
    });
    return this;
  }

  started(options: { harnesses?: string[]; tools?: string[]; tooling?: string } = {}): this {
    return this.add('run.started', {
      continued: false,
      kind: 'agent',
      harnesses: (options.harnesses ?? ['fake-a']).map((harness) => ({
        harness,
        access: 'subscription',
      })),
      tools: options.tools ?? [],
      tooling: options.tooling ?? 'full',
    });
  }

  /** A session its harness acknowledged on a cell: `session.created` with its id, then `model.attempted` ok (D29 S1). */
  session(
    sessionId: string,
    options: {
      parent?: string;
      prompt?: string;
      category?: string;
      cell?: { harness: string; model: string; effort?: string };
    } = {},
  ): this {
    const cell = options.cell ?? { harness: 'fake-a', model: 'fake-model' };
    const category = options.category ?? (options.parent === undefined ? undefined : 'review');
    this.add('session.created', {
      sessionId,
      ...(options.parent === undefined ? {} : { parentSessionId: options.parent }),
      ...(category === undefined ? {} : { category }),
      ...cell,
      tooling: 'full',
      ...(options.prompt === undefined ? {} : { prompt: options.prompt }),
    });
    return this.add('model.attempted', { sessionId, ...cell, outcome: 'ok' });
  }

  turn(
    sessionId: string,
    turnId: string,
    end: { outcome?: string; error?: unknown; usd?: number } | 'open' = {},
  ): this {
    this.add('turn.started', { sessionId, turnId });
    if (end === 'open') return this;
    return this.add('turn.finished', {
      sessionId,
      turnId,
      outcome: end.outcome ?? 'done',
      usage: { input: 1, cached: 0, output: 1 },
      cost: end.usd === undefined ? { source: 'unknown' } : { usd: end.usd, source: 'estimated' },
      ...(end.error === undefined ? {} : { error: end.error }),
    });
  }

  send(messageId: string, message: { from: string; to: string; text: string }): this {
    return this.add('message.sent', { messageId, ...message });
  }

  stopped(outcome = 'stopped'): this {
    return this.add('run.stopped', { outcome });
  }

  text(): string {
    return this.lines.map((line) => `${JSON.stringify(line)}\n`).join('');
  }

  write(dir: string): string {
    mkdirSync(join(dir, this.runId), { recursive: true });
    const file = logPath(dir, this.runId);
    writeFileSync(file, this.text());
    return file;
  }
}

interface Agent2Options {
  attempts?: FakeAttempt[];
  harnesses?: { declaration: HarnessDeclaration; attempts: FakeAttempt[] }[];
  config?: Partial<AgentConfig>;
  table?: RoutingTable;
}

/** An agent logging under `dir`, with the session and task tools. */
function agentOn(dir: string, options: Agent2Options) {
  return fakeSetup({
    ...(options.attempts ? { attempts: options.attempts } : {}),
    ...(options.harnesses ? { harnesses: options.harnesses } : {}),
    ...(options.table ? { table: options.table } : {}),
    config: {
      tools: [sessionTools, taskTools],
      ...options.config,
      eventLog: [eventLogDir(dir), ...(options.config?.eventLog ?? [])],
    },
  });
}

const starts = (calls: readonly FakeCall[]) =>
  calls.filter((c): c is Extract<FakeCall, { type: 'start' }> => c.type === 'start');

const text = (...items: string[]) => items.map((t) => ({ type: 'text', text: t }));

describe('refusals (RFC §13)', () => {
  it('refuses a recorded harness, a recorded tool, or a tooling level this agent lacks', () => {
    const dir = freshDir();
    new LogBuilder('r1')
      .started({ harnesses: ['fake-a', 'fake-b'], tools: ['session_create'], tooling: 'full' })
      .session('top')
      .turn('top', 't1')
      .stopped('done')
      .write(dir);
    const fakeAOnly = agentOn(dir, { attempts: [] });
    expect(() => fakeAOnly.agent.run({ input: 'x', model: exact(), runId: 'r1' })).toThrow(
      'run r1 cannot continue: it ran on harness fake-b, which this agent lacks',
    );
    const both = (config: Partial<AgentConfig>) =>
      fakeSetup({
        harnesses: [
          { declaration: fakeDeclaration({ id: 'fake-a' }), attempts: [] },
          { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: [] },
        ],
        config: { ...config, eventLog: [eventLogDir(dir)] },
      });
    expect(() => both({}).agent.run({ input: 'x', model: exact(), runId: 'r1' })).toThrow(
      'run r1 cannot continue: it ran with tool session_create, which this agent lacks',
    );
    expect(() =>
      both({ tools: [sessionTools] }).agent.run({
        input: 'x',
        model: exact(),
        runId: 'r1',
        tooling: 'builtin',
      }),
    ).toThrow("run r1 cannot continue at tooling 'builtin': it ran at 'full'");
    // Nothing was appended by a refused continue.
    expect(readLog(logPath(dir, 'r1'))).toHaveLength(6);
  });
});

describe('replay and repair (D7, D29)', () => {
  /** A finished one-session run's log. */
  const clean = (runId: string) =>
    new LogBuilder(runId).started().session('top').turn('top', 't1').stopped('done');

  async function continueOnce(dir: string, runId: string) {
    const setup = agentOn(dir, { attempts: [oneShot('again')] });
    const events = await collect(setup.agent.run({ input: 'more', model: exact(), runId }));
    return { ...setup, events };
  }

  it('logs exactly one run.recovered for each of the three damaged logs, and none for a clean log', async () => {
    const cases: [string, (file: string) => void, Record<string, unknown>][] = [
      [
        'torn',
        (file) => writeFileSync(file, `${readFileSync(file, 'utf8')}{"seq":7,"ty`),
        { droppedLines: 1, reason: 'unparseable', unfinishedTurns: [] },
      ],
      [
        'gap',
        (file) => {
          const lines = readFileSync(file, 'utf8').split('\n');
          // Without the turn.started: its turn.finished and run.stopped are dropped.
          writeFileSync(file, [...lines.slice(0, 3), ...lines.slice(4)].join('\n'));
        },
        { droppedLines: 2, reason: 'sequence', unfinishedTurns: [] },
      ],
      [
        'reference',
        (file) =>
          writeFileSync(
            file,
            `${readFileSync(file, 'utf8')}${JSON.stringify({
              seq: 7,
              at: '2026-10-04T00:00:00.000Z',
              runId: 'reference',
              type: 'task.updated',
              taskId: 'nope',
              note: 'n',
              by: 'top',
            })}\n`,
          ),
        { droppedLines: 1, reason: 'unknown-reference', unfinishedTurns: [] },
      ],
    ];
    for (const [runId, damage, recovered] of cases) {
      const dir = freshDir();
      damage(clean(runId).write(dir));
      const { events, logged } = await continueOnce(dir, runId);
      expect(final(events), runId).toMatchObject({ type: 'done' });
      expect(ofType(logged, 'run.recovered'), runId).toEqual([expect.objectContaining(recovered)]);
      expect(
        logged.slice(0, 2).map((e) => e.type),
        runId,
      ).toEqual(['run.started', 'run.recovered']);
      expect(logged[0], runId).toMatchObject({ continued: true });
    }
    const dir = freshDir();
    clean('clean').write(dir);
    const { logged, events } = await continueOnce(dir, 'clean');
    expect(final(events)).toMatchObject({ type: 'done' });
    expect(ofType(logged, 'run.recovered')).toHaveLength(0);
    expect(logged[0]).toMatchObject({ type: 'run.started', continued: true, seq: 7 });
  });

  it('moves a torn last line to events.dropped-1.jsonl, cuts the log, and a second continue keeps every line', async () => {
    const dir = freshDir();
    const file = clean('torn2').write(dir);
    const torn = '{"seq":7,"type":"turn.sta';
    writeFileSync(file, `${readFileSync(file, 'utf8')}${torn}`);
    await continueOnce(dir, 'torn2');
    expect(readFileSync(join(dir, 'torn2', 'events.dropped-1.jsonl'), 'utf8')).toBe(torn);
    const afterFirst = readLog(file);
    expect(afterFirst.map((e) => e.seq)).toEqual(afterFirst.map((_, i) => i + 1));
    const second = await continueOnce(dir, 'torn2');
    expect(ofType(second.logged, 'run.recovered')).toHaveLength(0);
    expect(second.logged[0]).toMatchObject({ seq: afterFirst.length + 1 });
    expect(readLog(file).slice(0, afterFirst.length)).toEqual(afterFirst);
    expect(existsSync(join(dir, 'torn2', 'events.dropped-2.jsonl'))).toBe(false);
  });

  it('writes the newline a valid last line lacks before its first append; neither continue logs run.recovered', async () => {
    const dir = freshDir();
    const file = clean('nonl').write(dir);
    writeFileSync(file, readFileSync(file, 'utf8').replace(/\n$/, ''));
    const first = await continueOnce(dir, 'nonl');
    expect(ofType(first.logged, 'run.recovered')).toHaveLength(0);
    expect(existsSync(join(dir, 'nonl', 'events.dropped-1.jsonl'))).toBe(false);
    const afterFirst = readLog(file);
    expect(afterFirst.map((e) => e.seq)).toEqual(afterFirst.map((_, i) => i + 1));
    const second = await continueOnce(dir, 'nonl');
    expect(ofType(second.logged, 'run.recovered')).toHaveLength(0);
    expect(readLog(file).slice(0, afterFirst.length)).toEqual(afterFirst);
  });

  it('a log ending after child B’s turn.started lists B’s turn once: run.recovered, quiet, then none on the next continue', async () => {
    const dir = freshDir();
    // Run 1, live: the top session creates B and ends its turn; B's turn starts and holds; the log is copied.
    const run1 = agentOn(dir, {
      attempts: [
        {
          turns: [
            [
              {
                type: 'toolCall',
                name: 'session_create',
                args: { sessions: [{ prompt: 'b', model: 'review' }] },
              },
              ...answer('top one'),
            ],
          ],
        },
        {
          turns: [
            [{ type: 'text', delta: 'b…' }, { type: 'hold' }, { type: 'turnEnd', text: 'b' }],
          ],
        },
      ],
    });
    const reader = reading(run1.agent.run({ input: 'x', model: exact(), runId: 'death' }));
    // B's turn starts at its acknowledgement, before session_create returns and the top turn ends (D29 S1).
    await waitFor(() => ofType(run1.logged, 'turn.finished').length === 1, 'the top turn’s end');
    expect(ofType(run1.logged, 'turn.started')).toHaveLength(2);
    const copyDir = freshDir();
    mkdirSync(join(copyDir, 'death'), { recursive: true });
    copyFileSync(logPath(dir, 'death'), logPath(copyDir, 'death'));
    // Run 1 ends in its own folder; the copy is the log of the process that died.
    run1.fake.release(1);
    await reader.done;
    const [, b] = ofType(run1.logged, 'session.created').map((e) => e.sessionId);
    const bTurn = ofType(run1.logged, 'turn.started').find((e) => e.sessionId === b)!.turnId;
    const first = agentOn(copyDir, { attempts: [oneShot('top resumed')] });
    const events = await collect(
      first.agent.run({ input: 'go on', model: exact(), runId: 'death' }),
    );
    expect(final(events)).toMatchObject({ type: 'done', text: 'top resumed' });
    expect(ofType(first.logged, 'run.recovered')).toEqual([
      expect.objectContaining({
        droppedLines: 0,
        unfinishedTurns: [{ sessionId: b, turnId: bTurn }],
      }),
    ]);
    // Only the top session is woken; B, idle with nothing undelivered, waits.
    expect(starts(first.fake.calls)).toHaveLength(1);
    expect(starts(first.fake.calls)[0]).toMatchObject({
      input: 'go on',
      spec: { resumeId: 'fake-a-s0' },
    });
    const second = agentOn(copyDir, { attempts: [oneShot('again')] });
    await collect(second.agent.run({ input: 'again', model: exact(), runId: 'death' }));
    expect(ofType(second.logged, 'run.recovered')).toHaveLength(0);
  });
});

describe('the wake (RFC §13, D4)', () => {
  it('wakes the top session with input, a holder with the note, a child with its undelivered message; another waits for a message', async () => {
    const dir = freshDir();
    new LogBuilder('w1')
      .started({ tools: ['session_message'] })
      .session('top')
      .turn('top', 't1')
      .session('c1', { parent: 'top', prompt: 'do c1' })
      .turn('c1', 'tc1')
      .session('c2', { parent: 'top', prompt: 'do c2' })
      .turn('c2', 'tc2')
      .send('m1', { from: 'top', to: 'c1', text: 'hello c1' })
      .session('h', {
        parent: 'top',
        prompt: 'hold it',
        cell: { harness: 'fake-a', model: 'fake-model-1', effort: 'high' },
      })
      .turn('h', 'th', { outcome: 'aborted' })
      .add('task.created', { taskId: 'k1', title: 'job', status: 'in_progress', by: 'h' })
      .stopped('stopped')
      .write(dir);
    const { agent, fake, logged } = agentOn(dir, {
      attempts: [
        {
          turns: [
            [
              {
                type: 'toolCall',
                name: 'session_message',
                args: { messages: [{ session_id: 'c2', text: 'hello c2' }] },
              },
              ...answer('top one'),
            ],
          ],
        },
        oneShot('h report'),
        oneShot('c1 report'),
        oneShot('c2 report'),
      ],
    });
    const events = await collect(agent.run({ input: 'go on', model: exact(), runId: 'w1' }));
    expect(final(events)).toMatchObject({ type: 'done' });
    const all = starts(fake.calls);
    expect(all.map((s) => [s.input, s.spec.resumeId])).toEqual([
      ['go on', 'top'],
      [RESTART_NOTE, 'h'],
      [messageText('top', 'hello c1'), 'c1'],
      [messageText('top', 'hello c2'), 'c2'],
    ]);
    // A resumed session runs on the cell its session.created recorded (D4, D29 S1).
    expect(all[1]!.spec).toMatchObject({ model: 'fake-model-1', effort: 'high' });
    // No turn() before any session's start; c2 started only once the top session's message reached it.
    for (const session of [0, 1, 2, 3]) {
      const calls = fake.calls.filter((c) => c.session === session).map((c) => c.type);
      expect(calls[0]).toBe('start');
    }
    const delivered = ofType(logged, 'message.delivered').map((d) => d.messageId);
    expect(delivered).toContain('m1');
  });

  it('a top session holding a task gets its input then the note; an unmatched tool.calling reaches it as unknown outcome', async () => {
    const dir = freshDir();
    new LogBuilder('w2')
      .started({ tools: ['task_create'] })
      .session('top')
      .add('turn.started', { sessionId: 'top', turnId: 't1' })
      .add('task.created', { taskId: 'k1', title: 'job', status: 'in_progress', by: 'top' })
      .add('tool.calling', { sessionId: 'top', callId: 'c-9', tool: 'task_create' })
      .add('turn.finished', {
        sessionId: 'top',
        turnId: 't1',
        outcome: 'aborted',
        usage: { input: 0, cached: 0, output: 0 },
        cost: { source: 'unknown' },
      })
      .stopped('stopped')
      .write(dir);
    const { agent, fake } = agentOn(dir, { attempts: [oneShot('resumed')] });
    const events = await collect(agent.run({ input: 'resume', model: exact(), runId: 'w2' }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'resumed' });
    expect(starts(fake.calls).map((s) => s.input)).toEqual([
      text('resume', RESTART_NOTE, unknownOutcome('task_create', 'c-9')),
    ]);
  });

  it('a top session that never started gets one start on the continue’s model, input exactly X, and reaches done', async () => {
    const dir = freshDir();
    const two = (a: FakeAttempt[], b: FakeAttempt[]) =>
      fakeSetup({
        harnesses: [
          { declaration: fakeDeclaration({ id: 'fake-a' }), attempts: a },
          { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: b },
        ],
        config: { eventLog: [eventLogDir(dir)] },
      });
    const run1 = two([failsBeforeAck('auth')], [failsBeforeAck('auth')]);
    const first = await collect(run1.agent.run({ input: 'task', model: 'review', runId: 'ns' }));
    expect(final(first)).toMatchObject({ type: 'error', kind: 'auth' });
    expect(ofType(run1.logged, 'session.created')).toHaveLength(0);
    const run2 = two([], [oneShot('finally')]);
    const events = await collect(
      run2.agent.run({ input: 'X', model: exact('fake-b', 'other-model'), runId: 'ns' }),
    );
    expect(final(events)).toMatchObject({ type: 'done', text: 'finally' });
    expect(run2.fakes[0]!.calls).toHaveLength(0);
    const [start] = starts(run2.fakes[1]!.calls);
    expect(starts(run2.fakes[1]!.calls)).toHaveLength(1);
    expect(start!.input).toBe('X');
    expect(start!.spec.model).toBe('other-model');
    expect(start!.spec).not.toHaveProperty('resumeId');
  });

  it('wakes a session closed at run 1’s run.stopped with a new start on its transcript; the closed session gets no call', async () => {
    const dir = freshDir();
    const setup = agentOn(dir, { attempts: [oneShot('one'), oneShot('two')] });
    await collect(setup.agent.run({ input: 'x', model: exact(), runId: 'again' }));
    const closedAt = setup.fake.calls.length;
    expect(setup.fake.calls.at(-1)).toEqual({ type: 'close', session: 0 });
    const events = await collect(setup.agent.run({ input: 'y', model: exact(), runId: 'again' }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'two' });
    expect(setup.fake.calls.slice(closedAt).filter((c) => c.session === 0)).toHaveLength(0);
    expect(starts(setup.fake.calls)[1]).toMatchObject({
      session: 1,
      input: 'y',
      spec: { resumeId: 'fake-a-s0' },
    });
  });

  it('a resumed start carries the session’s cost so far, the sum of its estimated turn costs (D17)', async () => {
    const dir = freshDir();
    new LogBuilder('cost')
      .started()
      .session('top')
      .turn('top', 't1', { usd: 0.1 })
      .turn('top', 't2')
      .turn('top', 't3', { usd: 0.15 })
      .stopped('stopped')
      .write(dir);
    const { agent, fake } = agentOn(dir, { attempts: [oneShot('again')] });
    await collect(agent.run({ input: 'go on', model: exact(), runId: 'cost' }));
    expect(starts(fake.calls)[0]!.spec).toMatchObject({ resumeId: 'top', costSoFar: 0.25 });
    // A fresh start has no baseline.
    const fresh = agentOn(freshDir(), { attempts: [oneShot('new')] });
    await collect(fresh.agent.run({ input: 'x', model: exact(), runId: 'fresh' }));
    expect(starts(fresh.fake.calls)[0]!.spec).not.toHaveProperty('costSoFar');
  });

  it('replays the terminal set from turn.finished errors alone, {A}, and empties it at run.started', () => {
    const dir = freshDir();
    const file = new LogBuilder('term')
      .started({ harnesses: ['fake-a', 'fake-b'] })
      .session('top')
      .turn('top', 't0')
      .session('A', { parent: 'top', prompt: 'a' })
      .turn('A', 'ta', { outcome: 'error', error: { kind: 'limit', message: 'spent' } })
      .session('B', { parent: 'top', prompt: 'b' })
      .turn('B', 'tb', { outcome: 'aborted' })
      // C's first cell failed before its acknowledgement, by its creator's call: no session, nothing terminal.
      .add('tool.calling', { sessionId: 'top', callId: 'k1', tool: 'session_create' })
      .add('model.attempted', {
        callId: 'k1',
        item: 0,
        harness: 'fake-a',
        model: 'fake-model-1',
        outcome: 'error',
        error: { kind: 'transient', message: 't' },
      })
      .session('C', {
        parent: 'top',
        prompt: 'c',
        cell: { harness: 'fake-b', model: 'fake-model-2' },
      })
      .add('tool.called', { callId: 'k1', ok: true, ms: 1 })
      .turn('C', 'tc')
      .stopped('done')
      .write(dir);
    const { replayed } = replayFile(file);
    expect([...replayed.state.terminal.keys()]).toEqual(['A']);
    apply(replayed.state, {
      seq: replayed.state.lastSeq + 1,
      at: '2026-10-04T00:00:00.000Z',
      runId: 'term',
      type: 'run.started',
      continued: true,
      kind: 'agent',
      harnesses: [],
      tools: [],
      tooling: 'full',
    });
    expect(replayed.state.terminal.size).toBe(0);
  });
});

describe('a woken session whose events end while idle (D4, D29)', () => {
  it('a child resumed carrying m1, whose events end while idle, is resumed again by a later message without m1', async () => {
    const dir = freshDir();
    new LogBuilder('ei1')
      .started({ tools: ['session_message'] })
      .session('top')
      .turn('top', 't1')
      .session('c1', { parent: 'top', prompt: 'do c1' })
      .turn('c1', 'tc1')
      .send('m1', { from: 'top', to: 'c1', text: 'hello c1' })
      .stopped('stopped')
      .write(dir);
    const { agent, fake, logged } = agentOn(dir, {
      attempts: [
        {
          turns: [
            [
              // Messages c1 only once its events have ended: a timer here raced the core.
              { type: 'hold' },
              {
                type: 'toolCall',
                name: 'session_message',
                args: { messages: [{ session_id: 'c1', text: 'again' }] },
              },
              // c1's restarted turn reports before this turn ends.
              { type: 'delay', ms: 40 },
              ...answer('top one'),
            ],
            answer('top two'),
          ],
        },
        { turns: [[...answer('c1 report'), { type: 'endEvents' }]] },
        oneShot('c1 again'),
      ],
      // A runner starved while c1's turn is applied: the order must hold through it.
      config: {
        eventLog: [stallAt((e) => e.type === 'turn.finished' && e.sessionId === 'c1', 80)],
      },
    });
    const { events, done } = reading(agent.run({ input: 'go on', model: exact(), runId: 'ei1' }));
    await releaseAfterClose(fake, { ended: 1, held: 0 });
    await done;
    expect(final(events)).toMatchObject({ type: 'done', text: 'top two' });
    const delivered = ofType(logged, 'message.delivered').map((d) => d.messageId);
    expect(delivered.filter((id) => id === 'm1')).toHaveLength(1);
    const [, first, restart] = starts(fake.calls);
    expect(first).toMatchObject({
      input: messageText('top', 'hello c1'),
      spec: { resumeId: 'c1' },
    });
    // The restart carries the new message alone: m1 was delivered at the first attempt's acknowledgement.
    expect(restart).toMatchObject({
      input: messageText('top', 'again'),
      spec: expect.objectContaining({ resumeId: 'c1' }) as unknown,
    });
  });
});

describe('the wake under the step cap (D27)', () => {
  /** Run 1: the top session ended limit after output with two child reports to it undelivered: 3 steps logged. */
  const reports = (runId: string) =>
    new LogBuilder(runId)
      .started()
      .session('top')
      .turn('top', 't1', { outcome: 'error', error: { kind: 'limit', message: 'spent' } })
      .session('c1', {
        parent: 'top',
        prompt: 'c1',
        cell: { harness: 'fake-a', model: 'fake-model-1', effort: 'high' },
      })
      .turn('c1', 'tc1')
      .send('r1', { from: 'c1', to: 'top', text: 'report one' })
      .session('c2', {
        parent: 'top',
        prompt: 'c2',
        cell: { harness: 'fake-a', model: 'fake-model-1', effort: 'high' },
      })
      .turn('c2', 'tc2')
      .send('r2', { from: 'c2', to: 'top', text: 'report two' })
      .stopped('error');

  it('with two steps left the top session’s start carrying two messages is not made: max_steps', async () => {
    const dir = freshDir();
    reports('cap2').write(dir);
    const { agent, fake, logged } = agentOn(dir, {
      attempts: [oneShot('never')],
      config: { maxSteps: 5 },
    });
    const events = await collect(agent.run({ input: 'go', model: exact(), runId: 'cap2' }));
    expect(final(events)).toMatchObject({
      type: 'error',
      kind: 'max_steps',
      message:
        'run cap2 stopped at maxSteps (5): raise createAgent({ maxSteps }) and continue the run',
    });
    expect(fake.calls).toHaveLength(0);
    expect(ofType(logged, 'run.stopped')).toEqual([expect.objectContaining({ outcome: 'error' })]);
  });

  it('with three steps left it starts, delivers both at output, and ends done with exactly maxSteps steps', async () => {
    const dir = freshDir();
    const file = reports('cap3').write(dir);
    const { agent, fake, logged } = agentOn(dir, {
      attempts: [oneShot('read both')],
      config: { maxSteps: 6 },
    });
    const events = await collect(agent.run({ input: 'go', model: exact(), runId: 'cap3' }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'read both' });
    expect(starts(fake.calls)).toEqual([
      expect.objectContaining({
        input: text('go', messageText('c1', 'report one'), messageText('c2', 'report two')),
        spec: expect.objectContaining({ resumeId: 'top' }) as unknown,
      }),
    ]);
    expect(ofType(logged, 'message.delivered').map((d) => d.messageId)).toEqual(['r1', 'r2']);
    expect(logged.filter((e) => e.type === 'run.stopped' && e.outcome === 'error')).toHaveLength(0);
    const all = readLog(file);
    expect(
      all.filter((e) => e.type === 'turn.started' || e.type === 'message.delivered'),
    ).toHaveLength(6);
    // Delivered beside the attempt's model.attempted ok, before its turn's end.
    const ok = logged.findIndex((e) => e.type === 'model.attempted');
    expect(logged.findIndex((e) => e.type === 'message.delivered')).toBeGreaterThan(ok);
  });
});

describe('a terminal top session and a holder (D4)', () => {
  it('the top session gets input then the report, the holder its message then the note; the holder’s report wakes the top session by turn()', async () => {
    const dir = freshDir();
    new LogBuilder('th')
      .started()
      .session('top')
      .turn('top', 't1', { outcome: 'error', error: { kind: 'limit', message: 'spent' } })
      .session('c1', {
        parent: 'top',
        prompt: 'c1',
        cell: { harness: 'fake-a', model: 'fake-model-1', effort: 'high' },
      })
      .turn('c1', 'tc1')
      .send('r1', { from: 'c1', to: 'top', text: 'c1 report' })
      .session('h', {
        parent: 'top',
        prompt: 'h',
        cell: { harness: 'fake-a', model: 'fake-model-1', effort: 'high' },
      })
      .add('turn.started', { sessionId: 'h', turnId: 'th' })
      .add('task.created', { taskId: 'k1', title: 'job', status: 'in_progress', by: 'h' })
      .send('m1', { from: 'top', to: 'h', text: 'keep going' })
      .add('turn.finished', {
        sessionId: 'h',
        turnId: 'th',
        outcome: 'aborted',
        usage: { input: 0, cached: 0, output: 0 },
        cost: { source: 'unknown' },
      })
      .stopped('error')
      .write(dir);
    const { agent, fake, logged } = fakeSetup({
      harnesses: [
        {
          declaration: fakeDeclaration({ id: 'fake-a', midTurnInput: false }),
          attempts: [
            {
              turns: [
                [
                  { type: 'text', delta: 'top' },
                  { type: 'delay', ms: 10 },
                  { type: 'turnEnd', text: 'top resumed' },
                ],
                answer('top after h'),
              ],
            },
            oneShot('h report'),
          ],
        },
      ],
      config: { tools: [sessionTools, taskTools], eventLog: [eventLogDir(dir)] },
    });
    const events = await collect(agent.run({ input: 'go', model: exact(), runId: 'th' }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'top after h' });
    const all = starts(fake.calls);
    expect(all.map((s) => [s.input, s.spec.resumeId])).toEqual([
      [text('go', messageText('c1', 'c1 report')), 'top'],
      [text(messageText('top', 'keep going'), RESTART_NOTE), 'h'],
    ]);
    const hReport = ofType(logged, 'message.sent').find((m) => m.from === 'h')!;
    expect(fake.callsOf('turn')).toEqual([
      { type: 'turn', session: 0, input: messageText('h', 'h report') },
    ]);
    expect(fake.calls.filter((c) => c.type === 'turn' && c.session === 1)).toHaveLength(0);
    expect(ofType(logged, 'message.delivered').map((d) => d.messageId)).toEqual([
      'r1',
      'm1',
      hReport.messageId,
    ]);
    // r1 is delivered at the top session's acknowledgement, beside its model.attempted ok.
    const topOk = logged.findIndex((e) => e.type === 'model.attempted' && e.sessionId === 'top');
    expect(logged[topOk + 2]).toMatchObject({ type: 'message.delivered', messageId: 'r1' });
    expect(fake.toolResults).toHaveLength(0);
  });
});

describe('continue under the harness’s session ids (D29 S1, S2, S12)', () => {
  const sessionList = { type: 'toolCall' as const, name: 'session_list', args: {} };

  it('tells the creator a session_create left without tool.called has unknown outcome, and starts no child', async () => {
    const dir = freshDir();
    new LogBuilder('u1')
      .started({ tools: ['session_create'] })
      .session('top')
      .add('turn.started', { sessionId: 'top', turnId: 't1' })
      .add('tool.calling', { sessionId: 'top', callId: 'c-1', tool: 'session_create' })
      .add('model.attempted', {
        callId: 'c-1',
        item: 0,
        harness: 'fake-a',
        model: 'fake-model-1',
        outcome: 'error',
        error: { kind: 'transient', message: 'x' },
      })
      .write(dir);
    const { agent, fake } = agentOn(dir, {
      attempts: [oneShot('again')],
      config: { tools: [sessionTools] },
    });
    const events = await collect(agent.run({ input: 'go', model: exact(), runId: 'u1' }));
    expect(final(events)).toMatchObject({ type: 'done' });
    expect(starts(fake.calls).map((s) => s.input)).toEqual([
      text('go', unknownOutcome('session_create', 'c-1')),
    ]);
  });

  it('shows a batch’s child acknowledged before the death in session_list, and reports the call the same way', async () => {
    const dir = freshDir();
    new LogBuilder('u2')
      .started({ tools: ['session_create', 'session_list'] })
      .session('top')
      .add('turn.started', { sessionId: 'top', turnId: 't1' })
      .add('tool.calling', { sessionId: 'top', callId: 'c-2', tool: 'session_create' })
      .session('kid', {
        parent: 'top',
        prompt: 'p',
        cell: { harness: 'fake-a', model: 'fake-model-1' },
      })
      .add('turn.started', { sessionId: 'kid', turnId: 'k1' })
      .write(dir);
    const { agent, fake } = agentOn(dir, {
      attempts: [{ turns: [[sessionList, ...answer('listed')]] }],
      config: { tools: [sessionTools] },
    });
    await collect(agent.run({ input: 'go', model: exact(), runId: 'u2' }));
    expect(starts(fake.calls)[0]!.input).toEqual(
      text('go', unknownOutcome('session_create', 'c-2')),
    );
    const listed = fake.toolResults.find((r) => r.name === 'session_list')!.result.text;
    expect(JSON.parse(listed)).toMatchObject({
      sessions: [{ session_id: 'top' }, { session_id: 'kid', status: 'idle' }],
    });
  });

  it('a session_create pending when stop() was called reaches its creator as unknown outcome on continue', async () => {
    const dir = freshDir();
    const first = agentOn(dir, {
      attempts: [
        {
          turns: [
            [
              {
                type: 'toolCall',
                name: 'session_create',
                args: { sessions: [{ prompt: 'a', model: 'review' }] },
              },
              ...answer('t'),
            ],
          ],
        },
        { gate: 'manual', turns: [answer('never')] },
        oneShot('second run'),
      ],
      config: { tools: [sessionTools] },
    });
    const run = first.agent.run({ input: 'x', model: exact(), runId: 'pend' });
    const { done } = reading(run);
    await waitFor(() => starts(first.fake.calls).length === 2, 'the child start');
    await run.stop({ timeoutMs: 0 });
    await done;
    const callId = ofType(first.logged, 'tool.calling')[0]!.callId;
    await collect(first.agent.run({ input: 'y', model: exact(), runId: 'pend' }));
    expect(starts(first.fake.calls)[2]!.input).toEqual(
      text('y', unknownOutcome('session_create', callId)),
    );
  });

  it('a resumed start acknowledging another id is a failed resume of kind unknown, which ends the run for a top session', async () => {
    const dir = freshDir();
    new LogBuilder('u3').started().session('top').turn('top', 't1').stopped().write(dir);
    const { agent, logged } = agentOn(dir, {
      attempts: [{ sessionId: 'someone-else', turns: [answer('x')] }],
    });
    const events = await collect(agent.run({ input: 'go', model: exact(), runId: 'u3' }));
    expect(ofType(logged, 'model.attempted').at(-1)).toMatchObject({
      outcome: 'error',
      sessionId: 'top',
      error: { kind: 'unknown' },
    });
    expect(ofType(logged, 'session.created')).toHaveLength(0);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'unknown' });
  });

  it('a resumed child whose start fails transient before its acknowledgement is error, its creator told "when its transcript was resumed", and the run reaches quiet', async () => {
    const dir = freshDir();
    new LogBuilder('u4')
      .started({ tools: ['session_create'] })
      .session('top')
      .turn('top', 't1')
      .session('c1', {
        parent: 'top',
        prompt: 'p',
        cell: { harness: 'fake-a', model: 'fake-model-1' },
      })
      .turn('c1', 'k1')
      .send('m1', { from: 'top', to: 'c1', text: 'more' })
      .stopped()
      .write(dir);
    const { agent, fake } = agentOn(dir, {
      attempts: [{ turns: [answer('top again'), answer('told')] }, failsBeforeAck('transient')],
    });
    const events = await collect(agent.run({ input: 'go', model: exact(), runId: 'u4' }));
    expect(final(events)).toMatchObject({ type: 'done' });
    expect(starts(fake.calls)).toHaveLength(2);
    expect(starts(fake.calls)[1]!.spec.resumeId).toBe('c1');
    const log = readLog(logPath(dir, 'u4'));
    const report = ofType(log, 'message.sent').find((e) => e.from === 'c1')!;
    expect(report.text).toBe(
      'Session c1 failed on a vendor error (a server error, overload or lost connection) when its transcript was resumed; create a new session.',
    );
    expect(replayTerminal(log).get('c1')).toMatchObject({ kind: 'transient' });
  });

  it('the breaker skip of a resumed child’s harness logs harness.skipped{sessionId}, makes no start, and the child is error with the reset time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-05T00:00:00.000Z'));
    const until = '2026-10-05T03:00:00.000Z';
    const dir = freshDir();
    new LogBuilder('u5')
      .started({ harnesses: ['fake-a', 'fake-b'], tools: ['session_create'] })
      .session('top')
      .turn('top', 't1')
      .session('c1', {
        parent: 'top',
        prompt: 'p',
        cell: { harness: 'fake-b', model: 'fake-model-2' },
      })
      .turn('c1', 'k1')
      .send('m1', { from: 'top', to: 'c1', text: 'more' })
      .stopped()
      .write(dir);
    trip('fake-b', 'subscription', until);
    const { agent, fakes } = agentOn(dir, {
      harnesses: [
        {
          declaration: fakeDeclaration({ id: 'fake-a' }),
          attempts: [{ turns: [answer('a'), answer('b')] }],
        },
        { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: [] },
      ],
    });
    await collect(agent.run({ input: 'go', model: exact(), runId: 'u5' }));
    const log = readLog(logPath(dir, 'u5'));
    expect(ofType(log, 'harness.skipped')).toEqual([
      expect.objectContaining({ harness: 'fake-b', sessionId: 'c1', until }),
    ]);
    expect(fakes[1]!.callsOf('start')).toHaveLength(0);
    const report = ofType(log, 'message.sent').find((e) => e.from === 'c1')!;
    expect(report.text).toBe(
      `Session c1 hit its harness's usage limit, which resets at ${until}; create a new session.`,
    );
    expect(replayTerminal(log).get('c1')).toMatchObject({ kind: 'limit', resetsAt: until });
  });

  it('a top session’s failed resume ends the run through the routine with that error', async () => {
    const dir = freshDir();
    new LogBuilder('u6').started().session('top').turn('top', 't1').stopped().write(dir);
    const { agent } = agentOn(dir, { attempts: [failsBeforeAck('invalid')] });
    const events = await collect(agent.run({ input: 'go', model: exact(), runId: 'u6' }));
    expect(ofType(events, 'run.stopped')).toEqual([
      expect.objectContaining({
        outcome: 'error',
        error: expect.objectContaining({ kind: 'invalid' }) as unknown,
      }),
    ]);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'invalid' });
  });
});

function replayTerminal(log: readonly LogEvent[]) {
  const state = emptyState();
  for (const event of log) apply(state, event);
  return state.terminal;
}
