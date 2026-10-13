// The orchestration scenario of phase 2 step 11 against the golden list written before the implementation
// (`golden/orchestration.json`): a top session, two children on `fake-a` and `fake-b`, one grandchild, tasks created,
// held, logged and done, messages both ways, a process death mid-turn simulated by continuing from a copy of the log
// taken while child s3's turn is the only one open, and the continue with the same run id. Each child is
// acknowledged at once, so its creator's session_create returns (D29 S1, S12), then holds: the fakes' holds and the
// continue's manual gate fix the order the golden list states; the comparison aliases ids and leaves out the free
// fields.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

import { resetBreaker } from '../../src/breaker.js';
import { RESTART_NOTE } from '../../src/continue.js';
import type { RoutingTable } from '../../src/contracts.js';
import type { LogEvent } from '../../src/events.js';
import { eventLogDir } from '../../src/log.server.js';
import { messageText } from '../../src/messages.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import { answer, type FakeStep } from '../../src/testing/script.js';
import { sessionTools, taskTools } from '../../src/tools/presets.js';
import { fakeSetup, final, ofType, reading, waitFor } from '../fake/agent.js';

const golden = JSON.parse(
  readFileSync(new URL('golden/orchestration.json', import.meta.url), 'utf8'),
) as { events: Record<string, unknown>[] };

