// taskTools (RFC §11, D4): statuses, the holder, a note on every update, batches checked whole, and the open-child
// rule, each played by the top session through the fake and read back from the log and the tool results.
import { afterEach, describe, expect, it } from 'vitest';

import { resetBreaker } from '../../src/breaker.js';
import type { LogEvent } from '../../src/events.js';
import { answer, type FakeStep } from '../../src/testing/script.js';
import { taskTools } from '../../src/tools/presets.js';
import { collect, exact, fakeSetup, final, ofType, parsed } from '../fake/agent.js';

afterEach(() => {
  resetBreaker();
});

const call = (name: string, args: unknown): FakeStep => ({ type: 'toolCall', name, args });

/** The task ids the run logged, in creation order. */
const taskIds = (logged: readonly LogEvent[]): string[] =>
  ofType(logged, 'task.created').map((event) => event.taskId);

/** The run's log so far, read when a step plays. */
type Log = () => readonly LogEvent[];

/** Plays `steps` in the top session's one turn; returns the tool results, the log and the top session's id. */
async function play(steps: (log: Log) => FakeStep[]): Promise<{
  results: { ok: boolean; text: string }[];
  logged: LogEvent[];
  top: string;
}> {
  // The steps read the setup's `onEvent` record, which exists only once the setup does.
  let logged: LogEvent[] = [];
  const setup = fakeSetup({
    attempts: [{ turns: [[...steps(() => logged), ...answer('done')]] }],
    config: { tools: [taskTools] },
  });
  logged = setup.logged;
  const events = await collect(setup.agent.run({ input: 'x', model: exact() }));
  expect(final(events)).toMatchObject({ type: 'done' });
  return {
    results: setup.fake.toolResults.map((r) => r.result),
    logged,
    top: ofType(logged, 'session.created')[0]!.sessionId,
  };
}

/** A thunk for a step's args that names the tasks the run created so far, in creation order. */
const withIds =
  (log: Log, args: (ids: string[]) => unknown): (() => unknown) =>
  () =>
    args(taskIds(log()));

describe('task_create', () => {
  it('creates a batch, logs task.created per task by its session, defaults to todo, and returns the ids', async () => {
    const { results, logged, top } = await play((l) => {
      return [
        call('task_create', {
          tasks: [{ title: 'parent' }, { title: 'other', status: 'blocked' }],
        }),
        call(
          'task_create',
          withIds(l, ([parent]) => ({ tasks: [{ title: 'child', parent_task_id: parent }] })),
        ),
      ];
    });
    const created = ofType(logged, 'task.created');
    expect(created.map((e) => [e.title, e.status, e.by, e.parentTaskId])).toEqual([
      ['parent', 'todo', top, undefined],
      ['other', 'blocked', top, undefined],
      ['child', 'todo', top, created[0]!.taskId],
    ]);
    expect(parsed(results[0]!.text)).toEqual({
      task_ids: [created[0]!.taskId, created[1]!.taskId],
    });
    expect(parsed(results[1]!.text)).toEqual({ task_ids: [created[2]!.taskId] });
  });

  it('refuses a batch whole: an empty title, an unknown parent, an empty batch', async () => {
    const { results, logged } = await play(() => [
      call('task_create', { tasks: [{ title: 'fine' }, { title: '  ' }] }),
      call('task_create', { tasks: [{ title: 'orphan', parent_task_id: 'nope' }] }),
      call('task_create', { tasks: [] }),
    ]);
    expect(results).toEqual([
      { ok: false, text: 'invalid: a task needs a title' },
      { ok: false, text: 'invalid: unknown task nope' },
      { ok: false, text: 'invalid: tasks is empty: pass at least one' },
    ]);
    expect(ofType(logged, 'task.created')).toHaveLength(0);
  });

  it('makes a task created in_progress held by its creator', async () => {
    const { results, top } = await play((l) => [
      call('task_create', { tasks: [{ title: 'mine', status: 'in_progress' }] }),
      call(
        'task_read',
        withIds(l, (ids) => ({ task_ids: ids })),
      ),
    ]);
    expect(parsed(results[1]!.text)).toMatchObject({
      tasks: [{ title: 'mine', status: 'in_progress', holder: top, created_by: top, notes: [] }],
    });
  });
});

