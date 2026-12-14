// The cross-harness live cases (phase-4-codex.md, QA L11–L13): Claude and Codex in one agent, each on the machine's
// subscription login, decoys set; and phase-6-pi.md's L10, a Pi top session over fal with a Codex child. Every case
// is top-level, named `codex L<n> <what>` or `pi L<n> <what>`, registered with `it.skipIf(!live)`.
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

import {
  createAgentFrom,
  type Agent,
  type AgentConfig,
  type Run,
} from '../../../agent/src/agent.js';
import { resetBreaker } from '../../../agent/src/breaker.js';
import type { HarnessFactory, Registry, RoutingTable } from '../../../agent/src/contracts.js';
import { claude } from '../../../agent/src/declarations/claude.js';
import { codex } from '../../../agent/src/declarations/codex.js';
import type { LogEvent, RunStreamEvent } from '../../../agent/src/events.js';
import { serverInternals } from '../../../agent/src/host.server.js';
import { onEvent } from '../../../agent/src/log.js';
import { eventLogDir } from '../../../agent/src/log.server.js';
import { filterTable } from '../../../agent/src/routing.js';
import { defineTool, sessionTools, taskTools } from '../../../agent/src/tools/presets.js';
import { live } from '../../../agent/tests/contract/suite.js';
import { falKey } from '../../../agent/tests/live/credentials.js';
import { nonce } from '../../../agent/tests/live/nonce.js';
import { chatsSince, toFal } from '../../../agent/tests/live/pi-fetch.js';
import { alive } from '../../../agent/tests/live/processes.js';
import { liveTempDir } from '../../../agent/tests/live/residue.js';
import {
  DECOYS,
  decoyOf,
  fetched,
  hashOf,
  liveEventLogDir,
} from '../../../agent/tests/live/setup.js';
import { createClaudeHarness } from '../../../agent-claude/src/adapter.js';
import { framesOf, replayQuery } from '../../../agent-claude/tests/contract/replay/claude.js';
import { recordingQuery, type ClaudeFrame } from '../../../agent-claude/tests/live/claude-query.js';
import { createCodexHarness } from '../../../agent-codex/src/adapter.js';
import {
  answersOf,
  recordingTransport,
  type CodexRecorder,
} from '../../../agent-codex/tests/live/codex-transport.js';
import { PI_MODEL, piAgent } from './pi-agent.js';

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
  // The answer that named a thread: a start the core retried (D29 S5) may have answered with an error first.
  const threadIds = (answersOf(recorder.frames(), 'thread/start') as { thread?: { id: string } }[])
    .map((answer) => answer.thread?.id)
    .filter((id) => id !== undefined);
  expect(threadIds).toEqual([child?.sessionId]);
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
  const frames = framesOf(
    join(
      import.meta.dirname,
      '../../../agent-claude/tests/contract/recordings/claude/error-limit-reset.json',
    ),
  ).map((frame): ClaudeFrame => {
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

it.skipIf(!live)('pi L10 a Pi top session starts a Codex child', async () => {
  const from = fetched.length;
  const word = nonce();
  const runId = `live-p10-${nonce()}`;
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
  const codexRecorder = recordingTransport();
  // The child's category, `codexchild`, is one Codex cell.
  const { agent, logged } = piAgent(
    { tools: [sessionTools, taskTools, record] },
    {
      others: [
        { declaration: codex, factory: createCodexHarness({ transport: codexRecorder.transport }) },
      ],
      table: { codexchild: table['codexchild']! },
    },
  );
  done(
    await collect(
      agent.run({
        input: [
          'Follow these steps exactly.',
          `1. Call record_code once with code set to "${word}".`,
          '2. Call session_create once with sessions set to [{"prompt": "Run no tools. Reply with the single word ready.", "model": "codexchild", "tooling": "none"}].',
          "3. Reply with the single word waiting, and end your turn. When the child's reply reaches you, reply with the single word finished.",
        ].join('\n'),
        model: PI_MODEL,
        runId,
        tooling: 'none',
      }),
    ),
  );
  // For Phase 9 E12: the run and the nonce its log holds as a tool argument.
  console.log(`pi L10 runId ${runId} nonce ${word} eventLogDir ${liveEventLogDir}`);
  expect(seen).toEqual([word]);
  const [top, child] = ofType(logged, 'session.created');
  expect(top).toMatchObject({ harness: 'pi' });
  expect(child).toMatchObject({ parentSessionId: top?.sessionId, harness: 'codex' });
  const sent = ofType(logged, 'message.sent').find(
    (e) => e.from === child?.sessionId && e.to === top?.sessionId,
  );
  expect(sent, "the child's report was not sent to the top session").toBeDefined();
  const delivered = ofType(logged, 'message.delivered').filter(
    (e) => e.messageId === sent!.messageId,
  );
  expect(delivered).toHaveLength(1);
  expect(logged.indexOf(delivered[0]!)).toBeGreaterThan(logged.indexOf(sent!));
  expect(ofType(logged, 'run.stopped').map((e) => e.outcome)).toEqual(['done']);
  // The decoy reading: every chat request to fal on the passed key, none on a decoy.
  const chats = chatsSince(from).filter(toFal);
  const decoyHashes = DECOYS.map((name) => hashOf(decoyOf(name)));
  const reading = {
    chatRequestsToFal: chats.length,
    schemes: [...new Set(chats.map((entry) => entry.scheme))],
    onThePassedKey: chats.filter((entry) => entry.hash === hashOf(falKey())).length,
    onADecoy: fetched
      .slice(from)
      .filter((entry) => entry.decoy || decoyHashes.includes(entry.hash ?? '')).length,
  };
  console.log(`pi L10 decoy reading ${JSON.stringify(reading)}`);
  expect(reading).toMatchObject({ schemes: ['Key'], onADecoy: 0 });
  expect(reading.onThePassedKey).toBe(reading.chatRequestsToFal);
  expect(reading.chatRequestsToFal).toBeGreaterThan(0);
});
