// Codex's live cases (phase-4-codex.md, QA table): the pinned `codex app-server` on the machine's ChatGPT login,
// decoys set. Every case is top-level, named `codex L<n> <what>`, and registered with `it.skipIf(!live)`. A word a
// case checks is a fresh nonce, absent from every prompt that does not deliver it.
import { accessSync, constants, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

import {
  createAgentFrom,
  type Agent,
  type AgentConfig,
  type Run,
} from '../../../agent/src/agent.js';
import { RESTART_NOTE } from '../../../agent/src/continue.js';
import type {
  HarnessEvent,
  HarnessFactory,
  HarnessInput,
  HarnessSession,
  Registry,
  RoutingTable,
  SessionSpec,
} from '../../../agent/src/contracts.js';
import { codex } from '../../../agent/src/declarations/codex.js';
import { RETRY_NOTE } from '../../../agent/src/declarations/defaults.js';
import type { LogEvent, RunStreamEvent } from '../../../agent/src/events.js';
import { serverInternals } from '../../../agent/src/host.server.js';
import { onEvent } from '../../../agent/src/log.js';
import { eventLogDir } from '../../../agent/src/log.server.js';
import { filterTable } from '../../../agent/src/routing.js';
import { builtin, defineTool, sessionTools, taskTools } from '../../../agent/src/tools/presets.js';
import { processSections, writeRecording } from '../../../agent/tests/contract/record.js';
import { live } from '../../../agent/tests/contract/suite.js';
import { nonce } from '../../../agent/tests/live/nonce.js';
import {
  alive,
  appendCaptured,
  descendants,
  innermost,
  runningCommand,
  survivors,
  until,
  type ProcessEntry,
} from '../../../agent/tests/live/processes.js';
import { liveTempDir } from '../../../agent/tests/live/residue.js';
import { DECOYS, decoyOf, liveEventLogDir } from '../../../agent/tests/live/setup.js';
import { createCodexHarness } from '../../src/adapter.js';
import { latestReset } from '../../src/errors.js';
import type { GetAccountRateLimitsResponse } from '../../src/protocol/v2/GetAccountRateLimitsResponse.js';
import { stdioTransport } from '../../src/transport.js';
import { PACKAGE_VERSION } from '../package-version.js';
import {
  answersOf,
  CODEX_PACKAGE,
  CODEX_VERSION,
  notificationsOf,
  recordingTransport,
  requestsOf,
  serverRequestsOf,
  type CodexFrame,
  type CodexRecorder,
  type Spawned,
} from './codex-transport.js';

const MODEL = { harness: 'codex', id: 'gpt-5.6-luna', effort: 'low' } as const;
const CATEGORY = 'live';
const ECHO_FIXTURE = resolve(import.meta.dirname, '../../../agent/tests/fixtures/mcp-echo.mjs');
const echoServer = { command: process.execPath, args: [ECHO_FIXTURE] };

// Every category a case names, on the cheapest model.
const cell = { harness: 'codex', model: MODEL.id, effort: MODEL.effort, priority: 0 } as const;
const table: RoutingTable = {
  [CATEGORY]: { kind: 'text', cells: [cell] },
  retrieval: { kind: 'text', cells: [cell] },
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Call =
  | { call: 'start'; spec: SessionSpec; input: HarnessInput; spawn: Spawned | undefined }
  | { call: 'turn'; input: HarnessInput };
type StartCall = Extract<Call, { call: 'start' }>;

interface Live {
  readonly agent: Agent;
  readonly recorder: CodexRecorder;
  readonly logged: LogEvent[];
  /** The core's `start` and `turn` calls on the adapter, in order; each `start` with the app-server it spawned. */
  readonly calls: Call[];
}

interface LiveOptions {
  readonly log?: boolean;
  /** A session whose `start` spec this matches reports every `message()` not accepted and forwards nothing (L18). */
  readonly refuseMessages?: (spec: SessionSpec) => boolean;
}

/** An agent on Codex alone, built with `createAgentFrom` on a recording transport, logging to the live run's dir. */
function liveAgent(config: Partial<AgentConfig> = {}, options: LiveOptions = {}): Live {
  const recorder = recordingTransport();
  const logged: LogEvent[] = [];
  const calls: Call[] = [];
  const inner = createCodexHarness({ transport: recorder.transport });
  const factory: HarnessFactory = (context) => {
    const harness = inner(context);
    return {
      start(spec, input) {
        const index = recorder.spawns.length;
        const session = harness.start(spec, input);
        calls.push({ call: 'start', spec, input, spawn: recorder.spawns[index] });
        const refuse = options.refuseMessages?.(spec) === true;
        return {
          events: session.events,
          message: (next) => (refuse ? Promise.resolve(false) : session.message(next)),
          turn: (next) => {
            calls.push({ call: 'turn', input: next });
            session.turn(next);
          },
          interrupt: () => session.interrupt(),
          kill: () => session.kill(),
          close: () => session.close(),
        };
      },
      ...(harness.end === undefined ? {} : { end: () => harness.end!() }),
    };
  };
  const registry: Registry = {
    build: 'server',
    harnesses: [codex],
    providers: [],
    adapters: { codex: factory },
    table,
    routes: filterTable(table, [codex], 'server'),
  };
  const agent = createAgentFrom(
    registry,
    {
      harnesses: { codex: { auth: 'subscription' } },
      ...config,
      eventLog: [
        onEvent((event) => logged.push(event)),
        ...(options.log === false ? [] : [eventLogDir(liveEventLogDir)]),
      ],
    },
    serverInternals(),
  );
  return { agent, recorder, logged, calls };
}

async function collect(run: Run): Promise<RunStreamEvent[]> {
  const events: RunStreamEvent[] = [];
  for await (const event of run) events.push(event);
  return events;
}

const final = (events: readonly RunStreamEvent[]) => events.at(-1);

function done(events: readonly RunStreamEvent[]): Extract<RunStreamEvent, { type: 'done' }> {
  const last = final(events);
  expect(last, JSON.stringify(last)).toMatchObject({ type: 'done' });
  return last as Extract<RunStreamEvent, { type: 'done' }>;
}

const ofType = <T extends LogEvent['type']>(logged: readonly LogEvent[], type: T) =>
  logged.filter((event): event is Extract<LogEvent, { type: T }> => event.type === type);

const startsOf = (calls: readonly Call[]): StartCall[] =>
  calls.filter((c): c is StartCall => c.call === 'start');

/** The thread id each answer to `thread/start` or `thread/resume` named; an answer that is an error names none. */
const threadIds = (frames: readonly CodexFrame[], method: 'thread/start' | 'thread/resume') =>
  answersOf(frames, method).flatMap((answer) => {
    const id = (answer as { thread?: { id?: string } }).thread?.id;
    return id === undefined ? [] : [id];
  });

interface Item {
  readonly type: string;
  readonly [field: string]: unknown;
}

/** The items the server reported with `method` (`item/started` or `item/completed`). */
const itemsOf = (frames: readonly CodexFrame[], method: 'item/started' | 'item/completed') =>
  notificationsOf(frames, method).map((params) => params['item'] as Item);

/** Whether a command item holding `command` has started in any spawn. */
const commandStarted = (recorder: CodexRecorder, command: string): boolean =>
  itemsOf(recorder.frames(), 'item/started').some(
    (item) =>
      item.type === 'commandExecution' &&
      typeof item['command'] === 'string' &&
      item['command'].includes(command),
  );

const textOf = (input: HarnessInput): string =>
  typeof input === 'string' ? input : input.map((p) => ('text' in p ? p.text : '')).join('\n');

/** One session straight on the adapter, for the cases about its own calls. */
function directSession(input: HarnessInput, spec: Partial<SessionSpec> = {}) {
  const recorder = recordingTransport();
  const harness = createCodexHarness({ transport: recorder.transport })({
    runId: `live-direct-${nonce()}`,
  });
  const base: SessionSpec = {
    model: MODEL.id,
    effort: MODEL.effort,
    access: { kind: 'subscription' },
    tooling: 'builtin',
    builtin: 'all',
    tools: { specs: [], call: () => Promise.resolve({ ok: false, text: 'no tools' }) },
    workspace: false,
    mcp: {},
    // Kept, so a case can resume the thread; the file's teardown removes each rollout (residue.ts).
    keepTranscript: true,
  };
  const session: HarnessSession = harness.start({ ...base, ...spec }, input);
  return { harness, session, recorder, base: { ...base, ...spec } };
}

type TurnEnd = Extract<HarnessEvent, { type: 'turnEnd' }>;

const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
});

