/**
 * Scope "version": the table's version lives in the object's KV store; no record means the first
 * version. A step that changes the table applies once per object, at the first access in a wake that finds the table,
 * a read included, since an alarm wake reads before it writes.
 */
import { evictDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { schedulerWithSteps } from '../src/scheduler.js';
import { TABLE, TABLE_STEPS, TaskTable, VERSION_KEY } from '../src/table.js';
import type { TableStep } from '../src/table.js';
import { MINUTE, T0, freshObject, inObject, startClock, stopClock, userTables } from './helpers.ts';

beforeEach(startClock);
afterEach(stopClock);

/** A step adding a column, counting where it ran. */
function countingStep(applied: string[], label: string): TableStep {
  return (sql) => {
    applied.push(label);
    sql.exec(`ALTER TABLE ${TABLE} ADD COLUMN note_${label} TEXT`);
  };
}

function columns(state: DurableObjectState): string[] {
  return state.storage.sql
    .exec<{ name: string }>(`SELECT name FROM pragma_table_info('${TABLE}')`)
    .toArray()
    .map((column) => column.name);
}

describe('version', () => {
  it('the package ships the table at its first version, and a new table writes no version record', async () => {
    expect(TABLE_STEPS).toEqual([]);
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
    await inObject(stub, (_instance, state) => {
      expect(state.storage.kv.get(VERSION_KEY)).toBeUndefined();
    });
  });

  it('applies a step once per object, at the first read in a wake that finds the table', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
    const applied: string[] = [];
    const steps = [countingStep(applied, 'one')];
    await inObject(stub, (_instance, state) => {
      const table = new TaskTable(state.storage, steps);
      expect(table.readable()).toBe(true);
      expect(table.readable()).toBe(true);
      expect(state.storage.kv.get(VERSION_KEY)).toBe(2);
      expect(columns(state)).toContain('note_one');
    });
    await evictDurableObject(stub);
    await inObject(stub, (_instance, state) => {
      const table = new TaskTable(state.storage, steps);
      table.writable(Date.now());
      expect(table.readable()).toBe(true);
    });
    expect(applied).toEqual(['one']);
  });

  it('applies only the steps a table has not had, and the write path checks too', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
    const applied: string[] = [];
    await inObject(stub, (_instance, state) => {
      new TaskTable(state.storage, [countingStep(applied, 'one')]).writable(Date.now());
    });
    await inObject(stub, (_instance, state) => {
      new TaskTable(state.storage, [
        countingStep(applied, 'one'),
        countingStep(applied, 'two'),
      ]).writable(Date.now());
      expect(state.storage.kv.get(VERSION_KEY)).toBe(3);
      expect(columns(state)).toEqual(expect.arrayContaining(['note_one', 'note_two']));
    });
    expect(applied).toEqual(['one', 'two']);
  });

  it('a new table gets every step and its record at creation, and none again', async () => {
    const stub = freshObject();
    const applied: string[] = [];
    await inObject(stub, (_instance, state) => {
      const table = new TaskTable(state.storage, [countingStep(applied, 'one')]);
      table.writable(Date.now());
      table.writable(Date.now());
      expect(state.storage.kv.get(VERSION_KEY)).toBe(2);
      expect(new TaskTable(state.storage, [countingStep(applied, 'one')]).readable()).toBe(true);
    });
    expect(applied).toEqual(['one']);
  });

  it('a read without the table applies no step and writes no record', async () => {
    const stub = freshObject();
    const applied: string[] = [];
    await inObject(stub, (_instance, state) => {
      expect(new TaskTable(state.storage, [countingStep(applied, 'one')]).readable()).toBe(false);
      expect(userTables(state)).toEqual([]);
      expect(state.storage.kv.get(VERSION_KEY)).toBeUndefined();
    });
    expect(applied).toEqual([]);
  });

  it("an alarm wake's run applies a step before it reads the due rows", async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 });
    await evictDurableObject(stub);
    const applied: string[] = [];
    await inObject(stub, async (_instance, state) => {
      const ran: (string | undefined)[] = [];
      const scheduler = schedulerWithSteps(
        state,
        { ok: { run: ({ ref }) => void ran.push(ref) } },
        { options: {}, steps: [countingStep(applied, 'one')] },
      );
      await scheduler.alarm();
      expect(ran).toEqual(['a']);
      expect(state.storage.kv.get(VERSION_KEY)).toBe(2);
      expect(columns(state)).toContain('note_one');
    });
    expect(applied).toEqual(['one']);
  });

  it('a step that throws leaves the table unknown, and the next access tries the step again', async () => {
    const stub = freshObject();
    await stub.schedule('ok', { ref: 'a', at: T0 + MINUTE });
    await inObject(stub, (_instance, state) => {
      let calls = 0;
      const flaky: TableStep = (sql) => {
        calls += 1;
        if (calls === 1) {
          throw new Error('the step fails once');
        }
        sql.exec(`ALTER TABLE ${TABLE} ADD COLUMN note_flaky TEXT`);
      };
      const table = new TaskTable(state.storage, [flaky]);
      expect(() => table.readable()).toThrow('the step fails once');
      expect(table.known).toBe(false);
      expect(table.readable()).toBe(true);
      expect(calls).toBe(2);
      expect(state.storage.kv.get(VERSION_KEY)).toBe(2);
      expect(columns(state)).toContain('note_flaky');
    });
  });
});
