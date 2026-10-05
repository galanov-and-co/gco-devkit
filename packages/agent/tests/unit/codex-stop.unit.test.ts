// Codex's stop, kill and close (phase-4-codex.md step 12, D20): `turn/interrupt` under a 5 s timeout and then SIGKILL,
// `close()` by stdin EOF and then SIGKILL, and a stop before `turn/start` that sends nothing further. Only
// `setTimeout`/`clearTimeout` are faked; the scripted server answers on microtasks, which `flush` drains.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HarnessEvent } from '../../src/contracts.js';
import { STOP_TIMEOUT_MS } from '../../src/harnesses/codex/adapter.js';
import { flush, HANG, HAPPY, THREAD, TURN } from '../fake/codex-server.js';
import { codexSpec, completed, onThread, startCodex } from '../fake/codex-session.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

const kinds = (events: HarnessEvent[]): string[] =>
  events.map((event) => (event.type === 'error' ? `error ${event.error.kind}` : event.type));

/** A session whose `turn/start` is out and whose turn has its id. */
async function inTurn(script = HAPPY) {
  const started = startCodex(codexSpec(), 'hi', { script });
  await flush(5);
  expect(started.server().methods()).toContain('turn/start');
  return started;
}

describe('interrupt (D20)', () => {
  it('is 5 s', () => {
    expect(STOP_TIMEOUT_MS).toBe(5000);
  });

  it('sends turn/interrupt with the turn’s id, and kills a server that never answers at 5 s', async () => {
    const started = await inTurn({ ...HAPPY, 'turn/interrupt': HANG });
    started.session.interrupt();
    await flush(3);
    expect(started.server().paramsOf('turn/interrupt')).toEqual([
      { threadId: THREAD, turnId: TURN },
    ]);
    vi.advanceTimersByTime(STOP_TIMEOUT_MS - 1);
    await flush(3);
    expect(started.server().killed).toBe(false);
    vi.advanceTimersByTime(1);
    await flush(3);
    expect(started.server().killed).toBe(true);
  });

  it('an interrupted turn ends aborted and cancels the kill', async () => {
    const started = await inTurn();
    started.session.interrupt();
    await flush(3);
    started.server().emit('turn/completed', completed('interrupted'));
    await flush(3);
    expect(kinds(started.events)).toEqual(['acknowledged', 'error aborted']);
    vi.advanceTimersByTime(STOP_TIMEOUT_MS * 2);
    await flush(3);
    expect(started.server().killed).toBe(false);
  });

  it('a confirmed interrupt whose background clean hangs is killed at 5 s from interrupt(), and ends aborted', async () => {
    const started = await inTurn({ ...HAPPY, 'thread/backgroundTerminals/clean': HANG });
    started.session.interrupt();
    await flush(3);
    vi.advanceTimersByTime(1000);
    started.server().emit('turn/completed', completed('interrupted'));
    await flush(3);
    expect(started.server().methods().at(-1)).toBe('thread/backgroundTerminals/clean');
    vi.advanceTimersByTime(STOP_TIMEOUT_MS - 1000 - 1);
    await flush(3);
    expect(started.server().killed).toBe(false);
    expect(kinds(started.events)).toEqual(['acknowledged']);
    vi.advanceTimersByTime(1);
    await flush(5);
    expect(started.server().killed).toBe(true);
    expect(kinds(started.events)).toEqual(['acknowledged', 'error aborted']);
  });

  it('a completed turn whose background clean hangs ends at 5 s, with no kill', async () => {
    const started = await inTurn({ ...HAPPY, 'thread/backgroundTerminals/clean': HANG });
    started.server().emit('turn/completed', completed('completed'));
    await flush(3);
    vi.advanceTimersByTime(STOP_TIMEOUT_MS - 1);
    await flush(3);
    expect(kinds(started.events)).toEqual(['acknowledged']);
    vi.advanceTimersByTime(1);
    await flush(3);
    expect(kinds(started.events)).toEqual(['acknowledged', 'turnEnd']);
    vi.advanceTimersByTime(STOP_TIMEOUT_MS * 2);
    await flush(3);
    expect(started.server().killed).toBe(false);
  });

  it('an exit not from kill() during a completed turn’s hung clean ends the turn, then is the session’s transient error', async () => {
    const started = await inTurn({ ...HAPPY, 'thread/backgroundTerminals/clean': HANG });
    started.server().emit('turn/completed', completed('completed'));
    await flush(3);
    vi.advanceTimersByTime(1000);
    started.server().exit(null, 'SIGKILL');
    await flush(5);
    expect(kinds(started.events)).toEqual(['acknowledged', 'turnEnd', 'error transient']);
    expect(started.events.at(-1)).toMatchObject({
      error: { message: 'the Codex app-server exited (signal SIGKILL)' },
    });
    expect(
      started
        .server()
        .methods()
        .filter((method) => method === 'turn/start'),
    ).toHaveLength(1);
  });

  it('an exit during the hung clean of a completed turn with an unanswered steer ends the turn plainly, then transient', async () => {
    const started = await inTurn({ ...HAPPY, 'thread/backgroundTerminals/clean': HANG });
    expect(await started.session.message('more')).toBe(true);
    started.server().emit('turn/completed', completed('completed'));
    await flush(3);
    started.server().exit(null, 'SIGKILL');
    await flush(5);
    expect(kinds(started.events)).toEqual(['acknowledged', 'turnEnd', 'error transient']);
    expect(started.events.find((event) => event.type === 'turnEnd')).toMatchObject({
      continues: false,
    });
    expect(started.server().paramsOf('turn/start')).toHaveLength(1);
  });

  it('a clean that answers leaves no timer behind, and a later exit is the session’s transient error', async () => {
    const started = await inTurn();
    started.server().emit('turn/completed', completed('completed'));
    await flush(5);
    expect(kinds(started.events)).toEqual(['acknowledged', 'turnEnd']);
    expect(vi.getTimerCount()).toBe(0);
    started.server().exit(null, 'SIGKILL');
    await flush(3);
    expect(kinds(started.events)).toEqual(['acknowledged', 'turnEnd', 'error transient']);
  });

  it('a second interrupt sends no second turn/interrupt', async () => {
    const started = await inTurn({ ...HAPPY, 'turn/interrupt': HANG });
    started.session.interrupt();
    started.session.interrupt();
    await flush(3);
    expect(started.server().paramsOf('turn/interrupt')).toHaveLength(1);
  });

  it.each(['TurnStartResponse.turn.id', 'turn/started'])(
    'before the id, sends turn/interrupt once %s gives it',
    async (source) => {
      const started = startCodex(codexSpec(), 'hi', {
        script: { ...HAPPY, 'turn/interrupt': HANG },
        setup: (server) => {
          if (source === 'turn/started') server.answer('turn/start', HANG);
          else server.hold('turn/start');
        },
      });
      await flush(5);
      expect(started.server().methods()).toContain('turn/start');
      started.session.interrupt();
      await flush(3);
      expect(started.server().paramsOf('turn/interrupt')).toEqual([]);
      if (source === 'turn/started')
        started
          .server()
          .emit(
            'turn/started',
            onThread({ turn: { id: 'turn-x', status: 'inProgress', items: [] } }),
          );
      else started.server().release('turn/start');
      await flush(3);
      expect(started.server().paramsOf('turn/interrupt')).toEqual([
        { threadId: THREAD, turnId: source === 'turn/started' ? 'turn-x' : TURN },
      ]);
    },
  );

  it('an id that arrives at 3 s and an interrupt never answered: killed at 5 s from interrupt(), not at 8 s', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      script: { ...HAPPY, 'turn/start': HANG, 'turn/interrupt': HANG },
    });
    await flush(5);
    started.session.interrupt();
    vi.advanceTimersByTime(3000);
    started
      .server()
      .emit('turn/started', onThread({ turn: { id: TURN, status: 'inProgress', items: [] } }));
    await flush(3);
    expect(started.server().paramsOf('turn/interrupt')).toHaveLength(1);
    vi.advanceTimersByTime(1999);
    await flush(3);
    expect(started.server().killed).toBe(false);
    vi.advanceTimersByTime(1);
    await flush(3);
    expect(started.server().killed).toBe(true);
  });

  it('a turn whose id never arrives is killed at 5 s, with no turn/interrupt sent', async () => {
    const started = startCodex(codexSpec(), 'hi', { script: { ...HAPPY, 'turn/start': HANG } });
    await flush(5);
    started.session.interrupt();
    vi.advanceTimersByTime(STOP_TIMEOUT_MS);
    await flush(3);
    expect(started.server().killed).toBe(true);
    expect(started.server().methods()).not.toContain('turn/interrupt');
    expect(kinds(started.events)).toEqual(['acknowledged', 'error transient']);
  });
});