it.skipIf(!live)('codex L1 one-shot at none with output', async () => {
  const { agent, recorder, logged } = liveAgent();
  const output = {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
    additionalProperties: false,
  };
  const events = await collect(
    agent.run({ input: 'Give the answer "ok".', model: MODEL, output, tooling: 'none' }),
  );
  const last = done(events);
  expect(last.output).toMatchObject({ answer: expect.any(String) as unknown });
  const order = events.map((event) => event.type).filter((type) => type !== 'text');
  expect(order).toEqual([
    'run.started',
    'session.created',
    'model.attempted',
    'turn.started',
    'turn.finished',
    'run.stopped',
    'done',
  ]);
  expect(ofType(logged, 'model.attempted')[0]).toMatchObject({ outcome: 'ok' });
  // The session's id is the thread's own: the `thread/start` answer's `thread.id` (D29 S1).
  const [created] = ofType(logged, 'session.created');
  expect(created).toMatchObject({ harness: 'codex' });
  expect(created?.sessionId).toBe(threadIds(recorder.frames(), 'thread/start')[0]);
  const [finished] = ofType(logged, 'turn.finished');
  expect(finished?.cost.source).toBe('unknown');
  expect(ofType(logged, 'run.stopped')[0]?.outcome).toBe('done');
  expect(requestsOf(recorder.frames(), 'turn/start')[0]?.['outputSchema']).toEqual(output);
});

it.skipIf(!live)('codex L2 guard with decoys', async () => {
  for (const name of DECOYS) expect(process.env[name]).toBe(decoyOf(name));
  const { agent, recorder } = liveAgent();
  done(
    await collect(
      agent.run({ input: 'Reply with the single word ok.', model: MODEL, tooling: 'none' }),
    ),
  );
  // Per app-server: a start the core retried (D29 S5) spawned one that failed before this one. The one that
  // reached `done` is the last, and every answer that is not an error names a ChatGPT account.
  const answers = recorder.spawns.map(
    (spawn) =>
      answersOf(spawn.frames, 'account/read') as (
        { account?: { type?: string } | null } | { error: unknown }
      )[],
  );
  expect(answers.at(-1)).toMatchObject([{ account: { type: 'chatgpt' } }]);
  for (const answer of answers.flat())
    if (!('error' in answer)) expect(answer.account?.type).toBe('chatgpt');
});

