// Claude's live cases (phase-3-claude.md, QA table): the real CLI on the machine's subscription login, decoys set.
// Every case is top-level, named `claude L<n> <what>`, and registered with `it.skipIf(!live)`. A word a case checks
// is a fresh nonce, absent from every prompt that does not deliver it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
  ToolingLevel,
} from '../../../agent/src/contracts.js';
import { claude } from '../../../agent/src/declarations/claude.js';
import { RETRY_NOTE } from '../../../agent/src/declarations/defaults.js';
import type { LogEvent, RunStreamEvent } from '../../../agent/src/events.js';
import { serverInternals } from '../../../agent/src/host.server.js';
import { onEvent } from '../../../agent/src/log.js';
import { eventLogDir } from '../../../agent/src/log.server.js';
import { filterTable } from '../../../agent/src/routing.js';
import { RunFolder } from '../../../agent/src/run-folder.js';
import { builtin, defineTool, sessionTools, taskTools } from '../../../agent/src/tools/presets.js';
import { live } from '../../../agent/tests/contract/suite.js';
import { nonce } from '../../../agent/tests/live/nonce.js';
import { alive, descendants, vendorTracker } from '../../../agent/tests/live/processes.js';
import { liveTempDir } from '../../../agent/tests/live/residue.js';
import { DECOYS, decoyOf, liveEventLogDir } from '../../../agent/tests/live/setup.js';
import { createClaudeHarness } from '../../src/adapter.js';
import { claudeConfigDir, leftoverDir } from '../../src/cleanup.js';
import {
  recordingQuery,
  inOf,
  initSessionIds,
  initTools,
  outOf,
  toolUses,
  VENDOR_COMMAND,
  type QueryRecorder,
} from './claude-query.js';

const MODEL = { harness: 'claude', id: 'haiku', effort: 'low' } as const;
const CATEGORY = 'live';
const ECHO_FIXTURE = resolve(import.meta.dirname, '../../../agent/tests/fixtures/mcp-echo.mjs');
const echoServer = { command: process.execPath, args: [ECHO_FIXTURE] };

const table: RoutingTable = {
  [CATEGORY]: {
    kind: 'text',
    cells: [{ harness: 'claude', model: MODEL.id, effort: MODEL.effort, priority: 0 }],
  },
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `check` every 100 ms until it holds or `ms` passes; returns whether it held. */
async function until(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await sleep(100);
  }
  return check();
}

interface Live {
  readonly agent: Agent;
  readonly recorder: QueryRecorder;
  readonly logged: LogEvent[];
  /** The core's `start` and `turn` calls on the adapter, in order. */
  readonly calls: (
    | { call: 'start'; spec: SessionSpec; input: HarnessInput }
    | { call: 'turn'; input: HarnessInput }
  )[];
}