describe('task_update', () => {
  it('needs a note: a missing one fails the arguments, an empty one is refused, and nothing is logged', async () => {
    const { results, logged } = await play((l) => [
      call('task_create', { tasks: [{ title: 't' }] }),
      call(
        'task_update',
        withIds(l, ([id]) => ({ updates: [{ task_id: id, status: 'in_progress' }] })),
      ),
      call(
        'task_update',
        withIds(l, ([id]) => ({ updates: [{ task_id: id, status: 'in_progress', note: ' ' }] })),
      ),
    ]);
    expect(results[1]).toMatchObject({ ok: false });
    expect(results[1]!.text).toMatch(/^invalid arguments: .*note/);
    expect(results[2]).toEqual({ ok: false, text: 'invalid: an update needs a note' });
    expect(ofType(logged, 'task.updated')).toHaveLength(0);
  });

  it('sets in_progress with the session as holder, and records each note with its status', async () => {
    const { results, top, logged } = await play((l) => [
      call('task_create', { tasks: [{ title: 't' }] }),
      call(
        'task_update',
        withIds(l, ([id]) => ({
          updates: [{ task_id: id, status: 'in_progress', note: 'taking it' }],
        })),
      ),
      call(
        'task_log',
        withIds(l, ([id]) => ({ entries: [{ task_id: id, note: 'halfway' }] })),
      ),
      call(
        'task_update',
        withIds(l, ([id]) => ({ updates: [{ task_id: id, status: 'done', note: 'finished' }] })),
      ),
      call(
        'task_read',
        withIds(l, (ids) => ({ task_ids: ids })),
      ),
    ]);
    expect(parsed(results[1]!.text)).toEqual({ updated: 1 });
    expect(parsed(results[2]!.text)).toEqual({ logged: 1 });
    expect(ofType(logged, 'task.updated')[0]).toMatchObject({ status: 'in_progress', holder: top });
    expect(ofType(logged, 'task.updated')[1]).not.toHaveProperty('holder');
    expect(parsed(results[4]!.text)).toEqual({
      tasks: [
        {
          task_id: taskIds(logged)[0],
          title: 't',
          status: 'done',
          holder: top,
          created_by: top,
          notes: [
            { note: 'taking it', by: top, status: 'in_progress' },
            { note: 'halfway', by: top },
            { note: 'finished', by: top, status: 'done' },
          ],
        },
      ],
    });
  });

  it('refuses done while a child task is open, the whole batch with it; done once the child is closed in the same batch', async () => {
    const { results, logged } = await play((l) => [
      call('task_create', { tasks: [{ title: 'parent' }] }),
      call(
        'task_create',
        withIds(l, ([parent]) => ({
          tasks: [
            { title: 'open child', parent_task_id: parent },
            { title: 'closed child', parent_task_id: parent, status: 'cancelled' },
          ],
        })),
      ),
      call(
        'task_update',
        withIds(l, ([parent, open]) => ({
          updates: [
            { task_id: open, status: 'blocked', note: 'waiting' },
            { task_id: parent, status: 'done', note: 'too early' },
          ],
        })),
      ),
      call(
        'task_update',
        withIds(l, ([parent, open]) => ({
          updates: [
            { task_id: open, status: 'done', note: 'child done' },
            { task_id: parent, status: 'done', note: 'now' },
          ],
        })),
      ),
    ]);
    const [parent, open] = taskIds(logged);
    expect(results[2]).toEqual({
      ok: false,
      text: `invalid: task ${parent} is not done while a child task is open: ${open}`,
    });
    expect(parsed(results[3]!.text)).toEqual({ updated: 2 });
    expect(ofType(logged, 'task.updated').map((e) => [e.taskId, e.status, e.note])).toEqual([
      [open, 'done', 'child done'],
      [parent, 'done', 'now'],
    ]);
  });

  it('refuses an unknown task and an empty batch', async () => {
    const { results } = await play(() => [
      call('task_update', { updates: [{ task_id: 'nope', note: 'n' }] }),
      call('task_update', { updates: [] }),
      call('task_log', { entries: [{ task_id: 'nope', note: 'n' }] }),
      call('task_log', { entries: [{ task_id: 'nope', note: '' }] }),
      call('task_read', { task_ids: ['nope'] }),
    ]);
    expect(results).toEqual([
      { ok: false, text: 'invalid: unknown task nope' },
      { ok: false, text: 'invalid: updates is empty: pass at least one' },
      { ok: false, text: 'invalid: unknown task nope' },
      { ok: false, text: 'invalid: unknown task nope' },
      { ok: false, text: 'invalid: unknown task nope' },
    ]);
  });
});

describe('task_list', () => {
  it('lists every task, or those with a status or a parent', async () => {
    const { results, logged } = await play((l) => [
      call('task_create', { tasks: [{ title: 'a' }, { title: 'b', status: 'blocked' }] }),
      call(
        'task_create',
        withIds(l, ([a]) => ({ tasks: [{ title: 'c', parent_task_id: a }] })),
      ),
      call('task_list', {}),
      call('task_list', { status: 'blocked' }),
      call(
        'task_list',
        withIds(l, ([a]) => ({ parent_task_id: a })),
      ),
    ]);
    const [a, b, c] = taskIds(logged);
    expect(parsed(results[2]!.text)).toEqual({
      tasks: [
        { task_id: a, title: 'a', status: 'todo' },
        { task_id: b, title: 'b', status: 'blocked' },
        { task_id: c, title: 'c', parent_task_id: a, status: 'todo' },
      ],
    });
    expect(parsed(results[3]!.text)).toEqual({
      tasks: [{ task_id: b, title: 'b', status: 'blocked' }],
    });
    expect(parsed(results[4]!.text)).toEqual({
      tasks: [{ task_id: c, title: 'c', parent_task_id: a, status: 'todo' }],
    });
  });
});

describe('run scoping (RFC §11)', () => {
  it('refuses a task id from another run of the same agent as unknown', async () => {
    let foreign = '';
    const logged: LogEvent[] = [];
    const setup = fakeSetup({
      attempts: [
        { turns: [[call('task_create', { tasks: [{ title: 'first run' }] }), ...answer('a')]] },
        {
          turns: [
            [
              call('task_read', () => ({ task_ids: [foreign] })),
              call('task_update', () => ({ updates: [{ task_id: foreign, note: 'n' }] })),
              ...answer('b'),
            ],
          ],
        },
      ],
      config: { tools: [taskTools] },
    });
    await collect(setup.agent.run({ input: 'x', model: exact() }));
    logged.push(...setup.logged);
    foreign = taskIds(logged)[0]!;
    await collect(setup.agent.run({ input: 'x', model: exact() }));
    expect(setup.fake.toolResults.slice(1).map((r) => r.result)).toEqual([
      { ok: false, text: `invalid: unknown task ${foreign}` },
      { ok: false, text: `invalid: unknown task ${foreign}` },
    ]);
  });
});
