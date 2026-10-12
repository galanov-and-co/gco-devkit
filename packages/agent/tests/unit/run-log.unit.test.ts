// The run against an event log it cannot write: at the first append, and mid-run (D29).
import * as fs from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentConfig, Run } from '../../src/agent.js';
import { resetBreaker } from '../../src/breaker.js';
import type { JsonSchema } from '../../src/contracts.js';
import type { LogEvent, RunOutcome, RunStreamEvent } from '../../src/events.js';
import { eventLogDir } from '../../src/log.server.js';
import { fakeDeclaration } from '../../src/testing/harness.js';
import {
  answer,
  failsBeforeAck,
  oneShot,
  type FakeAttempt,
  type FakeStep,
} from '../../src/testing/script.js';
import { defineTool, sessionTools, taskTools } from '../../src/tools/presets.js';
import { collect, exact, fakeSetup, final } from '../fake/agent.js';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, appendFileSync: vi.fn(actual.appendFileSync) };
});

const real = await vi.importActual<typeof fs>('node:fs');

const scratch = mkdtempSync(join(tmpdir(), 'agent-run-log-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  resetBreaker();
  vi.mocked(fs.appendFileSync).mockImplementation(real.appendFileSync);
});

/** Makes the `n`th append from now on throw ENOSPC; the others write. */
function failAppend(n: number): void {
  let count = 0;
  vi.mocked(fs.appendFileSync).mockImplementation(
    (...args: Parameters<typeof fs.appendFileSync>) => {
      count += 1;
      if (count === n) throw new Error('ENOSPC: no space left on device');
      real.appendFileSync(...args);
    },
  );
}

function twoCells(
  dir: string,
  [first, second]: [FakeAttempt[], FakeAttempt[]],
  config: Partial<AgentConfig> = {},
) {
  return fakeSetup({
    harnesses: [
      { declaration: fakeDeclaration({ id: 'fake-a' }), attempts: first },
      { declaration: fakeDeclaration({ id: 'fake-b' }), attempts: second },
    ],
    config: { ...config, eventLog: [eventLogDir(dir)] },
  });
}

