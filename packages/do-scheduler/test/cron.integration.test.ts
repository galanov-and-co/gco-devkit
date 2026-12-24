/**
 * Scope "cron": repeating tasks on five-field UTC cron expressions, parsed by `cron-parser` inside workerd, with `H`
 * seeded per object, task and ref. The first block covers parsing: the parser and its `luxon` dependency load and run in
 * workerd, the same seed gives the same time on every parse, and a six-field expression is refused.
 */
import { runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hashSeed, nextMatch } from '../src/cron.js';
import { failSwitch, journal } from './fixture/worker.ts';
import {
  MINUTE,
  T0,
  freshObject,
  inObject,
  rows,
  startClock,
  stopClock,
  userTables,
} from './helpers.ts';
import type { Stub } from './helpers.ts';

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A Sunday at midnight UTC, on no cron match boundary but the obvious ones. */
const START = Date.UTC(2030, 0, 6, 0, 0, 0);

/** The next `count` matches after `after`, each taken from a fresh parse after the previous one. */
function matches(expression: string, seed: string, after: number, count: number): number[] {
  const found: number[] = [];
  let from = after;
  for (let index = 0; index < count; index++) {
    from = nextMatch(expression, seed, from);
    found.push(from);
  }
  return found;
}

function minuteOf(time: number): number {
  return new Date(time).getUTCMinutes();
}

const SEED = hashSeed('a'.repeat(64), 'digest', 'user-1');

describe('cron: parsing', () => {
  it('parses in workerd: the next match of a plain expression is the next minute that matches, in UTC', () => {
    expect(nextMatch('30 3 * * *', SEED, START)).toBe(START + 3 * HOUR + 30 * MINUTE);
    expect(nextMatch('* * * * *', SEED, START)).toBe(START + MINUTE);
  });

  it('gives the next match strictly after the time it is given, even when that time is a match', () => {
    const atMatch = START + 3 * HOUR + 30 * MINUTE;
    expect(nextMatch('30 3 * * *', SEED, atMatch)).toBe(atMatch + DAY);
    expect(nextMatch('30 3 * * *', SEED, atMatch - 1)).toBe(atMatch);
  });

  it('gives `H` the same value on every parse with the same seed', () => {
    const first = nextMatch('H * * * *', SEED, START);
    for (let parse = 0; parse < 5; parse++) {
      expect(nextMatch('H * * * *', SEED, START)).toBe(first);
    }
  });

  it('gives `H` different values across seeds', () => {
    const minutes = new Set(
      Array.from({ length: 20 }, (_, index) =>
        minuteOf(nextMatch('H * * * *', hashSeed(`object-${String(index)}`, 'digest', ''), START)),
      ),
    );
    expect(minutes.size).toBeGreaterThan(1);
  });

  it('refuses a six-field expression, one with a seconds field', () => {
    expect(() => nextMatch('0 * * * * *', SEED, START)).toThrow(TypeError);
    expect(() => nextMatch('0 * * * * *', SEED, START)).toThrow(/five fields/);
  });
});

describe('cron: expressions', () => {
  // Fixed seeds, as fixed object ids, tasks and refs give.
  const seeds = Array.from({ length: 20 }, (_, index) =>
    hashSeed(`fixed-object-${String(index)}`, 'sync', 'repo-1'),
  );

  it("`H/5 * * * *` runs every 5 minutes at the object's own offset", () => {
    const offsets = new Set<number>();
    for (const seed of seeds) {
      const times = matches('H/5 * * * *', seed, START, 4);
      const offset = minuteOf(times[0] ?? 0) % 5;
      offsets.add(offset);
      expect(times.map((time) => time - (times[0] ?? 0))).toEqual([
        0,
        5 * MINUTE,
        10 * MINUTE,
        15 * MINUTE,
      ]);
      for (const time of times) {
        expect(minuteOf(time) % 5).toBe(offset);
      }
    }
    expect(offsets.size).toBeGreaterThan(1);
  });

  it('`H(0-29) 3 * * *` runs daily at one minute between 03:00 and 03:29', () => {
    const minutes = new Set<number>();
    for (const seed of seeds) {
      const times = matches('H(0-29) 3 * * *', seed, START, 3);
      const first = times[0] ?? 0;
      expect(new Date(first).getUTCHours()).toBe(3);
      expect(minuteOf(first)).toBeGreaterThanOrEqual(0);
      expect(minuteOf(first)).toBeLessThanOrEqual(29);
      expect(times).toEqual([first, first + DAY, first + 2 * DAY]);
      minutes.add(minuteOf(first));
    }
    expect(minutes.size).toBeGreaterThan(1);
  });

  it('`0 0 1 * *` runs at that time everywhere', () => {
    for (const seed of seeds) {
      expect(matches('0 0 1 * *', seed, START, 2)).toEqual([
        Date.UTC(2030, 1, 1),
        Date.UTC(2030, 2, 1),
      ]);
    }
  });

  it('refuses a predefined expression and one the parser rejects', () => {
    expect(() => nextMatch('@daily', SEED, START)).toThrow(/five fields/);
    expect(() => nextMatch('61 * * * *', SEED, START)).toThrow(/does not parse/);
  });
});

