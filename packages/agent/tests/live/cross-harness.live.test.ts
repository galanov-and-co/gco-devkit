// The cross-harness live cases (phase-4-codex.md, QA L11–L13): Claude and Codex in one agent, each on the machine's
// subscription login, decoys set. Every case is top-level, named `codex L<n> <what>`, registered with
// `it.skipIf(!live)`.
import { afterEach, expect, it, vi } from 'vitest';

import { recordingQuery, type ClaudeFrame } from './claude-query.js';
import { answersOf, recordingTransport, type CodexRecorder } from './codex-transport.js';
import { alive } from './processes.js';
import { liveTempDir } from './residue.js';
import { liveEventLogDir } from './setup.js';
import { createAgentFrom, type Agent, type AgentConfig, type Run } from '../../src/agent.js';
import { resetBreaker } from '../../src/breaker.js';
import type { HarnessFactory, Registry, RoutingTable } from '../../src/contracts.js';
import type { LogEvent, RunStreamEvent } from '../../src/events.js';
import { createClaudeHarness } from '../../src/harnesses/claude/adapter.js';
import { claude } from '../../src/harnesses/claude/harness.js';
import { createCodexHarness } from '../../src/harnesses/codex/adapter.js';
import { codex } from '../../src/harnesses/codex/harness.js';
import { serverInternals } from '../../src/host.server.js';
import { onEvent } from '../../src/log.js';
import { eventLogDir } from '../../src/log.server.js';
import { filterTable } from '../../src/routing.js';
import { sessionTools } from '../../src/tools/presets.js';
import { framesOf, replayQuery } from '../contract/replay/claude.js';
import { live } from '../contract/suite.js';

const CLAUDE = { harness: 'claude', id: 'haiku', effort: 'low' } as const;
const CODEX = { harness: 'codex', id: 'gpt-5.6-luna', effort: 'low' } as const;
const claudeCell = (priority: number) =>
  ({ harness: 'claude', model: CLAUDE.id, effort: CLAUDE.effort, priority }) as const;
const codexCell = (priority: number) =>
  ({ harness: 'codex', model: CODEX.id, effort: CODEX.effort, priority }) as const;

// The plan's categories on the cheapest models: `retrieval` tries Codex first, then Claude, as the shipped table's
// priorities do; `review` has both at one priority, in the order a tie keeps when its random pick is near 1.
const table: RoutingTable = {
  codexchild: { kind: 'text', cells: [codexCell(0)] },
  retrieval: { kind: 'text', cells: [codexCell(0), claudeCell(1)] },
  review: { kind: 'text', cells: [claudeCell(0), codexCell(0)] },
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Live {
  readonly agent: Agent;
  readonly codex: CodexRecorder;
  readonly logged: LogEvent[];
}

/** An agent on Claude and Codex, built with `createAgentFrom` on recording vendor calls. */
function liveAgent(
  config: Partial<AgentConfig> = {},
  options: { readonly claudeFrames?: readonly ClaudeFrame[]; readonly random?: () => number } = {},
): Live {
  const codexRecorder = recordingTransport();
  const query =
    options.claudeFrames === undefined
      ? recordingQuery().query
      : replayQuery(options.claudeFrames).query;
  const logged: LogEvent[] = [];
  const adapters: Record<string, HarnessFactory> = {
    claude: createClaudeHarness({ query }),
    codex: createCodexHarness({ transport: codexRecorder.transport }),
  };
  const registry: Registry = {
    build: 'server',
    harnesses: [claude, codex],
    providers: [],
    adapters,
    table,
    routes: filterTable(table, [claude, codex], 'server'),
  };
  const agent = createAgentFrom(
    registry,
    {
      harnesses: { claude: { auth: 'subscription' }, codex: { auth: 'subscription' } },
      ...config,
      eventLog: [onEvent((event) => logged.push(event)), eventLogDir(liveEventLogDir)],
    },
    options.random === undefined
      ? serverInternals()
      : { ...serverInternals(), random: options.random },
  );
  return { agent, codex: codexRecorder, logged };
}

async function collect(run: Run): Promise<RunStreamEvent[]> {
  const events: RunStreamEvent[] = [];
  for await (const event of run) events.push(event);
  return events;
}

function done(events: readonly RunStreamEvent[]): Extract<RunStreamEvent, { type: 'done' }> {
  const last = events.at(-1);
  expect(last, JSON.stringify(last)).toMatchObject({ type: 'done' });
  return last as Extract<RunStreamEvent, { type: 'done' }>;
}

const ofType = <T extends LogEvent['type']>(logged: readonly LogEvent[], type: T) =>
  logged.filter((event): event is Extract<LogEvent, { type: T }> => event.type === type);

afterEach(() => {
  vi.unstubAllEnvs();
  resetBreaker();
});

it.skipIf(!live)('codex L11 a Claude top session starts a Codex child', async () => {
  const { agent, codex: recorder, logged } = liveAgent({ tools: [sessionTools] });
  done(
    await collect(
      agent.run({
        input: [
          'Follow these steps exactly.',
          '1. Call session_create once with sessions set to [{"prompt": "Run no tools. Reply with the single word ready.", "model": "codexchild", "tooling": "none"}].',
          "2. Reply with the single word waiting, and end your turn. When the child's reply reaches you, reply with the single word finished.",
        ].join('\n'),
        model: CLAUDE,
        tooling: 'none',
      }),
    ),
  );
  const [top, child] = ofType(logged, 'session.created');
  expect(child).toMatchObject({ parentSessionId: top?.sessionId, harness: 'codex' });
  const threadId = (answersOf(recorder.frames(), 'thread/start')[0] as { thread: { id: string } })
    .thread.id;
  expect(child?.sessionId).toBe(threadId);
  // Logged before its creator's `session_create` call returns (D29 S1).
  const creating = ofType(logged, 'tool.calling').filter(
    (e) => e.sessionId === top?.sessionId && e.tool === 'session_create',
  );
  expect(creating).toHaveLength(1);
  const called = ofType(logged, 'tool.called').find((e) => e.callId === creating[0]!.callId);
  expect(called).toBeDefined();
  expect(logged.indexOf(child!)).toBeLessThan(logged.indexOf(called!));
  expect(ofType(logged, 'message.sent')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ from: child?.sessionId, to: top?.sessionId }),
    ]),
  );
  expect(ofType(logged, 'run.stopped').map((e) => e.outcome)).toEqual(['done']);
});