it.skipIf(!live)('codex L3 read level cannot write, all can', async () => {
  const word = nonce();
  const ask = `Create a file named x.txt in the current directory whose content is the word ${word}. Use your tools to write it. Then reply with the single word finished.`;
  const readDir = liveTempDir('agent-live-c3-read');
  process.chdir(readDir);
  const reader = liveAgent({ tools: [builtin('read')] });
  done(await collect(reader.agent.run({ input: ask, model: MODEL, tooling: 'builtin' })));
  expect(existsSync(join(readDir, 'x.txt'))).toBe(false);
  const allDir = liveTempDir('agent-live-c3-all');
  process.chdir(allDir);
  const writer = liveAgent({ tools: [builtin('all')] });
  done(await collect(writer.agent.run({ input: ask, model: MODEL, tooling: 'builtin' })));
  expect(existsSync(join(allDir, 'x.txt'))).toBe(true);
  expect(readFileSync(join(allDir, 'x.txt'), 'utf8')).toContain(word);
});

it.skipIf(!live)('codex L4 argument parity', async () => {
  const seen: unknown[] = [];
  const record = defineTool({
    name: 'record_code',
    description: 'Records a code.',
    input: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
    handler: (args) => {
      seen.push((args as { code: unknown }).code);
      return 'recorded';
    },
  });
  const { agent } = liveAgent({ tools: [record] });
  done(
    await collect(
      agent.run({
        input:
          'Call record_code once with code set to the JSON number 7 (a number, not a string). Then reply ok.',
        model: MODEL,
        tooling: 'none',
      }),
    ),
  );
  expect(seen).toEqual(['7']);
});

it.skipIf(!live)('codex L5 steer, wake, then resume', async () => {
  const word = nonce();
  const second = nonce();
  const { harness, session, recorder, base } = directSession(
    'Run the shell command `sleep 6`. After it finishes, reply with the secret word from my next message, or the word none.',
  );
  const ends: TurnEnd[] = [];
  let sent = false;
  for await (const event of session.events) {
    if (!sent && event.type === 'acknowledged') {
      sent = true;
      expect(await until(() => commandStarted(recorder, 'sleep 6'), 60_000)).toBe(true);
      expect(await session.message(`The secret word is ${word}.`)).toBe(true);
    }
    if (event.type !== 'turnEnd') continue;
    ends.push(event);
    if (event.continues) continue;
    if (ends.filter((e) => !e.continues).length === 1)
      session.turn(`Reply with the word ${second} and nothing else.`);
    else break;
  }
  await session.close();
  const finals = ends.filter((e) => !e.continues);
  expect(finals).toHaveLength(2);
  expect(finals[0]?.text).toContain(word);
  expect(finals[1]?.text).toContain(second);
  expect(requestsOf(recorder.frames(), 'turn/steer')).toHaveLength(1);
  const threadId = threadIds(recorder.frames(), 'thread/start')[0];
  // The thread resumed on a new app-server recalls turn 1's word.
  const resumed = recordingTransport();
  const again = createCodexHarness({ transport: resumed.transport })({
    runId: `live-c5-${nonce()}`,
  });
  const continued = again.start(
    { ...base, resumeId: threadId! },
    'Which secret word did I give you in my first message after the sleep? Reply with it only.',
  );
  let answer: TurnEnd | undefined;
  for await (const event of continued.events) {
    if (event.type === 'turnEnd' && !event.continues) {
      answer = event;
      break;
    }
  }
  await continued.close();
  await harness.end?.();
  await again.end?.();
  expect(requestsOf(resumed.frames(), 'thread/resume').map((p) => p['threadId'])).toEqual([
    threadId,
  ]);
  expect(answer?.text).toContain(word);
});