function alarmOf(stub: Stub): Promise<number | null> {
  return inObject(stub, (_instance, state) => state.storage.getAlarm());
}

/** The task's seed in the object `stub` names, as the scheduler builds it. */
function seedIn(stub: Stub, task: string, ref: string): string {
  return hashSeed(stub.id.toString(), task, ref);
}

describe('cron: scheduleTask()', () => {
  beforeEach(startClock);
  afterEach(stopClock);

  it('arms a repeating task at its first match after now, seeded by the object, task and ref', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'r', cron: 'H/5 * * * *' });
    const expected = nextMatch('H/5 * * * *', seedIn(stub, 'ok', 'r'), T0);
    expect(expected).toBeGreaterThan(T0);
    expect(expected).toBeLessThanOrEqual(T0 + 5 * MINUTE);
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([
        {
          task: 'ok',
          ref: 'r',
          due_at: expected,
          cron: 'H/5 * * * *',
          attempts: 0,
          failed_at: null,
        },
      ]);
    });
    expect(await alarmOf(stub)).toBe(expected);
  });

  it('gives the same object, task and ref the same time on every schedule; other objects spread', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'r', cron: 'H * * * *' });
    const first = await inObject(stub, (_instance, state) => rows(state)[0]?.due_at);
    await stub.schedule('ok', { ref: 'r', cron: 'H * * * *' });
    await inObject(stub, (instance) =>
      instance.scheduler.scheduleTask('ok', { ref: 'r', cron: 'H * * * *' }),
    );
    expect(await inObject(stub, (_instance, state) => rows(state)[0]?.due_at)).toBe(first);

    const times = new Set<number | null | undefined>();
    for (let index = 0; index < 8; index++) {
      const other = freshObject();
      await other.schedule('ok', { ref: 'r', cron: 'H * * * *' });
      times.add(await inObject(other, (_instance, state) => rows(state)[0]?.due_at));
    }
    expect(times.size).toBeGreaterThan(1);
  });

  it('refuses a six-field expression and `at` with `cron`, and creates no table', async () => {
    const stub = freshObject();
    await inObject(stub, async (instance, state) => {
      await expect(instance.scheduler.scheduleTask('ok', { cron: '0 * * * * *' })).rejects.toThrow(
        /five fields/,
      );
      await expect(
        instance.scheduler.scheduleTask('ok', { at: T0, cron: '* * * * *' } as unknown as {
          cron: string;
        }),
      ).rejects.toThrow(/never both/);
      await expect(
        instance.scheduler.scheduleTask('ok', { cron: 5 } as unknown as { cron: string }),
      ).rejects.toThrow(/five-field/);
      expect(userTables(state)).toEqual([]);
    });
  });

  it('a task that runs once, scheduled over a repeating one, replaces it', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'r', cron: '0 * * * *' });
    await stub.schedule('ok', { ref: 'r', at: T0 + MINUTE });
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([{ due_at: T0 + MINUTE, cron: null }]);
    });
  });
});