/** Our tool with a side effect: each run of its handler is counted. */
let handlerRuns = 0;
const act = defineTool({
  name: 'act',
  description: 'a side effect',
  input: { type: 'object' },
  handler: () => {
    handlerRuns += 1;
    return 'acted';
  },
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const vendorTurn = (text: string): FakeStep[] => [
  { type: 'text', delta: text },
  { type: 'turnEnd', text, continues: true, cost: { usd: 0.01, source: 'estimated' } },
];

/** A stream event as the sweep compares it: its type, and a text event's delta. */
const shape = (event: RunStreamEvent): string =>
  event.type === 'text' ? `text(${event.delta})` : event.type;

describe('an event log that cannot be written (D29)', () => {
  it('throws the real error from run() when the first append fails, and frees the id', async () => {
    const notADir = join(scratch, 'a-file');
    writeFileSync(notADir, 'x');
    const bad = fakeSetup({
      attempts: [oneShot('x')],
      config: { eventLog: [eventLogDir(notADir)] },
    });
    expect(() => bad.agent.run({ input: 'x', model: exact(), runId: 'p1' })).toThrow(
      expect.objectContaining({ code: 'ENOTDIR' }),
    );
    expect(bad.fake.callsOf('start')).toHaveLength(0);
    const good = fakeSetup({ attempts: [oneShot('x')] });
    const events = await collect(good.agent.run({ input: 'x', model: exact(), runId: 'p1' }));
    expect(final(events)).toMatchObject({ type: 'done' });
  });

  it('fails the run unknown naming the log when an append fails after output, on one cell', async () => {
    const dir = join(scratch, 'mid');
    const { agent, fakes } = twoCells(dir, [[oneShot('a')], [oneShot('b')]]);
    failAppend(4); // run.started, session.created, model.attempted ok, then turn.started fails
    const events = await collect(agent.run({ input: 'x', model: 'review', runId: 'p2' }));
    const file = join(dir, 'p2', 'events.jsonl');
    expect(final(events)).toMatchObject({
      type: 'error',
      kind: 'unknown',
      message: `the event log ${file} could not be written: ENOSPC: no space left on device`,
    });
    expect(fakes[0]?.callsOf('start')).toHaveLength(1);
    expect(fakes[1]?.callsOf('start')).toHaveLength(0);
    expect(fakes[0]?.callsOf('close')).toHaveLength(1);
  });

  it('moves to no other cell when the append that fails logs an attempt failed before output', async () => {
    const dir = join(scratch, 'before');
    const { agent, fakes } = twoCells(dir, [[failsBeforeAck('transient')], [oneShot('b')]]);
    failAppend(2); // run.started, then model.attempted error fails: no session before the acknowledgement
    const events = await collect(agent.run({ input: 'x', model: 'review', runId: 'p3' }));
    expect(final(events)).toMatchObject({ type: 'error', kind: 'unknown' });
    expect((final(events) as { message: string }).message).toMatch(/^the event log .*p3/);
    expect(fakes[1]?.callsOf('start')).toHaveLength(0);
  });
});

const ENOSPC = 'ENOSPC: no space left on device';

const readLog = (file: string): LogEvent[] =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as LogEvent)
    : [];

interface Scenario {
  readonly attempts: () => [FakeAttempt[], FakeAttempt[]];
  readonly output?: JsonSchema;
  readonly config?: Partial<AgentConfig>;
  /** Whether a failure mid-turn leads the fake to call our tool during the stop wait. */
  readonly callsDuringStop?: boolean;
  /** What the host does to the run once it has started: a `stop()` or `kill()` on a timer. */
  readonly drive?: (run: Run) => void;
  /** The clean run's final event, and the outcome its last line, `run.stopped`, logs. */
  readonly clean: { readonly type: string; readonly kind?: string };
  readonly stopped: RunOutcome;
}

// The run's last append is `run.stopped`: failing it ends the run with the log's error whichever end it had begun
// (D29). Every end a run can begin is here, `stopped` and `killed` included, and the paths of a run's children,
// messages and tasks.
const SCENARIOS: Record<string, Scenario> = {
  'a one-shot run': {
    attempts: () => [[oneShot('a')], [oneShot('b')]],
    clean: { type: 'done' },
    stopped: 'done',
  },
  'a two-cell fallback run': {
    attempts: () => [[failsBeforeAck('transient')], [oneShot('b')]],
    clean: { type: 'done' },
    stopped: 'done',
  },
  // Its closeFailed is logged between the cells, where a failed append stops the run before the next cell starts.
  'a fallback run whose first close() rejects': {
    attempts: () => [
      [{ ...failsBeforeAck('transient'), close: { reject: 'close failed' } }],
      [oneShot('b')],
    ],
    clean: { type: 'done' },
    stopped: 'done',
  },
  // The handler runs only after its tool.calling is on disk; a call after the failure gets a tool error (D7).
  'a tool-calling run': {
    attempts: () => [
      [
        {
          turns: [
            [
              { type: 'acknowledged' },
              { type: 'text', delta: 'pre ' },
              { type: 'toolCall', name: 'act', args: {} },
              { type: 'toolCall', name: 'act', args: {} },
              ...answer('a'),
            ],
          ],
          // A call that arrives during the stop wait, after interrupt() and before it confirms.
          interrupts: [{ steps: [{ type: 'toolCall', name: 'act', args: {} }] }],
        },
      ],
      [oneShot('b')],
    ],
    config: { tools: [act] },
    callsDuringStop: true,
    clean: { type: 'done' },
    stopped: 'done',
  },
  'a run its only cell refuses': {
    attempts: () => [[failsBeforeAck('refusal')], [oneShot('b')]],
    clean: { type: 'error', kind: 'refusal' },
    stopped: 'error',
  },
  'a run whose answer fails its output schema at quiet': {
    attempts: () => [[oneShot('not an object')], [oneShot('b')]],
    output: { type: 'object' },
    clean: { type: 'error', kind: 'invalid_output' },
    stopped: 'error',
  },
  'a run that reaches maxSteps on a vendor turn': {
    attempts: () => [
      [{ turns: [[...vendorTurn('one'), { type: 'delay', ms: 50 }, ...answer('never')]] }],
      [oneShot('b')],
    ],
    config: { maxSteps: 1 },
    clean: { type: 'error', kind: 'max_steps' },
    stopped: 'error',
  },
  // A child created through sessionTools, its report refused mid-turn and delivered by a wake, and task events.
  'a run with a child, a report and tasks': {
    attempts: () => [
      [
        {
          turns: [
            [
              { type: 'acknowledged' },
              {
                type: 'toolCall',
                name: 'task_create',
                args: { tasks: [{ title: 't', status: 'in_progress' }] },
              },
              {
                type: 'toolCall',
                name: 'session_create',
                args: { sessions: [{ prompt: 'c', model: 'review' }] },
              },
              { type: 'delay', ms: 20 },
              ...answer('top one'),
            ],
            answer('top two'),
          ],
        },
        {
          turns: [
            [
              { type: 'acknowledged' },
              { type: 'toolCall', name: 'task_list', args: {} },
              { type: 'toolCall', name: 'session_list', args: {} },
              ...answer('child'),
            ],
          ],
        },
      ],
      [oneShot('b')],
    ],
    config: { tools: [sessionTools, taskTools] },
    clean: { type: 'done' },
    stopped: 'done',
  },
  // A failed `run.stopped{stopped}` or `{killed}` append ends with the log's error, not `aborted` (D29).
  'a run stopped mid-turn': {
    attempts: () => [
      [{ turns: [[{ type: 'text', delta: 'a' }, { type: 'hold' }]] }],
      [oneShot('b')],
    ],
    drive: (run) => void sleep(20).then(() => run.stop()),
    clean: { type: 'error', kind: 'aborted' },
    stopped: 'stopped',
  },
  'a run killed mid-turn': {
    attempts: () => [
      [{ turns: [[{ type: 'text', delta: 'a' }, { type: 'hold' }]] }],
      [oneShot('b')],
    ],
    drive: (run) => void sleep(20).then(() => run.kill()),
    clean: { type: 'error', kind: 'aborted' },
    stopped: 'killed',
  },
};

describe('a failed append at every position (D29)', () => {
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    it(`${name}: the file and the callbacks hold exactly the events before it, and the run ends at once`, async () => {
      const options = (runId: string) => ({
        input: 'x',
        model: 'review',
        runId,
        ...(scenario.output ? { output: scenario.output } : {}),
      });
      const cleanDir = join(scratch, `${name}-clean`);
      const clean = twoCells(cleanDir, scenario.attempts(), scenario.config);
      const cleanRun = clean.agent.run(options('c'));
      scenario.drive?.(cleanRun);
      const cleanStream = await collect(cleanRun);
      expect(final(cleanStream)).toMatchObject(scenario.clean);
      const cleanLog = readLog(join(cleanDir, 'c', 'events.jsonl'));
      expect(cleanLog.at(-1)).toMatchObject({ type: 'run.stopped', outcome: scenario.stopped });
      const count = cleanLog.length;
      // Where each log event sits in the clean stream: the stream before the nth is what a failure at n leaves.
      const logIndex = cleanStream.flatMap((event, i) => (event.type === 'text' ? [] : [i]));
      expect(logIndex).toHaveLength(count + 1); // every log event, then the final one
      let refusedDuringStop = 0;
      for (let n = 1; n <= count; n++) {
        const dir = join(scratch, `${name}-${n}`);
        const { agent, logged, fakes } = twoCells(dir, scenario.attempts(), scenario.config);
        handlerRuns = 0;
        const runId = `n${n}`;
        const file = join(dir, runId, 'events.jsonl');
        failAppend(n);
        const started = Date.now();
        if (n === 1) {
          // run.started: run() throws the write error itself.
          expect(() => agent.run(options(runId)), `append ${n}`).toThrow(ENOSPC);
        } else {
          const run = agent.run(options(runId));
          scenario.drive?.(run);
          const events = await collect(run);
          expect(final(events), `append ${n}`).toMatchObject({
            type: 'error',
            kind: 'unknown',
            message: `the event log ${file} could not be written: ${ENOSPC}`,
          });
          // Nothing after the failure but the final error: no log event, no text delta (D29).
          expect(events.slice(0, -1).map(shape), `append ${n}`).toEqual(
            cleanStream.slice(0, logIndex[n - 1]).map(shape),
          );
        }
        expect(Date.now() - started, `append ${n}`).toBeLessThan(2_000);
        const onDisk = readLog(file);
        expect(
          onDisk.map((event) => event.seq),
          `append ${n}`,
        ).toEqual(Array.from({ length: n - 1 }, (_, i) => i + 1));
        expect(logged, `append ${n}`).toEqual(onDisk);
        // Every session object start() returned is closed once, whatever append failed (D20, D29).
        for (const fake of fakes) {
          expect(
            fake.callsOf('close').map((c) => c.session),
            `append ${n}`,
          ).toEqual(fake.callsOf('start').map((c) => c.session));
        }
        // Every handler run has its tool.calling on disk; every later call got a tool error (D7, D29).
        const callings = onDisk.filter((event) => event.type === 'tool.calling');
        const calling = callings.length;
        expect(handlerRuns, `append ${n}`).toBe(callings.filter((e) => e.tool === 'act').length);
        // Results arrive out of call order (session_create answers at its children's acknowledgements, D29 S12):
        // count them, an ok result only for a call whose tool.calling is on disk.
        expect(
          fakes[0]!.toolResults.filter((r) => r.result.ok).length,
          `append ${n}`,
        ).toBeLessThanOrEqual(calling);
        refusedDuringStop += fakes[0]!.toolResults.filter((r) =>
          r.result.text.startsWith('the run is stopping'),
        ).length;
        vi.mocked(fs.appendFileSync).mockImplementation(real.appendFileSync);
        resetBreaker();
      }
      if (scenario.callsDuringStop) expect(refusedDuringStop).toBeGreaterThan(0);
    });
  }

  it('keeps the id used in that directory once run.started reached the disk; its continue starts the top afresh', async () => {
    const dir = join(scratch, 'kept');
    const first = fakeSetup({ attempts: [oneShot('x')], config: { eventLog: [eventLogDir(dir)] } });
    failAppend(2);
    const failed = await collect(first.agent.run({ input: 'x', model: exact(), runId: 'k1' }));
    expect(final(failed)).toMatchObject({ type: 'error', kind: 'unknown' });
    vi.mocked(fs.appendFileSync).mockImplementation(real.appendFileSync);
    expect(readLog(join(dir, 'k1', 'events.jsonl')).map((e) => e.type)).toEqual(['run.started']);
    const again = fakeSetup({ attempts: [oneShot('y')], config: { eventLog: [eventLogDir(dir)] } });
    // Only run.started reached the disk: the log names no top session, which starts afresh (D29 S1).
    const events = await collect(again.agent.run({ input: 'x', model: exact(), runId: 'k1' }));
    expect(final(events)).toMatchObject({ type: 'done', text: 'y' });
    expect(events[0]).toMatchObject({ type: 'run.started', continued: true, seq: 2 });
    expect(again.fake.callsOf('start')[0]!.spec).not.toHaveProperty('resumeId');
  });
});