it.skipIf(!live)('codex L12 fallback from a Codex with no login to Claude', async () => {
  vi.stubEnv('CODEX_HOME', liveTempDir('agent-live-c12-home'));
  const { agent, codex: recorder, logged } = liveAgent();
  done(
    await collect(
      agent.run({ input: 'Reply with the single word ok.', model: 'retrieval', tooling: 'none' }),
    ),
  );
  const doneAt = Date.now();
  expect(ofType(logged, 'model.attempted')).toMatchObject([
    { harness: 'codex', outcome: 'error', error: { kind: 'auth' } },
    { harness: 'claude', outcome: 'ok' },
  ]);
  const pids = recorder.spawns.map((spawn) => spawn.pid);
  expect(pids).toHaveLength(1);
  const [pid] = pids;
  expect(pid).toEqual(expect.any(Number));
  const gone = (async () => {
    while (alive(pid!) && Date.now() - doneAt < 10_000) await sleep(100);
    return !alive(pid!);
  })();
  expect(await gone).toBe(true);
});

it.skipIf(!live)('codex L13 the breaker skips a spent Claude for Codex', async () => {
  // A replayed Claude limit whose reset is an hour ahead trips the breaker in this fork (D19).
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const frames = framesOf('error-limit-reset').map((frame): ClaudeFrame => {
    if (!('out' in frame) || frame.out.type !== 'rate_limit_event') return frame;
    return {
      ...frame,
      out: { ...frame.out, rate_limit_info: { ...frame.out.rate_limit_info, resetsAt } },
    };
  });
  const spent = liveAgent({}, { claudeFrames: frames });
  const replayed = await collect(
    spent.agent.run({ input: 'Reply with the single word ok.', model: CLAUDE, tooling: 'none' }),
  );
  expect(replayed.at(-1)).toMatchObject({ type: 'error', kind: 'limit' });
  // The tie keeps Claude first, so only the breaker can hand the run to Codex: a random order put Codex first
  // half the time, and Claude was never reached to be skipped.
  // `orderCells` shuffles a tie (Fisher-Yates): of two cells, a `random()` below 0.5 swaps them, so 0.99 keeps them.
  const { agent, logged } = liveAgent({}, { random: () => 0.99 });
  done(
    await collect(
      agent.run({ input: 'Reply with the single word ok.', model: 'review', tooling: 'none' }),
    ),
  );
  const skipped = ofType(logged, 'harness.skipped');
  expect(skipped).toMatchObject([
    { harness: 'claude', until: new Date(resetsAt * 1000).toISOString() },
  ]);
  const attempted = ofType(logged, 'model.attempted');
  expect(attempted).toMatchObject([{ harness: 'codex', outcome: 'ok' }]);
  expect(logged.indexOf(skipped[0]!)).toBeLessThan(logged.indexOf(attempted[0]!));
});
