// The core against a raw harness that breaks the fake's ordering guarantees: what an adapter may do by mistake.
import * as fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentFrom } from '../../src/agent.js';
import { resetBreaker } from '../../src/breaker.js';
import type { HarnessEvent, HarnessSession, SessionSpec, ToolResult } from '../../src/contracts.js';
import { AgentError } from '../../src/errors.js';
import type { LogEvent, RunStreamEvent } from '../../src/events.js';
import { onEvent, type EventSink } from '../../src/log.js';
import { eventLogDir } from '../../src/log.server.js';
import { EventQueue } from '../../src/queue.js';
import { settleAll } from '../../src/run.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import { defineTool, type ToolDefinition } from '../../src/tools/presets.js';
import { collect, exact, final, hostInternals } from '../fake/agent.js';
import { fakeRegistry } from '../fake/registry.js';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, appendFileSync: vi.fn(actual.appendFileSync) };
});

const real = await vi.importActual<typeof fs>('node:fs');
const scratch = mkdtempSync(join(tmpdir(), 'agent-run-edges-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

afterEach(() => {
  resetBreaker();
  vi.mocked(fs.appendFileSync).mockImplementation(real.appendFileSync);
});

const zero = { input: 0, cached: 0, output: 0 };
const end = (text: string): HarnessEvent => ({
  type: 'turnEnd',
  text,
  usage: zero,
  cost: { source: 'unknown' },
  continues: false,
});

type Script = (queue: EventQueue<HarnessEvent>, spec: SessionSpec) => Promise<void> | void;

/** An agent on one raw harness, `fake-r`, whose session plays `script` and then ends its events. */
function rawAgent(
  script: Script,
  session: Partial<HarnessSession> = {},
  extra: { tools?: ToolDefinition[]; eventLog?: EventSink[] } = {},
) {
  const logged: LogEvent[] = [];
  const registry = fakeRegistry({
    harnesses: [fakeDeclaration({ id: 'fake-r' })],
    adapters: {
      'fake-r': () => ({
        start: (spec) => {
          const queue = new EventQueue<HarnessEvent>();
          void (async () => {
            await script(queue, spec);
            queue.end();
          })();
          return {
            events: queue,
            message: () => Promise.resolve(false),
            turn: () => undefined,
            interrupt: () => queue.end(),
            kill: () => queue.end(),
            close: () => Promise.resolve(),
            ...session,
          };
        },
      }),
    },
  });
  const agent = createAgentFrom(
    registry,
    {
      harnesses: { 'fake-r': { auth: 'subscription' } },
      tools: extra.tools ?? [echo],
      eventLog: [onEvent((event) => logged.push(event)), ...(extra.eventLog ?? [])],
    },
    hostInternals,
  );
  return { agent, logged };
}

const echo = defineTool({
  name: 'echo',
  description: 'echo',
  input: { type: 'object' },
  handler: (args) => (args as { value?: unknown }).value,
});

const texts = (events: RunStreamEvent[]) =>
  events.flatMap((e) => (e.type === 'text' ? [e.delta] : []));

describe('a harness that skips acknowledged (D29 S1)', () => {
  it('refuses a turn end with no acknowledged before it: unknown, its text never streamed', async () => {
    const { agent, logged } = rawAgent((q) => {
      q.push({ type: 'text', delta: 'a' });
      q.push(end('a'));
    });
    const events = await collect(agent.run({ input: 'x', model: exact('fake-r') }));
    expect(texts(events)).toEqual([]);
    expect(final(events)).toMatchObject({ type: 'error', kind: 'unknown' });
    expect(logged.some((e) => e.type === 'session.created')).toBe(false);
  });
});

describe('a session whose events end without a result', () => {
  it('before output: unknown, logged as the attempt’s error', async () => {
    const { agent, logged } = rawAgent(() => undefined);
    const events = await collect(agent.run({ input: 'x', model: exact('fake-r') }));
    expect(final(events)).toMatchObject({
      type: 'error',
      kind: 'unknown',
      message: 'the session ended without a result',
    });
    const attempted = logged.find((e) => e.type === 'model.attempted');
    expect(attempted).toMatchObject({ outcome: 'error', harness: 'fake-r', model: 'fake-model' });
    expect(attempted).not.toHaveProperty('category');
    expect(attempted).not.toHaveProperty('effort');
  });

  it('mid-turn: the turn finishes in error unknown and the run stops', async () => {
    const { agent, logged } = rawAgent((q) => {
      q.push({ type: 'acknowledged', sessionId: 't' });
      q.push({ type: 'text', delta: 'partial' });
    });
    const events = await collect(agent.run({ input: 'x', model: exact('fake-r') }));
    expect(final(events)).toMatchObject({ type: 'error', kind: 'unknown' });
    expect(logged.find((e) => e.type === 'turn.finished')).toMatchObject({
      outcome: 'error',
      cost: { source: 'unknown' },
    });
  });

  it('a second acknowledged changes nothing', async () => {
    const { agent, logged } = rawAgent((q) => {
      q.push({ type: 'acknowledged', sessionId: 't1' });
      q.push({ type: 'acknowledged', sessionId: 't2' });
      q.push(end('ok'));
    });
    expect(final(await collect(agent.run({ input: 'x', model: exact('fake-r') })))).toMatchObject({
      type: 'done',
    });
    expect(logged.filter((e) => e.type === 'session.created')).toEqual([
      expect.objectContaining({ sessionId: 't1' }),
    ]);
  });
});

describe('close() that throws synchronously (D20)', () => {
  it('is logged as session.closeFailed, an Error or not, and the run still ends done', async () => {
    for (const thrown of [new Error('sync boom'), 'plain boom']) {
      const { agent, logged } = rawAgent(
        (q) => {
          q.push({ type: 'acknowledged', sessionId: 't' });
          q.push(end('ok'));
        },
        {
          close: () => {
            // eslint-disable-next-line @typescript-eslint/only-throw-error -- an adapter that throws a non-Error, on purpose
            throw thrown;
          },
        },
      );
      expect(final(await collect(agent.run({ input: 'x', model: exact('fake-r') })))).toMatchObject(
        { type: 'done' },
      );
      expect(logged.find((e) => e.type === 'session.closeFailed')).toMatchObject({
        error: thrown instanceof Error ? 'sync boom' : 'plain boom',
      });
    }
  });
});

describe('our tools from a raw harness (D13)', () => {
  it('answers an unknown tool, a non-string result, an undefined result, and a call after the turn', async () => {
    const results: ToolResult[] = [];
    let late: Promise<ToolResult> | undefined;
    const { agent, logged } = rawAgent(async (q, spec) => {
      q.push({ type: 'acknowledged', sessionId: 't' });
      results.push(await spec.tools.call({ callId: 'c1', name: 'nope', args: {} }));
      results.push(
        await spec.tools.call({ callId: 'c2', name: 'echo', args: { value: { n: 1 } } }),
      );
      results.push(await spec.tools.call({ callId: 'c3', name: 'echo', args: {} }));
      q.push(end('ok'));
      late = spec.tools.call({ callId: 'c4', name: 'echo', args: { value: 'late' } });
    });
    expect(final(await collect(agent.run({ input: 'x', model: exact('fake-r') })))).toMatchObject({
      type: 'done',
    });
    expect(results).toEqual([
      { ok: false, text: "unknown tool 'nope'" },
      { ok: true, text: '{"n":1}' },
      { ok: true, text: '' },
    ]);
    expect(await late).toEqual({ ok: false, text: 'the turn has ended' });
    expect(
      logged
        .filter((e) => e.type === 'tool.calling')
        .map((e) => e.type === 'tool.calling' && e.callId),
    ).toEqual(['c1', 'c2', 'c3']);
  });
});

describe('an error before output on an exact model with no effort', () => {
  it('logs the attempt without category or effort and lists it in the final error', async () => {
    const { agent } = rawAgent((q) =>
      q.push({ type: 'error', error: new AgentError('refusal', 'no') }),
    );
    const events = await collect(agent.run({ input: 'x', model: exact('fake-r') }));
    expect(final(events)).toEqual({
      type: 'error',
      kind: 'refusal',
      message: 'no',
      attempts: [
        { harness: 'fake-r', model: 'fake-model', error: { kind: 'refusal', message: 'no' } },
      ],
    });
  });
});

describe('a session whose events iterator throws', () => {
  it('fails the attempt as unknown, naming the harness, instead of hanging the run', async () => {
    const registry = fakeRegistry({
      harnesses: [fakeDeclaration({ id: 'fake-r' })],
      adapters: {
        'fake-r': () => ({
          start: () => ({
            events: (async function* (): AsyncIterable<HarnessEvent> {
              await Promise.resolve();
              yield { type: 'acknowledged', sessionId: 't' };
              throw new Error('adapter bug');
            })(),
            message: () => Promise.resolve(false),
            turn: () => undefined,
            interrupt: () => undefined,
            kill: () => undefined,
            close: () => Promise.resolve(),
          }),
        }),
      },
    });
    const agent = createAgentFrom(
      registry,
      { harnesses: { 'fake-r': { auth: 'subscription' } } },
      hostInternals,
    );
    expect(final(await collect(agent.run({ input: 'x', model: exact('fake-r') })))).toMatchObject({
      type: 'error',
      kind: 'unknown',
      message: 'fake-r session failed: adapter bug',
    });
  });
});

describe('settleAll: the final event waits for every close() (D20)', () => {
  it('awaits a close() pushed while the wait is pending', async () => {
    const order: string[] = [];
    const closes: Promise<void>[] = [];
    let releaseLate!: () => void;
    const late = (async () => {
      await new Promise<void>((resolve) => {
        releaseLate = resolve;
      });
      order.push('late settled');
    })();
    closes.push(
      (async () => {
        await Promise.resolve();
        order.push('first settled');
        closes.push(late);
        setTimeout(releaseLate, 20);
      })(),
    );
    await settleAll(closes);
    order.push('waited');
    expect(order).toEqual(['first settled', 'late settled', 'waited']);
  });

  it('returns at once for no close()', async () => {
    await expect(settleAll([])).resolves.toBeUndefined();
  });
});

describe('text after a failed append (D29)', () => {
  // Appends: run.started, session.created, model.attempted, turn.started; `early` streams after the fourth.
  const early = (dir: string) =>
    rawAgent(
      (q) => {
        q.push({ type: 'acknowledged', sessionId: 't' });
        q.push({ type: 'text', delta: 'early' });
        q.push(end('early'));
      },
      {},
      { eventLog: [eventLogDir(dir)] },
    );

  it('is streamed when every append writes', async () => {
    const { agent } = early(join(scratch, 'flush-clean'));
    const events = await collect(agent.run({ input: 'x', model: exact('fake-r'), runId: 'f0' }));
    expect(texts(events)).toEqual(['early']);
    expect(final(events)).toMatchObject({ type: 'done' });
  });

  for (const n of [2, 3, 4]) {
    it(`is not streamed when append ${n} fails`, async () => {
      const dir = join(scratch, `flush-${n}`);
      const { agent } = early(dir);
      let count = 0;
      vi.mocked(fs.appendFileSync).mockImplementation(
        (...args: Parameters<typeof fs.appendFileSync>) => {
          count += 1;
          if (count === n) throw new Error('ENOSPC: no space left on device');
          real.appendFileSync(...args);
        },
      );
      const events = await collect(
        agent.run({ input: 'x', model: exact('fake-r'), runId: `f${n}` }),
      );
      expect(texts(events)).toEqual([]);
      expect(final(events)).toMatchObject({ type: 'error', kind: 'unknown' });
    });
  }
});