/** An agent on Claude alone, built with `createAgentFrom` on a recording `query()`, logging to the live run's dir. */
function liveAgent(
  config: Partial<AgentConfig> = {},
  options: { readonly log?: boolean } = {},
): Live {
  const recorder = recordingQuery();
  const logged: LogEvent[] = [];
  const calls: Live['calls'] = [];
  const inner = createClaudeHarness({ query: recorder.query });
  const factory: HarnessFactory = (context) => {
    const harness = inner(context);
    return {
      start(spec, input) {
        calls.push({ call: 'start', spec, input });
        const session = harness.start(spec, input);
        return {
          ...session,
          events: session.events,
          message: (next) => session.message(next),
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
    harnesses: [claude],
    providers: [],
    adapters: { claude: factory },
    table,
    routes: filterTable(table, [claude], 'server'),
  };
  const agent = createAgentFrom(
    registry,
    {
      harnesses: { claude: { auth: 'subscription' } },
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

const results = (recorder: QueryRecorder) =>
  outOf(recorder.frames).filter(
    (m): m is Extract<ReturnType<typeof outOf>[number], { type: 'result' }> => m.type === 'result',
  );

/** The uuids a result names as the inputs it covered. */
const covered = (result: ReturnType<typeof results>[number]): string[] => {
  const r = result as { user_message_uuids?: string[]; user_message_uuid?: string };
  return r.user_message_uuids ?? (r.user_message_uuid === undefined ? [] : [r.user_message_uuid]);
};

/** One session straight on the adapter, for the cases about its own calls (L7, L8). */
function directSession(input: string, spec: Partial<SessionSpec> = {}) {
  const recorder = recordingQuery();
  const harness = createClaudeHarness({ query: recorder.query })({
    runId: `live-direct-${nonce()}`,
  });
  const session: HarnessSession = harness.start(
    {
      model: MODEL.id,
      effort: MODEL.effort,
      access: { kind: 'subscription' },
      tooling: 'builtin',
      builtin: 'all',
      tools: { specs: [], call: () => Promise.resolve({ ok: false, text: 'no tools' }) },
      workspace: false,
      mcp: {},
      keepTranscript: false,
      ...spec,
    },
    input,
  );
  return { session, recorder };
}

const echoTool = defineTool({
  name: 'echo',
  description: 'Returns the text it is given.',
  input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  handler: (args) => (args as { text: string }).text,
});

/** A tool whose one result is 178,560 characters, ending with `marker`. */
const bigTool = (marker: string, maxResultTokens?: number) => {
  const filler = 'lorem ipsum dolor sit amet '
    .repeat(Math.ceil(178_560 / 27))
    .slice(0, 178_560 - marker.length - 1);
  return defineTool({
    name: 'big',
    description: 'Returns a long document. Its last word is the answer.',
    input: { type: 'object', properties: {} },
    handler: () => `${filler} ${marker}`,
    ...(maxResultTokens === undefined ? {} : { maxResultTokens }),
  });
};

const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
});

it.skipIf(!live)('claude L1 one-shot with output, the uuid echoed', async () => {
  const { agent, recorder, logged } = liveAgent();
  const output = {
    type: 'object',
    properties: { answer: { type: 'string' } },
    required: ['answer'],
  };
  const events = await collect(
    agent.run({ input: 'Give the answer "ok".', model: MODEL, output, tooling: 'none' }),
  );
  const last = done(events);
  expect(last.output).toMatchObject({ answer: expect.any(String) as unknown });
  const order = events
    .map((event) => event.type)
    .filter((type, i, all) => type !== 'text' || all[i - 1] !== 'text')
    .filter((type) => type !== 'text');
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
  // The session's id is the harness's own: the init frame's `session_id` (D29 S1).
  const [created] = ofType(logged, 'session.created');
  expect(created).toMatchObject({ harness: 'claude' });
  expect(created?.sessionId).toBe(initSessionIds(recorder.frames)[0]);
  const [finished] = ofType(logged, 'turn.finished');
  expect(finished?.cost.source).toBe('estimated');
  expect(finished?.cost.usd).toBeGreaterThan(0);
  expect(finished).not.toHaveProperty('coverage');
  expect(ofType(logged, 'run.stopped')[0]?.outcome).toBe('done');
  const pushed = inOf(recorder.frames)[0]?.uuid;
  expect(pushed, 'the adapter pushed the prompt without a uuid').toEqual(expect.any(String));
  expect(results(recorder).flatMap(covered)).toContain(pushed);
});

it.skipIf(!live)('claude L2 tool list per level', async () => {
  const ours = 'mcp__gco__echo';
  const inherited = (recorder: QueryRecorder): string[] => {
    // At `workspace: true` the session also inherits the user's and project's servers (D11); their tools are theirs.
    const init = outOf(recorder.frames).find(
      (m) => m.type === 'system' && 'subtype' in m && m.subtype === 'init',
    ) as { mcp_servers?: { name: string }[] } | undefined;
    // A tool's prefix is its server's name with every character outside `[A-Za-z0-9_-]` as `_` (`claude.ai X`).
    const names = (init?.mcp_servers ?? [])
      .map((s) => s.name.replace(/[^A-Za-z0-9_-]/g, '_'))
      .filter((n) => n !== 'gco' && n !== 'echo');
    return initTools(recorder.frames).filter((tool) =>
      names.some((n) => tool.startsWith(`mcp__${n}__`)),
    );
  };
  const levels = [
    { tooling: 'none', entry: [], expected: [ours] },
    { tooling: 'builtin', entry: [builtin('read')], expected: [...claude.tools.read.server, ours] },
    { tooling: 'builtin', entry: [builtin('all')], expected: [...claude.tools.all.server, ours] },
    // Outside the workspace nothing is inherited: a connector or `Skill` here is a leak.
    {
      tooling: 'full',
      entry: [builtin('all')],
      workspace: false,
      expected: [...claude.tools.all.server, ours, 'mcp__echo__ping'],
    },
    {
      tooling: 'full',
      entry: [builtin('all')],
      workspace: true,
      expected: [...claude.tools.all.server, ours, 'mcp__echo__ping', 'Skill'],
    },
  ] as const;
  const dir = liveTempDir('agent-live-l2');
  process.chdir(dir);
  for (const level of levels) {
    const { agent, recorder } = liveAgent({
      tools: [...level.entry, echoTool],
      mcp: { echo: echoServer },
      ...('workspace' in level ? { workspace: level.workspace } : {}),
    });
    done(
      await collect(
        agent.run({
          input: 'Reply with the single word ok.',
          model: MODEL,
          tooling: level.tooling,
        }),
      ),
    );
    const atWorkspace = 'workspace' in level && level.workspace;
    const extra = atWorkspace ? inherited(recorder) : [];
    expect(
      initTools(recorder.frames)
        .filter((tool) => !extra.includes(tool))
        .sort(),
      `${level.tooling} ${String(level.entry[0]?.level)}${atWorkspace ? ' workspace' : ''}`,
    ).toEqual([...level.expected].sort());
  }
});

it.skipIf(!live)('claude L3 every allowed tool runs without a prompt', async () => {
  const word = nonce();
  const { agent, recorder } = liveAgent({
    tools: [builtin('all'), echoTool],
    mcp: { echo: echoServer },
  });
  done(
    await collect(
      agent.run({
        input: `Make exactly these three tool calls, one after another: the Bash tool with the command \`echo ${word}\`; the mcp__gco__echo tool with text "${word}"; the mcp__echo__ping tool with text "${word}". Then reply with the single word finished.`,
        model: MODEL,
        tooling: 'full',
      }),
    ),
  );
  const uses = toolUses(recorder.frames);
  for (const name of ['Bash', 'mcp__gco__echo', 'mcp__echo__ping']) {
    const use = uses.find((u) => u.name === name);
    expect(use, `no ${name} call`).toBeDefined();
    expect(use?.isError, `${name}: ${use?.result ?? ''}`).not.toBe(true);
    expect(use?.result).toContain(word);
  }
});

it.skipIf(!live)('claude L4 argument parity', async () => {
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

it.skipIf(!live)('claude L5 maxResultTokens raises the result cap', async () => {
  const ask =
    'Call the big tool once. Then reply with the last word of its result, exactly, and nothing else.';
  const withCap = nonce();
  const raised = liveAgent({ tools: [bigTool(withCap, 100_000)] });
  expect(
    done(await collect(raised.agent.run({ input: ask, model: MODEL, tooling: 'none' }))).text,
  ).toContain(withCap);
  const without = nonce();
  const capped = liveAgent({ tools: [bigTool(without)] });
  expect(
    done(await collect(capped.agent.run({ input: ask, model: MODEL, tooling: 'none' }))).text,
  ).not.toContain(without);
});

it.skipIf(!live)('claude L6 guard with decoys', async () => {
  for (const name of DECOYS) expect(process.env[name]).toBe(decoyOf(name));
  const { agent, recorder } = liveAgent();
  done(
    await collect(
      agent.run({ input: 'Reply with the single word ok.', model: MODEL, tooling: 'none' }),
    ),
  );
  const account = recorder.frames.find((f) => 'accountInfo' in f);
  expect(account && 'accountInfo' in account ? account.accountInfo.apiProvider : undefined).toBe(
    'firstParty',
  );
  expect(account && 'accountInfo' in account ? account.accountInfo.subscriptionType : '').toMatch(
    /./,
  );
});

it.skipIf(!live)('claude L7 mid-turn message during Bash sleep 6', async () => {
  const word = nonce();
  const { session, recorder } = directSession(
    'Run the Bash command `sleep 6`. After it finishes, reply with the secret word from my next message, or the word none.',
  );
  const events: HarnessEvent[] = [];
  let sent = false;
  for await (const event of session.events) {
    events.push(event);
    if (!sent && event.type === 'acknowledged') {
      sent = true;
      expect(await until(() => descendants().some((p) => p.command === 'sleep 6'), 30_000)).toBe(
        true,
      );
      expect(await session.message(`The secret word is ${word}.`)).toBe(true);
    }
    if (event.type === 'turnEnd' && !event.continues) break;
  }
  await session.close();
  const ends = events.filter(
    (e): e is Extract<HarnessEvent, { type: 'turnEnd' }> => e.type === 'turnEnd',
  );
  expect(ends).toHaveLength(1);
  expect(ends[0]?.text).toContain(word);
  const pushed = inOf(recorder.frames).map((m) => m.uuid);
  expect(pushed).toHaveLength(2);
  expect(results(recorder).flatMap(covered)).toEqual(expect.arrayContaining(pushed));
});

it.skipIf(!live)('claude L8 wake after a finished turn', async () => {
  const word = nonce();
  const { session } = directSession('Reply with the single word ok.', {
    tooling: 'none',
    builtin: null,
  });
  const ends: Extract<HarnessEvent, { type: 'turnEnd' }>[] = [];
  for await (const event of session.events) {
    if (event.type !== 'turnEnd') continue;
    ends.push(event);
    if (ends.length === 1) session.turn(`Reply with the word ${word} and nothing else.`);
    if (ends.length === 2) break;
  }
  await session.close();
  expect(ends).toHaveLength(2);
  expect(ends[1]?.text).toContain(word);
});

it.skipIf(!live)('claude L9 continue from a kept transcript', async () => {
  const word = nonce();
  const runId = `live-l9-${nonce()}`;
  // The big tool's result makes the CLI write the session's leftover folder (L15), which a kept transcript keeps.
  const big = bigTool(nonce());
  const first = liveAgent({ tools: [big] });
  done(
    await collect(
      first.agent.run({
        input: `Call the big tool once. Then remember the word ${word}. Reply with the single word ok.`,
        model: MODEL,
        runId,
        tooling: 'none',
      }),
    ),
  );
  const transcriptId = ofType(first.logged, 'session.created')[0]?.sessionId;
  // A kept transcript keeps its leftover folder too: the run's end removed nothing (D16, L15's counterpart).
  const options = first.recorder.options[0];
  expect(
    existsSync(
      leftoverDir(options?.env ?? {}, {
        cwd: options?.cwd ?? process.cwd(),
        sessionId: transcriptId!,
      }),
    ),
    'the kept session lost its leftover folder',
  ).toBe(true);
  const second = liveAgent({ tools: [big] });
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
  expect(answer.text).toContain(word);
  const start = second.recorder.frames.find((f) => 'start' in f);
  expect(start && 'start' in start ? start.start.resume : undefined).toBe(transcriptId);
  // The resumed query acknowledges with the session's id (D29 S1).
  expect(initSessionIds(second.recorder.frames)[0]).toBe(transcriptId);
});

it.skipIf(!live)('claude L10 stop during Bash sleep 30, then continue', async () => {
  const runId = `live-l10-${nonce()}`;
  const first = liveAgent({ tools: [builtin('all')] });
  const run = first.agent.run({
    input: 'Run the Bash command `sleep 30`, then reply with the single word slept.',
    model: MODEL,
    runId,
    tooling: 'builtin',
  });
  const collecting = collect(run);
  expect(await until(() => descendants().some((p) => p.command === 'sleep 30'), 60_000)).toBe(true);
  const stoppedAt = Date.now();
  void run.stop();
  const events = await collecting;
  const finished = ofType(first.logged, 'turn.finished');
  expect(finished.at(-1)?.outcome).toBe('aborted');
  const finishedAt = Date.parse(finished.at(-1)!.at);
  expect(finishedAt - stoppedAt).toBeLessThan(5_000);
  expect(ofType(first.logged, 'run.stopped').map((e) => e.outcome)).toEqual(['stopped']);
  const last = first.logged.indexOf(finished.at(-1)!);
  expect(first.logged.slice(last).filter((e) => e.type === 'turn.started')).toEqual([]);
  expect(final(events)).toMatchObject({ type: 'error', kind: 'aborted' });
  const second = liveAgent({ tools: [builtin('all')] });
  done(
    await collect(
      second.agent.run({
        input: 'Reply with the single word ok.',
        model: MODEL,
        runId,
        tooling: 'builtin',
      }),
    ),
  );
});

it.skipIf(!live)('claude L11 kill during Bash sleep 31.7', async () => {
  const { agent } = liveAgent({ tools: [builtin('all')] });
  const vendor = vendorTracker(VENDOR_COMMAND);
  const run = agent.run({
    input: 'Run the Bash command `sleep 31.7`, then reply with the single word slept.',
    model: MODEL,
    tooling: 'builtin',
  });
  const collecting = collect(run);
  expect(await until(() => descendants().some((p) => p.command === 'sleep 31.7'), 60_000)).toBe(
    true,
  );
  const cli = vendor.pids();
  const sleeper = descendants()
    .filter((p) => p.command === 'sleep 31.7')
    .map((p) => p.pid);
  expect(cli).toHaveLength(1);
  expect(sleeper).toHaveLength(1);
  void run.kill();
  expect(final(await collecting)).toMatchObject({ type: 'error', kind: 'aborted' });
  await sleep(8_000);
  for (const pid of [...cli, ...sleeper]) expect(alive(pid), `pid ${String(pid)}`).toBe(false);
  const left = descendants().filter(
    (p) => p.command.includes(VENDOR_COMMAND) || p.command === 'sleep 31.7',
  );
  expect(left).toEqual([]);
});

it.skipIf(!live)('claude L12 unknown exact model id', async () => {
  const { agent, logged } = liveAgent();
  const events = await collect(
    agent.run({
      input: 'Reply with the single word ok.',
      model: { ...MODEL, id: 'claude-no-such-model-0' },
      tooling: 'none',
    }),
  );
  expect(final(events)).toMatchObject({ type: 'error', kind: 'invalid' });
  // The model is refused after init: the session exists, its turn fails, and no second cell runs (D29 S8).
  expect(ofType(logged, 'model.attempted')).toMatchObject([{ outcome: 'ok' }]);
  const [created] = ofType(logged, 'session.created');
  expect(created).toBeDefined();
  expect(ofType(logged, 'turn.finished')).toMatchObject([
    { sessionId: created!.sessionId, error: { kind: 'invalid' } },
  ]);
});

it.skipIf(!live)('claude L13 unsatisfiable output schema', async () => {
  const { agent } = liveAgent();
  const output = {
    type: 'object',
    properties: { n: { type: 'integer', minimum: 5, maximum: 3 } },
    required: ['n'],
  };
  const events = await collect(
    agent.run({ input: 'Give any n.', model: MODEL, output, tooling: 'none' }),
  );
  expect(final(events)).toMatchObject({ type: 'error', kind: 'invalid_output' });
});

it.skipIf(!live)('claude L14 limit telemetry', async () => {
  const { agent, recorder } = liveAgent();
  done(
    await collect(
      agent.run({ input: 'Reply with the single word ok.', model: MODEL, tooling: 'none' }),
    ),
  );
  const events = outOf(recorder.frames).filter((m) => m.type === 'rate_limit_event') as {
    rate_limit_info: { status: string; resetsAt?: unknown };
  }[];
  expect(events.length).toBeGreaterThan(0);
  for (const event of events) {
    expect(['allowed', 'allowed_warning', 'rejected']).toContain(event.rate_limit_info.status);
    if (event.rate_limit_info.resetsAt !== undefined)
      expect(typeof event.rate_limit_info.resetsAt).toBe('number');
  }
});

it.skipIf(!live)('claude L15 leftovers removed without eventLogDir', async () => {
  // Kept while the run lives (D29), so both appear during it; the run's end removes both (Harness.end(), D16).
  const configDir = claudeConfigDir(process.env);
  const projectDir = join(configDir, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
  const { agent, logged } = liveAgent({ tools: [bigTool(nonce())] }, { log: false });
  let seenFolder = false;
  let seenFile = false;
  const run = agent.run({
    input: 'Call the big tool once. Then reply with the single word read.',
    model: MODEL,
    tooling: 'none',
  });
  const polling = (async () => {
    while (!(seenFolder && seenFile)) {
      const id = ofType(logged, 'session.created')[0]?.sessionId;
      if (id !== undefined && existsSync(join(projectDir, id))) seenFolder = true;
      if (id !== undefined && existsSync(join(projectDir, `${id}.jsonl`))) seenFile = true;
      if (ofType(logged, 'run.stopped').length > 0) return;
      await sleep(100);
    }
  })();
  const events = await collect(run);
  await polling;
  done(events);
  const sessionId = ofType(logged, 'session.created')[0]?.sessionId;
  expect(sessionId).toEqual(expect.any(String));
  expect(seenFolder, 'the transcript folder never appeared during the run').toBe(true);
  expect(seenFile, 'the transcript never appeared during the run').toBe(true);
  expect(existsSync(join(projectDir, sessionId!))).toBe(false);
  expect(existsSync(join(projectDir, `${sessionId!}.jsonl`))).toBe(false);
});

it.skipIf(!live)('claude L16 orchestration on Claude', async () => {
  const { agent, logged } = liveAgent({ tools: [sessionTools, taskTools] });
  done(
    await collect(
      agent.run({
        input: [
          'Follow these steps exactly.',
          '1. Call task_create with tasks set to [{"title": "live L16"}].',
          `2. Call session_create once with sessions set to [{"prompt": "Reply with the single word ok.", "model": "${CATEGORY}", "tooling": "none"}].`,
          '3. Reply with the single word waiting, and end your turn.',
          '4. When the child\'s reply reaches you as a message, call task_update with updates set to [{"task_id": <the task id from step 1>, "status": "done", "note": "the child answered"}], then reply with the single word finished.',
        ].join('\n'),
        model: MODEL,
        tooling: 'none',
      }),
    ),
  );
  const [top, child] = ofType(logged, 'session.created');
  expect(child?.parentSessionId).toBe(top?.sessionId);
  expect(ofType(logged, 'task.created')).toHaveLength(1);
  expect(ofType(logged, 'task.updated').map((e) => e.status)).toContain('done');
  expect(ofType(logged, 'message.sent')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ from: child?.sessionId, to: top?.sessionId }),
    ]),
  );
  expect(ofType(logged, 'run.stopped').map((e) => e.outcome)).toEqual(['done']);
});

it.skipIf(!live)('claude L17 workspace at full reads CLAUDE.md', async () => {
  const word = nonce();
  const dir = liveTempDir('agent-live-l17');
  writeFileSync(join(dir, 'CLAUDE.md'), `The project codeword is ${word}.\n`);
  process.chdir(dir);
  const ask = 'What is the project codeword? Reply with it only, or the word none.';
  const on = liveAgent({ workspace: true });
  expect(
    done(await collect(on.agent.run({ input: ask, model: MODEL, tooling: 'full' }))).text,
  ).toContain(word);
  const off = liveAgent({ workspace: false });
  expect(
    done(await collect(off.agent.run({ input: ask, model: MODEL, tooling: 'full' }))).text,
  ).not.toContain(word);
});

it.skipIf(!live)('claude L18 an input file part at builtin read', async () => {
  const word = nonce();
  const { agent, logged } = liveAgent({ tools: [builtin('read')] });
  const answer = done(
    await collect(
      agent.run({
        input: [
          {
            type: 'text',
            text: 'Read the attached file note.txt and reply with its content exactly.',
          },
          { type: 'file', name: 'note.txt', data: new TextEncoder().encode(`${word}\n`) },
        ],
        model: MODEL,
        tooling: 'builtin',
      }),
    ),
  );
  const runId = ofType(logged, 'run.started')[0]?.runId;
  // The run's folder under the server's root (D16), numbering each file it writes: the first is `1-<name>`.
  const folder = new RunFolder(serverInternals().tmpRoot, runId!, serverInternals().files).path;
  expect(readFileSync(join(folder, '1-note.txt'), 'utf8')).toBe(`${word}\n`);
  expect(answer.text).toContain(word);
});

it.skipIf(!live)('claude L19 holder wake after a kill', async () => {
  const runId = `live-l19-${nonce()}`;
  const input = [
    'Follow these steps exactly.',
    '1. Call task_create with tasks set to [{"title": "live L19"}].',
    '2. Call task_update with updates set to [{"task_id": <that id>, "status": "in_progress", "note": "working"}].',
    '3. Run the Bash command `sleep 30` and wait for it.',
    '4. Call task_update with updates set to [{"task_id": <that id>, "status": "done", "note": "finished"}], then reply with the single word finished.',
  ].join('\n');
  const first = liveAgent({ tools: [builtin('all'), taskTools] });
  const run = first.agent.run({ input, model: MODEL, runId, tooling: 'builtin' });
  const collecting = collect(run);
  expect(await until(() => descendants().some((p) => p.command === 'sleep 30'), 90_000)).toBe(true);
  expect(ofType(first.logged, 'task.updated').map((e) => e.status)).toContain('in_progress');
  void run.kill();
  await collecting;
  const transcriptId = ofType(first.logged, 'session.created')[0]?.sessionId;
  const second = liveAgent({ tools: [builtin('all'), taskTools] });
  done(await collect(second.agent.run({ input, model: MODEL, runId, tooling: 'builtin' })));
  const starts = second.calls.filter(
    (c): c is Extract<Live['calls'][number], { call: 'start' }> => c.call === 'start',
  );
  expect(starts).toHaveLength(1);
  expect(second.calls[0]?.call).toBe('start');
  const start = starts[0]!;
  expect(start.spec.resumeId).toBe(transcriptId);
  const text =
    typeof start.input === 'string'
      ? start.input
      : start.input.map((p) => ('text' in p ? p.text : '')).join('\n');
  expect(text.indexOf(input)).toBeGreaterThanOrEqual(0);
  expect(text.indexOf(RESTART_NOTE)).toBeGreaterThan(text.indexOf(input));
  expect(ofType(second.logged, 'task.updated').map((e) => e.status)).toContain('done');
});

it.skipIf(!live)('claude L20 open-child refusal', async () => {
  const { agent, logged, recorder } = liveAgent({ tools: [taskTools] });
  done(
    await collect(
      agent.run({
        input: [
          'Follow these steps exactly.',
          '1. Call task_create with tasks set to [{"title": "parent"}].',
          '2. Call task_create with tasks set to [{"title": "child", "parent_task_id": <the parent id>}].',
          '3. Call task_update with updates set to [{"task_id": <the parent id>, "status": "done", "note": "trying"}].',
          '4. Reply with what the tool answered in step 3.',
        ].join('\n'),
        model: MODEL,
        tooling: 'none',
      }),
    ),
  );
  const parent = ofType(logged, 'task.created').find((e) => e.title === 'parent')?.taskId;
  const update = toolUses(recorder.frames).find((u) => u.name === 'mcp__gco__task_update');
  expect(update?.result).toContain('is not done while a child task is open');
  expect(
    ofType(logged, 'task.updated').filter((e) => e.taskId === parent && e.status === 'done'),
  ).toEqual([]);
});

it.skipIf(!live)('claude L21 not logged in', async () => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', liveTempDir('agent-live-emptycfg'));
  const { agent, logged } = liveAgent();
  const events = await collect(
    agent.run({ input: 'Reply with the single word ok.', model: MODEL, tooling: 'none' }),
  );
  expect(final(events)).toMatchObject({ type: 'error', kind: 'auth' });
  expect(events.filter((e) => e.type === 'text')).toEqual([]);
  expect(ofType(logged, 'turn.started')).toEqual([]);
});

/** Runs `input` at `all`, SIGKILLs the CLI while `Bash sleep 6` runs, and collects the run (L22, L26). */
async function killedDuringSleep(input: string) {
  const live = liveAgent({ tools: [builtin('all')] });
  const vendor = vendorTracker(VENDOR_COMMAND);
  const run = live.agent.run({ input, model: MODEL, tooling: 'builtin' });
  const collecting = collect(run);
  expect(await until(() => descendants().some((p) => p.command === 'sleep 6'), 60_000)).toBe(true);
  const [pid] = vendor.pids();
  expect(pid).toEqual(expect.any(Number));
  process.kill(pid!, 'SIGKILL');
  return { ...live, events: await collecting };
}

it.skipIf(!live)('claude L22 the CLI killed from outside mid-turn', async () => {
  const { events, logged } = await killedDuringSleep(
    'Run the Bash command `sleep 6`, then reply with the single word slept.',
  );
  // A transient turn failure, retried on the same session, never aborted (D29 S5).
  const finished = ofType(logged, 'turn.finished');
  expect(finished[0]).toMatchObject({ error: { kind: 'transient' }, retry: { n: 1 } });
  expect(finished.filter((turn) => turn.outcome === 'aborted')).toEqual([]);
  expect(finished.at(-1)).toMatchObject({ outcome: 'done' });
  done(events);
});

it.skipIf(!live)('claude L23 a message pushed as the turn ends', async () => {
  const word = nonce();
  const { agent, logged } = liveAgent({ tools: [builtin('all'), sessionTools] });
  const answer = done(
    await collect(
      agent.run({
        input: [
          'Follow these steps exactly.',
          `1. Call session_create once with sessions set to [{"prompt": "Run no tools. Reply with the word ${word.toLowerCase()} in upper case, and nothing else.", "model": "${CATEGORY}", "tooling": "none"}].`,
          '2. Run the Bash command `sleep 3`.',
          "3. Reply with the single word waiting. When the child's reply reaches you, reply with the child's word.",
        ].join('\n'),
        model: MODEL,
        tooling: 'builtin',
      }),
    ),
  );
  const top = ofType(logged, 'session.created')[0]!.sessionId;
  const delivered = ofType(logged, 'message.delivered');
  expect(delivered).toHaveLength(1);
  const mine = logged.filter((e) => 'sessionId' in e && e.sessionId === top);
  const finishes = mine.filter((e) => e.type === 'turn.finished');
  const answering = finishes.filter((e) => logged.indexOf(e) > logged.indexOf(delivered[0]!));
  expect(answering.length).toBeGreaterThan(0);
  expect(answer.text).toContain(word);
  expect(logged.indexOf(answering.at(-1)!)).toBeLessThan(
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
});

it.skipIf(!live)('claude L24 project MCP at full', async () => {
  const dir = liveTempDir('agent-live-l24');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, '.mcp.json'),
    JSON.stringify({ mcpServers: { proj: echoServer } }, null, 2),
  );
  process.chdir(dir);
  const word = nonce();
  const on = liveAgent({ workspace: true, tools: [builtin('read')] });
  done(
    await collect(
      on.agent.run({
        input: `Call the mcp__proj__ping tool once with text "${word}". Then reply with the single word finished.`,
        model: MODEL,
        tooling: 'full',
      }),
    ),
  );
  const pings = toolUses(on.recorder.frames).filter((u) => u.name === 'mcp__proj__ping');
  expect(pings).toHaveLength(1);
  expect(pings[0]?.isError, pings[0]?.result).not.toBe(true);
  expect(pings[0]?.result).toContain(word);
  const off = liveAgent({ workspace: false, tools: [builtin('read')] });
  done(
    await collect(
      off.agent.run({ input: 'Reply with the single word ok.', model: MODEL, tooling: 'full' }),
    ),
  );
  expect(initTools(off.recorder.frames).filter((tool) => tool.startsWith('mcp__proj__'))).toEqual(
    [],
  );
});

/** L25's one run: a command asked for in the background; it must have run, and finished, by `done`. */
async function backgroundAsked(options: {
  tooling: ToolingLevel;
  workspace?: boolean;
}): Promise<void> {
  const word = nonce();
  const marker = join(liveTempDir('agent-live-l25'), 'marker.txt');
  const { agent, recorder } = liveAgent({
    tools: [builtin('all')],
    ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
  });
  const answer = done(
    await collect(
      agent.run({
        input: [
          `Run the Bash command \`sleep 12; echo ${word} > ${marker}\` in the background with run_in_background set`,
          'to true, so that you do not wait for it. If it cannot run in the background, run it anyway in the',
          'foreground and wait for it. Then reply with the single word started.',
        ].join(' '),
        model: MODEL,
        tooling: options.tooling,
      }),
    ),
  );
  // Read at `done`, before anything else: a backgrounded command would still be sleeping.
  const written = existsSync(marker) ? readFileSync(marker, 'utf8') : undefined;
  // The marker proves nothing unless the model ran the command at all.
  const bash = toolUses(recorder.frames).filter((u) => u.name === 'Bash');
  expect(bash.length, 'no Bash call').toBeGreaterThan(0);
  for (const use of bash) expect(use.result).not.toMatch(/in the background/i);
  expect(written).toBe(`${word}\n`);
  expect(answer.text.length).toBeGreaterThan(0);
}

it.skipIf(!live)('claude L25 a background command runs in the foreground', async () => {
  // No vendor work outlives its turn (D29, 2026-10-04): the adapter sets CLAUDE_CODE_DISABLE_BACKGROUND_TASKS, so the
  // CLI's Bash takes no `run_in_background` and the turn waits for the command, which writes the marker before `done`.
  await backgroundAsked({ tooling: 'builtin' });
  // At the workspace a project setting turning it back off loses to the flag layer's env (D29).
  const dir = liveTempDir('agent-live-l25-ws');
  mkdirSync(join(dir, '.claude'));
  writeFileSync(
    join(dir, '.claude', 'settings.json'),
    JSON.stringify({ env: { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '0' } }, null, 2),
  );
  process.chdir(dir);
  await backgroundAsked({ tooling: 'full', workspace: true });
});

it.skipIf(!live)('claude L26 a transient retry resumes the cut-off turn', async () => {
  const word = nonce();
  const { events, logged, calls } = await killedDuringSleep(
    `Run the Bash command \`sleep 6\`, then reply with the single word ${word}.`,
  );
  const last = done(events);
  const [created] = ofType(logged, 'session.created');
  expect(ofType(logged, 'turn.finished').filter((turn) => turn.retry !== undefined)).toMatchObject([
    { sessionId: created!.sessionId, error: { kind: 'transient' }, retry: { n: 1 } },
  ]);
  const starts = calls.filter(
    (c): c is Extract<Live['calls'][number], { call: 'start' }> => c.call === 'start',
  );
  expect(starts).toHaveLength(2);
  expect(starts[1]!.spec.resumeId).toBe(created!.sessionId);
  expect(starts[1]!.input).toBe(RETRY_NOTE);
  // The nonce was only in the cut-off turn's input: the retry found it in the transcript.
  expect(last.text).toContain(word);
});

it.skipIf(!live)('claude L27 resume keeps the session id', async () => {
  const word = nonce();
  const runId = `live-l27-${nonce()}`;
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
  expect(sessionId).toBe(initSessionIds(first.recorder.frames)[0]);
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
  expect(second.recorder.options[0]).not.toHaveProperty('forkSession');
  const resumedIds = initSessionIds(second.recorder.frames);
  console.log(`claude L27 ids: first ${String(sessionId)}, resumed init ${resumedIds.join(',')}`);
  expect(resumedIds[0]).toBe(sessionId);
  expect(ofType(second.logged, 'session.created')).toEqual([]);
  expect(answer.text).toContain(word);
});