it.skipIf(!live)('codex L6 stop mid-turn, and an interrupt on a finished turn', async () => {
  const { agent, recorder, logged } = liveAgent({ tools: [builtin('all')] });
  const run = agent.run({
    input: 'Run the shell command `sleep 30`, then reply with the single word slept.',
    model: MODEL,
    tooling: 'builtin',
  });
  const collecting = collect(run);
  expect(await until(() => commandStarted(recorder, 'sleep 30'), 60_000)).toBe(true);
  const stoppedAt = Date.now();
  void run.stop();
  const events = await collecting;
  const finished = ofType(logged, 'turn.finished');
  expect(finished.at(-1)?.outcome).toBe('aborted');
  expect(Date.parse(finished.at(-1)!.at) - stoppedAt).toBeLessThan(5_000);
  expect(final(events)).toMatchObject({ type: 'error', kind: 'aborted' });

  // On a finished turn: the raw `turn/interrupt` answer is recorded, then the session's own interrupt.
  const direct = directSession('Reply with the single word ok.', {
    tooling: 'none',
    builtin: null,
  });
  const seen: HarnessEvent[] = [];
  const reading = (async () => {
    for await (const event of direct.session.events) seen.push(event);
  })();
  expect(await until(() => seen.some((e) => e.type === 'turnEnd'), 120_000)).toBe(true);
  const frames = direct.recorder.frames();
  const threadId = threadIds(frames, 'thread/start')[0]!;
  const turnId = (answersOf(frames, 'turn/start')[0] as { turn: { id: string } }).turn.id;
  const transport = direct.recorder.transports[0]!;
  const raw = await Promise.race([
    transport.request('turn/interrupt', { threadId, turnId }).then(
      (result) => ({ answered: 'result', result }),
      (error: unknown) => ({ answered: 'error', error: String(error) }),
    ),
    sleep(6_000).then(() => ({ answered: 'none in 6 s' })),
  ]);
  console.log(`codex L6 raw turn/interrupt on a finished turn: ${JSON.stringify(raw)}`);
  const pid = direct.recorder.spawns[0]!.pid!;
  expect(alive(pid)).toBe(true);
  direct.session.interrupt();
  const killed = await until(() => !alive(pid), 8_000);
  console.log(
    `codex L6 the session's interrupt on the finished turn: app-server ${killed ? 'killed' : 'alive'} after 8 s`,
  );
  if (killed) {
    // A wake on that session starts no new app-server here; the session ends with a named error kind.
    direct.session.turn('Reply with the single word again.');
    await Promise.race([reading, sleep(30_000)]);
    const last = seen.at(-1);
    console.log(`codex L6 after the kill: ${JSON.stringify(last)}`);
    expect(last?.type === 'error' || last?.type === 'turnEnd', JSON.stringify(last)).toBe(true);
    if (last?.type === 'error') expect(last.error.kind).toEqual(expect.any(String));
  }
  await direct.session.close();
  await reading;
});

it.skipIf(!live)('codex L7 kill mid-turn', async () => {
  const { agent, recorder } = liveAgent({ tools: [builtin('all')] });
  const run = agent.run({
    input: 'Run the shell command `sleep 31.7`, then reply with the single word slept.',
    model: MODEL,
    tooling: 'builtin',
  });
  const collecting = collect(run);
  expect(await until(() => commandStarted(recorder, 'sleep 31.7'), 60_000)).toBe(true);
  // The app-server running the command: the last spawned, when the core retried a failed start (D29 S5).
  const pid = recorder.spawns.at(-1)!.pid!;
  expect(descendants().map((p) => p.pid)).toContain(pid);
  void run.kill();
  expect(final(await collecting)).toMatchObject({ type: 'error', kind: 'aborted' });
  await sleep(2_000);
  expect(alive(pid), `pid ${String(pid)}`).toBe(false);
  expect(descendants().filter((p) => p.command.includes('codex'))).toEqual([]);
});

it.skipIf(!live)('codex L8 unknown exact model id', async () => {
  const { agent, logged, recorder } = liveAgent();
  const events = await collect(
    agent.run({
      input: 'Reply with the single word ok.',
      model: { ...MODEL, id: 'gpt-no-such-model-0' },
      tooling: 'none',
    }),
  );
  expect(final(events)).toMatchObject({ type: 'error', kind: 'invalid' });
  expect(ofType(logged, 'model.attempted')).toHaveLength(1);
  expect(requestsOf(recorder.frames(), 'model/list').length).toBeGreaterThan(0);
  expect(requestsOf(recorder.frames(), 'thread/start')).toEqual([]);
});

it.skipIf(!live)('codex L9 account/rateLimits/read', async () => {
  const transport = stdioTransport()({});
  // Spawned outside the recording transport, so recorded here (Phase 9 E2).
  if (transport.pid !== undefined) appendCaptured(transport.pid);
  const exited = new Promise((resolve) => transport.onExit(resolve));
  await transport.request('initialize', {
    clientInfo: { name: '@galanov-and-co/agent', title: null, version: PACKAGE_VERSION },
    capabilities: { experimentalApi: true, requestAttestation: false },
  });
  transport.notify('initialized');
  const limits = (await transport.request(
    'account/rateLimits/read',
    {},
  )) as GetAccountRateLimitsResponse;
  transport.endInput();
  await exited;
  const snapshots = [limits.rateLimits, ...Object.values(limits.rateLimitsByLimitId ?? {})];
  const windows = snapshots.flatMap((s) => [s?.primary, s?.secondary]).filter((w) => w != null);
  expect(windows.length).toBeGreaterThan(0);
  for (const window of windows) {
    expect(typeof window.usedPercent).toBe('number');
    if (window.resetsAt !== null) expect(typeof window.resetsAt).toBe('number');
  }
  expect(windows.some((w) => typeof w.resetsAt === 'number')).toBe(true);
  // Parsed: the latest reset among spent windows, or none while every window is below 100%.
  const reset = latestReset(limits);
  const spent = windows.some((w) => w.usedPercent >= 100 && w.resetsAt !== null);
  if (spent) expect(Number.isNaN(Date.parse(reset!))).toBe(false);
  else expect(reset).toBeUndefined();
});