const scratch = mkdtempSync(join(tmpdir(), 'agent-orchestration-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => resetBreaker());

const RUN_ID = 'orchestration';
const table: RoutingTable = {
  'work-a': {
    kind: 'text',
    cells: [{ harness: 'fake-a', model: 'model-a', effort: 'high', priority: 0 }],
  },
  'work-b': {
    kind: 'text',
    cells: [{ harness: 'fake-b', model: 'model-b', effort: 'high', priority: 0 }],
  },
};

/** The free fields the golden list does not compare. */
const FREE = new Set([
  'seq',
  'at',
  'runId',
  'usage',
  'cost',
  'ms',
  'text',
  'title',
  'note',
  'prompt',
]);
/** The id fields, by alias kind: s1.., t1.., m1.., k1.., c1.. in order of first appearance. */
const ID_KIND: Record<string, string> = {
  sessionId: 's',
  parentSessionId: 's',
  from: 's',
  to: 's',
  holder: 's',
  by: 's',
  turnId: 't',
  messageId: 'm',
  taskId: 'k',
  parentTaskId: 'k',
  callId: 'c',
};

/** The log with each id replaced by its alias and the free fields left out. */
function aliased(events: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  const aliases = new Map<string, string>();
  const counts = new Map<string, number>();
  const alias = (kind: string, id: unknown): string => {
    const key = `${kind}:${String(id)}`;
    let found = aliases.get(key);
    if (found === undefined) {
      const n = (counts.get(kind) ?? 0) + 1;
      counts.set(kind, n);
      found = `${kind}${n}`;
      aliases.set(key, found);
    }
    return found;
  };
  const project = (value: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !FREE.has(key))
        .map(([key, field]) => {
          const kind = ID_KIND[key];
          if (kind !== undefined) return [key, alias(kind, field)];
          if (Array.isArray(field))
            return [
              key,
              field.map((item: unknown) =>
                item !== null && typeof item === 'object' && !Array.isArray(item)
                  ? project(item as Record<string, unknown>)
                  : item,
              ),
            ];
          return [key, field];
        }),
    );
  return events.map(project);
}

const readLog = (file: string): Record<string, unknown>[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

const call = (name: string, args: unknown): FakeStep => ({ type: 'toolCall', name, args });

const harnesses = (a: Parameters<typeof fakeSetup>[0], b: Parameters<typeof fakeSetup>[0]) => [
  { declaration: fakeDeclaration({ id: 'fake-a' }), attempts: a?.attempts ?? [] },
  { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: b?.attempts ?? [] },
];

const config = (dir: string) => ({
  tools: [taskTools, sessionTools],
  maxSteps: 200,
  eventLog: [eventLogDir(dir)],
});

describe('orchestration against the golden list (RFC §11–§14, D4, D7)', () => {
  it('matches the golden list: the copy of the log at s3’s open turn, then the continue', async () => {
    const dir1 = join(scratch, 'run');
    const dir2 = join(scratch, 'copy');
    let logged: readonly LogEvent[] = [];
    const tasks = () => ofType(logged, 'task.created').map((e) => e.taskId);
    const sessions = () => ofType(logged, 'session.created').map((e) => e.sessionId);

    const first = fakeSetup({
      harnesses: harnesses(
        {
          attempts: [
            // s1: the tasks and both children, then, woken by s2's report, a message to s3 mid-turn.
            {
              turns: [
                [
                  call('task_create', { tasks: [{ title: 'part a' }, { title: 'part b' }] }),
                  call('session_create', {
                    sessions: [
                      { prompt: 'do part a', model: 'work-a' },
                      { prompt: 'do part b', model: 'work-b' },
                    ],
                  }),
                  ...answer('delegated'),
                ],
                [
                  call('session_message', () => ({
                    messages: [{ session_id: sessions()[2], text: 'part a is done' }],
                  })),
                  ...answer('told s3'),
                ],
              ],
            },
            // s2: holds k1, creates the grandchild s4, logs, takes s4's report mid-turn and marks k1 done.
            {
              messages: [{ accepted: true }],
              turns: [
                [
                  { type: 'acknowledged' },
                  { type: 'hold' },
                  call('task_update', () => ({
                    updates: [{ task_id: tasks()[0], status: 'in_progress', note: 'mine' }],
                  })),
                  call('session_create', { sessions: [{ prompt: 'check a', model: 'work-b' }] }),
                  call('task_log', () => ({
                    entries: [{ task_id: tasks()[0], note: 'checking' }],
                  })),
                  { type: 'awaitMessage' },
                  call('task_update', () => ({
                    updates: [{ task_id: tasks()[0], status: 'done', note: 'checked' }],
                  })),
                  ...answer('part a done'),
                ],
              ],
            },
          ],
        },
        {
          attempts: [
            // s3: m3 reaches it mid-turn and is not accepted; it holds k2 and its turn stays open.
            {
              messages: [{ accepted: false }],
              turns: [
                [
                  { type: 'acknowledged' },
                  { type: 'hold' },
                  call('task_update', () => ({
                    updates: [{ task_id: tasks()[1], status: 'in_progress', note: 'mine' }],
                  })),
                  { type: 'hold' },
                ],
              ],
            },
            // s4: the grandchild's one turn.
            { turns: [[{ type: 'acknowledged' }, { type: 'hold' }, ...answer('a checks out')]] },
          ],
        },
      ),
      table,
      config: config(dir1),
    });
    logged = first.logged;
    const [fakeA, fakeB] = first.fakes;
    const run = first.agent.run({ input: 'do parts a and b', model: 'work-a', runId: RUN_ID });
    const reader = reading(run);
    const after = async (what: string, ready: () => boolean, then: () => void) => {
      await waitFor(ready, what);
      then();
    };
    const finished = (n: number) => ofType(logged, 'turn.finished').length >= n;
    const called = (n: number) => ofType(logged, 'tool.called').length >= n;
    await after(
      's1’s first turn',
      () => finished(1),
      () => fakeA!.release(1),
    );
    await after(
      's2’s task_log',
      () => called(5),
      () => fakeB!.release(1),
    );
    await after(
      's1’s woken turn',
      () => finished(4),
      () => fakeB!.release(0),
    );
    await waitFor(() => called(8), 's3’s task_update');
    // The process dies here: s3's turn is the only one open.
    mkdirSync(join(dir2, RUN_ID), { recursive: true });
    copyFileSync(join(dir1, RUN_ID, 'events.jsonl'), join(dir2, RUN_ID, 'events.jsonl'));
    await run.kill();
    await reader.done;
    const k2 = tasks()[1];
    const [s1, , s3] = sessions() as [string, string, string];

    const second = fakeSetup({
      harnesses: harnesses(
        {
          attempts: [{ turns: [answer('continuing'), answer('all done')] }],
        },
        {
          attempts: [
            {
              gate: 'manual',
              turns: [
                [
                  call('task_update', {
                    updates: [{ task_id: k2, status: 'done', note: 'finished b' }],
                  }),
                  ...answer('part b done'),
                ],
              ],
            },
          ],
        },
      ),
      table,
      config: config(dir2),
    });
    logged = second.logged;
    const continued = reading(
      second.agent.run({ input: 'carry on', model: 'work-a', runId: RUN_ID }),
    );
    await after(
      's1’s continued turn',
      () => finished(1),
      () => second.fakes[1]!.release(0),
    );
    await continued.done;
    expect(final(continued.events)).toMatchObject({ type: 'done', text: 'all done' });
    // The holder s3 is resumed with its undelivered message, then the restart note (RFC §13).
    const [holder] = second.fakes[1]!.callsOf('start');
    expect(holder).toMatchObject({
      input: [
        { type: 'text', text: messageText(s1, 'part a is done') },
        { type: 'text', text: RESTART_NOTE },
      ],
      spec: expect.objectContaining({ resumeId: s3 }) as unknown,
    });

    const events = readLog(join(dir2, RUN_ID, 'events.jsonl'));
    expect(events.map((e) => e['seq'])).toEqual(events.map((_, i) => i + 1));
    expect(aliased(events)).toEqual(golden.events);
  });
});