describe('a stop before turn/start sends nothing further (D20)', () => {
  it.each([
    ['initialize', ['account/read', 'initialized', 'thread/start', 'turn/start']],
    ['account/read', ['thread/start', 'thread/resume', 'turn/start', 'model/list']],
    ['model/list', ['thread/start', 'thread/resume', 'turn/start', 'config/read']],
    ['config/read', ['thread/start', 'thread/resume', 'turn/start']],
  ])(
    'an interrupt while %s is held: no thread/start, no turn/start, no acknowledgement',
    async (held, absent) => {
      const started = startCodex(codexSpec(), 'hi', { setup: (server) => server.hold(held) });
      await flush(5);
      expect(started.server().holding(held)).toBe(true);
      started.session.interrupt();
      started.server().release(held);
      await new Promise((resolve) => setImmediate(resolve));
      await flush(3);
      for (const method of absent) expect(started.server().methods()).not.toContain(method);
      expect(kinds(started.events)).toEqual(['error aborted']);
    },
  );

  it.each([
    ['thread/start', codexSpec()],
    ['thread/resume', codexSpec({ resumeId: THREAD })],
  ])('an interrupt while %s is held: no turn/start, no acknowledgement', async (held, spec) => {
    const started = startCodex(spec, 'hi', { setup: (server) => server.hold(held) });
    await flush(5);
    expect(started.server().holding(held)).toBe(true);
    started.session.interrupt();
    started.server().release(held);
    await new Promise((resolve) => setImmediate(resolve));
    await flush(3);
    expect(started.server().methods()).not.toContain('turn/start');
    expect(kinds(started.events)).toEqual(['error aborted']);
  });

  it('a kill while thread/start is held: killed at once, no turn/start, no acknowledgement', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      setup: (server) => server.hold('thread/start'),
    });
    await flush(5);
    started.session.kill();
    await flush(3);
    expect(started.server().killed).toBe(true);
    expect(started.server().methods()).not.toContain('turn/start');
    expect(kinds(started.events)).toEqual(['error aborted']);
  });
});