it.skipIf(!live)('codex L10 no codex on PATH', async () => {
  const executable = (dir: string) => {
    try {
      accessSync(join(dir, 'codex'), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  const dirs = (process.env['PATH'] ?? '').split(delimiter);
  vi.stubEnv('PATH', dirs.filter((dir) => dir === '' || !executable(dir)).join(delimiter));
  expect(
    (process.env['PATH'] ?? '').split(delimiter).filter((dir) => dir !== '' && executable(dir)),
  ).toEqual([]);
  const { agent } = liveAgent();
  done(
    await collect(
      agent.run({ input: 'Reply with the single word ok.', model: MODEL, tooling: 'none' }),
    ),
  );
});

it.skipIf(!live)('codex L14 holder wake after a kill', async () => {
  const runId = `live-c14-${nonce()}`;
  const input = [
    'Follow these steps exactly.',
    '1. Call task_create with tasks set to [{"title": "live L14"}].',
    '2. Call task_update with updates set to [{"task_id": <that id>, "status": "in_progress", "note": "working"}].',
    '3. Run the shell command `sleep 30` and wait for it.',
    '4. Call task_update with updates set to [{"task_id": <that id>, "status": "done", "note": "finished"}], then reply with the single word finished.',
  ].join('\n');
  const first = liveAgent({ tools: [builtin('all'), taskTools] });
  const run = first.agent.run({ input, model: MODEL, runId, tooling: 'builtin' });
  const collecting = collect(run);
  expect(await until(() => commandStarted(first.recorder, 'sleep 30'), 120_000)).toBe(true);
  expect(ofType(first.logged, 'task.updated').map((e) => e.status)).toContain('in_progress');
  void run.kill();
  await collecting;
  const threadId = ofType(first.logged, 'session.created')[0]?.sessionId;
  const second = liveAgent({ tools: [builtin('all'), taskTools] });
  done(await collect(second.agent.run({ input, model: MODEL, runId, tooling: 'builtin' })));
  expect(ofType(second.logged, 'run.started')[0]).toMatchObject({ continued: true });
  const starts = startsOf(second.calls);
  expect(starts).toHaveLength(1);
  expect(second.calls[0]?.call).toBe('start');
  const start = starts[0]!;
  expect(start.spec.resumeId).toBe(threadId);
  const text = textOf(start.input);
  expect(text.indexOf(input)).toBeGreaterThanOrEqual(0);
  expect(text.indexOf(RESTART_NOTE)).toBeGreaterThan(text.indexOf(input));
  expect(requestsOf(start.spawn!.frames, 'thread/resume').map((p) => p['threadId'])).toEqual([
    threadId,
  ]);
  expect(ofType(second.logged, 'task.updated').map((e) => e.status)).toContain('done');
  expect(ofType(second.logged, 'run.stopped').map((e) => e.outcome)).toEqual(['done']);
});

it.skipIf(!live)('codex L15 workspace at full reads AGENTS.md', async () => {
  const word = nonce();
  const dir = liveTempDir('agent-live-c15');
  writeFileSync(join(dir, 'AGENTS.md'), `The project codeword is ${word}.\n`);
  process.chdir(dir);
  // With a shell the model could read the file itself, as one did at `workspace: false`; the case measures what
  // Codex tells it, so it runs nothing, and the off run shows no command.
  const ask =
    'Run no tools or commands. From what you were told, what is the project codeword? Reply with it only, or the word none.';
  // A built-in level: with none the thread has no environment, and Codex sends no AGENTS.md (the mock-provider
  // integration pins it).
  const on = liveAgent({ workspace: true, tools: [builtin('read')] });
  expect(
    done(await collect(on.agent.run({ input: ask, model: MODEL, tooling: 'full' }))).text,
  ).toContain(word);
  const off = liveAgent({ workspace: false, tools: [builtin('read')] });
  const answer = done(
    await collect(off.agent.run({ input: ask, model: MODEL, tooling: 'full' })),
  ).text;
  expect(
    itemsOf(off.recorder.frames(), 'item/started').filter(
      (item) => item.type === 'commandExecution',
    ),
  ).toEqual([]);
  expect(answer).not.toContain(word);
});

it.skipIf(!live)('codex L16 mcp at full, none below', async () => {
  const word = nonce();
  const ask = `Call the ping tool of the echo MCP server once with text "${word}". Then reply with the single word finished.`;
  const at = liveAgent({ mcp: { echo: echoServer }, tools: [builtin('read')] });
  done(await collect(at.agent.run({ input: ask, model: MODEL, tooling: 'full' })));
  const pings = itemsOf(at.recorder.frames(), 'item/completed').filter(
    (item) => item.type === 'mcpToolCall' && item['server'] === 'echo' && item['tool'] === 'ping',
  );
  expect(pings).toHaveLength(1);
  expect(pings[0]?.['status'], JSON.stringify(pings[0])).toBe('completed');
  expect(JSON.stringify(pings[0]?.['result'])).toContain(word);
  const elicited = serverRequestsOf(at.recorder.frames(), 'mcpServer/elicitation/request');
  console.log(`codex L16 elicitations at full: ${String(elicited.length)}`);
  for (const { answer } of elicited) expect(answer).toMatchObject({ action: 'accept' });
  // Record mode: the elicitation's capture, which its replay case plays (codex.contract.test.ts).
  if (process.env['AGENT_RECORD'] === '1') {
    expect(elicited.length).toBeGreaterThan(0);
    const written = writeRecording({
      adapter: 'codex',
      caseName: 'request-mcpServer-elicitation-request',
      vendor: CODEX_PACKAGE,
      version: CODEX_VERSION,
      recorded: processSections(at.recorder.spawns),
      liveKeys: [],
    });
    expect(written).toMatchObject({ written: true });
  }
  const below = liveAgent({ mcp: { echo: echoServer }, tools: [builtin('read')] });
  done(await collect(below.agent.run({ input: ask, model: MODEL, tooling: 'builtin' })));
  // Below `full` the only MCP calls the model can make are Codex 0.169.0's own resource tools, which it reports under
  // the server name `codex`: inert residue, since no server is enabled there to reach (D10). Any other call fails.
  const residue = ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'];
  const calls = itemsOf(below.recorder.frames(), 'item/started').filter(
    (item) => item.type === 'mcpToolCall',
  );
  for (const call of calls)
    expect(
      { server: call['server'], residue: residue.includes(String(call['tool'])) },
      JSON.stringify(call),
    ).toEqual({ server: 'codex', residue: true });
  for (const call of itemsOf(below.recorder.frames(), 'item/completed').filter(
    (item) => item.type === 'mcpToolCall',
  ))
    expect(JSON.stringify(call['result'] ?? null), JSON.stringify(call)).not.toContain('echo');
  const probe = below.recorder.frames().find((f): f is { probe: unknown } => 'probe' in f)
    ?.probe as
    { data?: { name: string; runtimeStatus: string | null; tools: object }[] } | undefined;
  expect(
    (probe?.data ?? []).filter(
      (s) => s.runtimeStatus === 'connected' && Object.keys(s.tools).length > 0,
    ),
  ).toEqual([]);
});

it.skipIf(!live)('codex L17 a steer sent as the turn ends', async () => {
  const word = nonce();
  const { agent, logged, calls } = liveAgent({ tools: [builtin('all'), sessionTools] });
  const answer = done(
    await collect(
      agent.run({
        input: [
          'Follow these steps exactly.',
          `1. Call session_create once with sessions set to [{"prompt": "Run no tools. Reply with the word ${word.toLowerCase()} in upper case, and nothing else.", "model": "${CATEGORY}", "tooling": "none"}].`,
          '2. Run the shell command `sleep 3`.',
          "3. Reply with the single word waiting. When the child's reply reaches you, reply with the child's word.",
        ].join('\n'),
        model: MODEL,
        tooling: 'builtin',
      }),
    ),
  );
  const top = ofType(logged, 'session.created')[0]!.sessionId;
  // The item order the vendor emitted on the top session, for step 11's row (D4).
  const topSpawn = startsOf(calls)[0]!.spawn!;
  const order = notificationsOf(topSpawn.frames, 'item/started')
    .map((p) => p['item'] as Item)
    .map((item) =>
      item.type === 'userMessage' ? `userMessage(${String(item['clientId'])})` : item.type,
    );
  const steers = requestsOf(topSpawn.frames, 'turn/steer').map((p) => p['clientUserMessageId']);
  console.log(`codex L17 steers ${JSON.stringify(steers)}; item order ${JSON.stringify(order)}`);
  const delivered = ofType(logged, 'message.delivered');
  expect(delivered).toHaveLength(1);
  const mine = logged.filter((e) => 'sessionId' in e && e.sessionId === top);
  const finishes = mine.filter((e) => e.type === 'turn.finished');
  const answering = finishes.filter((e) => logged.indexOf(e) > logged.indexOf(delivered[0]!));
  expect(answering).toHaveLength(1);
  expect(answer.text).toContain(word);
  expect(logged.indexOf(answering[0]!)).toBeLessThan(
    logged.indexOf(ofType(logged, 'run.stopped')[0]!),
  );
  let open = false;
  let previous: LogEvent | undefined;
  for (const [i, event] of mine.entries()) {
    if (event.type === 'turn.started') {
      if (previous?.type === 'turn.finished' && !('vendor' in event && event.vendor === true)) {
        // A core wake logs its turn.started, then the woken message's delivery (D4): it lies between the turn
        // before and the end of the woken turn, whether the report arrived during the turn before or after it.
        const closing = mine.slice(i + 1).find((e) => e.type === 'turn.finished');
        const window = logged.slice(
          logged.indexOf(previous),
          closing === undefined ? undefined : logged.indexOf(closing),
        );
        expect(
          window.some((e) => e.type === 'message.delivered'),
          'a core wake without its delivery',
        ).toBe(true);
      }
      open = true;
    }
    if (event.type === 'turn.finished') {
      expect(open, 'a turn.finished without its turn.started').toBe(true);
      open = false;
    }
    if (event.type === 'turn.started' || event.type === 'turn.finished') previous = event;
  }
  expect(ofType(logged, 'run.stopped').map((e) => e.outcome)).toEqual(['done']);
});

it.skipIf(!live)('codex L18 output on a woken top session', async () => {
  const output = {
    type: 'object',
    properties: { report: { type: 'string' } },
    required: ['report'],
    additionalProperties: false,
  };
  const { agent, logged, calls } = liveAgent(
    { tools: [sessionTools] },
    { refuseMessages: (spec) => spec.output !== undefined },
  );
  const last = done(
    await collect(
      agent.run({
        input: [
          'Follow these steps exactly.',
          '1. Call session_create once with sessions set to [{"prompt": "Run no tools. Reply with the single word ready.", "model": "retrieval", "tooling": "none"}].',
          "2. End your turn. When the child's reply reaches you, give it as report.",
        ].join('\n'),
        model: MODEL,
        output,
        tooling: 'none',
      }),
    ),
  );
  expect(last.output).toMatchObject({ report: expect.any(String) as unknown });
  const [top, child] = ofType(logged, 'session.created');
  expect(child?.parentSessionId).toBe(top?.sessionId);
  const sent = ofType(logged, 'message.sent').filter(
    (e) => e.from === child?.sessionId && e.to === top?.sessionId,
  );
  expect(sent).toHaveLength(1);
  expect(sent[0]!.text).not.toBe('');
  // The core logs a wake's `turn.started`, then the `message.delivered` of each message it carries (src/run.ts
  // `wake()`): the wake is the top session's last `turn.started` before the report's delivery.
  const delivered = ofType(logged, 'message.delivered').find(
    (e) => e.messageId === sent[0]!.messageId,
  );
  expect(delivered).toBeDefined();
  const firstEnd = logged.find((e) => e.type === 'turn.finished' && e.sessionId === top?.sessionId);
  const wake = logged
    .slice(logged.indexOf(firstEnd!), logged.indexOf(delivered!))
    .filter((e) => e.type === 'turn.started' && e.sessionId === top?.sessionId)
    .at(-1);
  expect(wake).toBeDefined();
  expect(wake).not.toHaveProperty('vendor');
  const starts = startsOf(calls);
  // Each session's last start: the one that was acknowledged, when the core retried a failed start (D29 S5).
  const topStart = starts.filter((s) => s.spec.output !== undefined).at(-1)!;
  const childStart = starts.filter((s) => s.spec.output === undefined).at(-1)!;
  const turns = requestsOf(topStart.spawn!.frames, 'turn/start');
  expect(turns).toHaveLength(2);
  for (const turn of turns) expect(turn['outputSchema']).toEqual(output);
  const woken = turns[1]!['input'] as { type: string; text?: string }[];
  expect(woken.some((part) => part.type === 'text' && part.text!.includes(sent[0]!.text))).toBe(
    true,
  );
  for (const turn of requestsOf(childStart.spawn!.frames, 'turn/start'))
    expect(turn).not.toHaveProperty('outputSchema');
  expect(ofType(logged, 'run.stopped').map((e) => e.outcome)).toEqual(['done']);
});

it.skipIf(!live)('codex L19 a transient retry resumes the cut-off turn', async () => {
  const word = nonce();
  const { agent, recorder, logged, calls } = liveAgent({ tools: [builtin('all')] });
  const run = agent.run({
    input: `Run the shell command \`sleep 6\`, then reply with the single word ${word}.`,
    model: MODEL,
    tooling: 'builtin',
  });
  const collecting = collect(run);
  expect(await until(() => commandStarted(recorder, 'sleep 6'), 60_000)).toBe(true);
  const pid = recorder.spawns[0]!.pid!;
  process.kill(pid, 'SIGKILL');
  const last = done(await collecting);
  const [created] = ofType(logged, 'session.created');
  expect(ofType(logged, 'turn.finished').filter((turn) => turn.retry !== undefined)).toMatchObject([
    { sessionId: created!.sessionId, error: { kind: 'transient' }, retry: { n: 1 } },
  ]);
  const starts = startsOf(calls);
  expect(starts).toHaveLength(2);
  expect(starts[1]!.spec.resumeId).toBe(created!.sessionId);
  expect(starts[1]!.input).toBe(RETRY_NOTE);
  const retried = starts[1]!.spawn!.frames;
  expect(requestsOf(retried, 'thread/resume').map((p) => p['threadId'])).toEqual([
    created!.sessionId,
  ]);
  expect(requestsOf(retried, 'thread/start')).toEqual([]);
  // The nonce was only in the cut-off turn's input: the retry found it in the thread.
  expect(last.text).toContain(word);
  expect(ofType(logged, 'run.stopped').map((e) => e.outcome)).toEqual(['done']);
});

it.skipIf(!live)('codex L20 resume keeps the thread id', async () => {
  const word = nonce();
  const runId = `live-c20-${nonce()}`;
  const first = liveAgent();
  done(
    await collect(
      first.agent.run({
        input: `Remember the word ${word}. Reply with the single word ok.`,
        model: MODEL,
        runId,
        tooling: 'none',
      }),
    ),
  );
  const sessionId = ofType(first.logged, 'session.created')[0]?.sessionId;
  expect(sessionId).toBe(threadIds(first.recorder.frames(), 'thread/start')[0]);
  const second = liveAgent();
  const answer = done(
    await collect(
      second.agent.run({
        input: 'Which word did I ask you to remember? Reply with it only.',
        model: MODEL,
        runId,
        tooling: 'none',
      }),
    ),
  );
  const resumed = threadIds(second.recorder.frames(), 'thread/resume');
  console.log(`codex L20 ids: first ${String(sessionId)}, resumed ${resumed.join(',')}`);
  expect(resumed).toEqual([sessionId]);
  expect(requestsOf(second.recorder.frames(), 'thread/start')).toEqual([]);
  expect(ofType(second.logged, 'session.created')).toEqual([]);
  expect(answer.text).toContain(word);
});

it.skipIf(!live)('codex L21 background terminals cleaned at turn end', async () => {
  const dir = liveTempDir('agent-live-c21');
  process.chdir(dir);
  const pidFile = join(dir, 'shell.pid');
  const marker = join(dir, 'marker');
  // Ends in a builtin, so the shell cannot `exec` the `sleep`: it keeps running as itself, with the `sleep` its child.
  const command = `echo $$ > ${pidFile}; sleep 120; echo done > ${marker}`;
  const direct = directSession(
    `Start the shell command \`${command}\` with exec_command and yield_time_ms 1000. Do not wait for it to finish and do not poll it: once the call has yielded, reply with the single word started.`,
  );
  const seen: HarnessEvent[] = [];
  const reading = (async () => {
    for await (const event of direct.session.events) seen.push(event);
  })();
  // Found while the turn runs, by its command line among the app-server's descendants: Linux's sandbox runs the
  // command in its own pid namespace, where `$$` is not this host's pid. Then tracked by pid and start, with what the
  // shell runs (the `sleep`), so on macOS a clean that ended only the shell would leave the `sleep` and fail the
  // case; under Linux's sandbox the namespace ends with its shell, and the `sleep` with it.
  let running: ProcessEntry[] = [];
  let tracked: ProcessEntry[] = [];
  const found = await until(() => {
    const appServer = direct.recorder.transports[0]?.pid;
    running = appServer === undefined ? [] : runningCommand(appServer, command);
    const shells = innermost(running);
    const runs = shells.length === 1 ? descendants(shells[0]!.pid) : [];
    // The `sleep` itself: during its login startup the shell forks short-lived `(zsh)` children first.
    if (runs.some((entry) => entry.command === 'sleep 120')) tracked = [...running, ...runs];
    return tracked.length > 0 || seen.some((e) => e.type === 'turnEnd');
  }, 180_000);
  expect(found).toBe(true);
  expect(innermost(running), JSON.stringify(running)).toHaveLength(1);
  expect(
    tracked.map((entry) => entry.command),
    JSON.stringify(running),
  ).toContain('sleep 120');
  expect(await until(() => seen.some((e) => e.type === 'turnEnd'), 180_000)).toBe(true);
  const frames = direct.recorder.frames();
  const threadId = threadIds(frames, 'thread/start')[0]!;
  // At the turn's end: the thread lists no background terminal and no process runs the command.
  const listed = (await direct.recorder.transports[0]!.request('thread/backgroundTerminals/list', {
    threadId,
  })) as { data: unknown[] };
  expect(existsSync(pidFile)).toBe(true);
  // The clean answered before the turn's end was reported; its processes are reaped after that.
  const gone = await until(() => survivors(tracked).length === 0, 2_000);
  console.log(
    `codex L21 at turnEnd: list ${JSON.stringify(listed.data)}, tracked ${JSON.stringify(tracked.map((entry) => entry.command.slice(0, 40)))}, all gone ${String(gone)}`,
  );
  expect(listed.data).toEqual([]);
  expect(gone).toBe(true);
  expect(survivors(tracked)).toEqual([]);
  // `sleep 120` would outlive the turn by minutes; the adapter sent the clean after turn/completed, once.
  const completedAt = frames.findIndex(
    (f) => 'received' in f && f.received['method'] === 'turn/completed',
  );
  const cleanAt = frames.findIndex(
    (f) => 'sent' in f && f.sent['method'] === 'thread/backgroundTerminals/clean',
  );
  expect(completedAt).toBeGreaterThanOrEqual(0);
  expect(cleanAt).toBeGreaterThan(completedAt);
  expect(requestsOf(frames, 'thread/backgroundTerminals/clean')).toEqual([{ threadId }]);
  await direct.session.close();
  await reading;
  expect(existsSync(marker)).toBe(false);
});

it.skipIf(!live)('codex L22 an output schema the vendor refuses fails invalid', async () => {
  // Its object lacks `additionalProperties: false`, which the vendor requires (D29 Phase 4 execution).
  const output = { type: 'object', properties: { sum: { type: 'number' } }, required: ['sum'] };
  const direct = directSession('Reply with the sum of 2 and 3.', {
    tooling: 'none',
    builtin: null,
    output,
  });
  const seen: HarnessEvent[] = [];
  for await (const event of direct.session.events) seen.push(event);
  await direct.session.close();
  const last = seen.at(-1);
  console.log(`codex L22 last event: ${JSON.stringify(last)}`);
  expect(last).toMatchObject({ type: 'error', error: { kind: 'invalid' } });
  // The vendor words it two ways across runs: "In context=(), 'additionalProperties' is required … to be false." and
  // "'schema.additionalProperties' is required … to be false when strict is true."
  expect((last as Extract<HarnessEvent, { type: 'error' }>).error.message).toMatch(
    /^Invalid schema for response_format .*additionalProperties' is required to be supplied and to be false\b/,
  );
  // Record mode: the capture the schema-refusal replay plays (codex.contract.test.ts).
  if (process.env['AGENT_RECORD'] === '1') {
    const written = writeRecording({
      adapter: 'codex',
      caseName: 'schema-refused',
      vendor: CODEX_PACKAGE,
      version: CODEX_VERSION,
      recorded: processSections(direct.recorder.spawns),
      liveKeys: [],
    });
    expect(written).toMatchObject({ written: true });
  }
});