describe('cron: a run', () => {
  beforeEach(() => {
    startClock();
    failSwitch.on = true;
  });
  afterEach(stopClock);

  it('runs the matches missed while the object slept as one run, then arms the first match after now', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'r', cron: '*/5 * * * *' });
    expect(await alarmOf(stub)).toBe(T0 + 5 * MINUTE);
    // The object slept through twelve matches.
    vi.setSystemTime(T0 + 60 * MINUTE + 30_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(journal.map((entry) => [entry.task, entry.attempt])).toEqual([['ok', 1]]);
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([
        {
          task: 'ok',
          ref: 'r',
          due_at: T0 + 65 * MINUTE,
          cron: '*/5 * * * *',
          attempts: 0,
          failed_at: null,
        },
      ]);
    });
    expect(await alarmOf(stub)).toBe(T0 + 65 * MINUTE);
  });

  it('a failing repeating task retries, then keeps its next match with failed_at, and starts again there', async () => {
    const stub = freshObject();
    await stub.schedule('fail', { ref: 'r', cron: '0 * * * *' });
    const due = T0 + 60 * MINUTE;
    for (const at of [due, due + MINUTE, due + 3 * MINUTE]) {
      vi.setSystemTime(at);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    }
    const gaveUpAt = due + 3 * MINUTE;
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([
        {
          task: 'fail',
          due_at: due + 60 * MINUTE,
          cron: '0 * * * *',
          attempts: 3,
          failed_at: gaveUpAt,
        },
      ]);
    });
    expect(await alarmOf(stub)).toBe(due + 60 * MINUTE);

    // The next match starts at attempt 1; its failure keeps the earlier failed_at.
    vi.setSystemTime(due + 60 * MINUTE);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(journal.map((entry) => [entry.task, entry.attempt])).toEqual([
      ['fail', 1],
      ['fail', 2],
      ['fail', 3],
      ['fail:giveUp', 3],
      ['fail', 1],
    ]);
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([
        { due_at: due + 61 * MINUTE, attempts: 1, failed_at: gaveUpAt },
      ]);
    });
  });

  it('a success after a give-up clears failed_at and moves to the next match', async () => {
    const stub = freshObject();
    await stub.schedule('switch', { ref: 'r', cron: '0 * * * *' });
    const due = T0 + 60 * MINUTE;
    for (const at of [due, due + MINUTE, due + 3 * MINUTE]) {
      vi.setSystemTime(at);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    }
    failSwitch.on = false;
    vi.setSystemTime(due + 60 * MINUTE + 10_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([
        { due_at: due + 120 * MINUTE, cron: '0 * * * *', attempts: 0, failed_at: null },
      ]);
    });
  });

  // A run seeds `H` as scheduleTask() does, so the task keeps its offset after it fires. Eight objects: a seed that
  // ignored the object would put all eight at one offset, where each object's own seed matches it 1 time in 5.
  it.each([
    ['a task with a ref', 'r'],
    ['an object-wide task', undefined],
  ])(
    'moves %s on `H/5` to its own next offset, 5 minutes after the one it ran at',
    async (_label, ref) => {
      for (let object = 0; object < 8; object++) {
        vi.setSystemTime(T0);
        const stub = freshObject();
        await stub.schedule(
          'ok',
          ref === undefined ? { cron: 'H/5 * * * *' } : { ref, cron: 'H/5 * * * *' },
        );
        const first = await alarmOf(stub);
        expect(first).toBe(nextMatch('H/5 * * * *', seedIn(stub, 'ok', ref ?? ''), T0));
        vi.setSystemTime(first ?? 0);
        expect(await runDurableObjectAlarm(stub)).toBe(true);
        const next = nextMatch('H/5 * * * *', seedIn(stub, 'ok', ref ?? ''), first ?? 0);
        expect(next).toBe((first ?? 0) + 5 * MINUTE);
        await inObject(stub, (_instance, state) => {
          expect(rows(state)).toMatchObject([
            { task: 'ok', ref: ref ?? '', due_at: next, attempts: 0 },
          ]);
        });
      }
    },
  );

  it('keeps a repeating task its handler scheduled again during the run', async () => {
    const stub = freshObject();
    await stub.schedule('again', { ref: 'r', cron: '*/5 * * * *' });
    vi.setSystemTime(T0 + 5 * MINUTE);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    // The handler scheduled itself once, 2 minutes out: the run's success leaves that schedule as it is.
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([
        { task: 'again', due_at: T0 + 7 * MINUTE, cron: null, attempts: 0 },
      ]);
    });
  });

  it('stops a row whose expression no longer parses, rather than leaving it due', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'r', cron: '*/5 * * * *' });
    await stub.schedule('fail', { ref: 'r', cron: '*/5 * * * *' });
    await inObject(stub, (_instance, state) => {
      state.storage.sql.exec(`UPDATE __scheduled_task SET cron = '0 * * * * *'`);
    });
    const errors = vi.spyOn(console, 'error');
    for (const at of [T0 + 5 * MINUTE, T0 + 6 * MINUTE, T0 + 8 * MINUTE]) {
      vi.setSystemTime(at);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    }
    expect(
      errors.mock.calls.filter(
        ([line]) => (line as { event?: string }).event === 'scheduler_cron_invalid',
      ),
    ).toHaveLength(2);
    errors.mockRestore();
    await inObject(stub, (_instance, state) => {
      expect(rows(state)).toMatchObject([
        { task: 'fail', due_at: null, failed_at: T0 + 8 * MINUTE },
        { task: 'ok', due_at: null, failed_at: T0 + 5 * MINUTE },
      ]);
    });
    expect(await alarmOf(stub)).toBeNull();
  });
});