describe('kill and close (D20)', () => {
  it('kill() sends SIGKILL at once', async () => {
    const started = await inTurn();
    started.session.kill();
    expect(started.server().killed).toBe(true);
    await flush(3);
    expect(started.done()).toBe(true);
  });

  it('close() ends stdin and resolves when the server exits on it', async () => {
    const started = await inTurn();
    const closing = started.session.close();
    expect(started.server().stdinEnded).toBe(true);
    await closing;
    await flush(2);
    expect(started.server().killed).toBe(false);
    expect(started.done()).toBe(true);
    expect(kinds(started.events)).toEqual(['acknowledged']);
  });

  it('close() sends SIGKILL to a server that has not exited 5 s after its stdin ended', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      setup: (server) => {
        server.exitOnEof = false;
      },
    });
    await flush(5);
    let closed = false;
    const closing = started.session.close().then(() => {
      closed = true;
      return undefined;
    });
    expect(started.server().stdinEnded).toBe(true);
    vi.advanceTimersByTime(STOP_TIMEOUT_MS - 1);
    await flush(3);
    expect(started.server().killed).toBe(false);
    expect(closed).toBe(false);
    vi.advanceTimersByTime(1);
    await closing;
    expect(started.server().killed).toBe(true);
  });

  it('close() on a killed session resolves at once, ending no stdin', async () => {
    const started = await inTurn();
    started.session.kill();
    await started.session.close();
    expect(started.server().stdinEnded).toBe(false);
  });

  it('close() twice returns the same promise', async () => {
    const started = await inTurn();
    const first = started.session.close();
    expect(started.session.close()).toBe(first);
    await first;
  });

  it('a session after close refuses input', async () => {
    const started = await inTurn();
    const closing = started.session.close();
    expect(await started.session.message('more')).toBe(false);
    started.session.turn('again');
    await closing;
    expect(started.server().paramsOf('turn/start')).toHaveLength(1);
  });

  it('runs one app-server per session', async () => {
    const started = await inTurn();
    const second = started.again(codexSpec(), 'two');
    await flush(5);
    expect(second.server()).not.toBe(started.server());
    expect(started.server().paramsOf('turn/start')).toHaveLength(1);
    expect(second.server().paramsOf('turn/start')).toHaveLength(1);
  });
});
