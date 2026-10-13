// The contract suite on Codex's recordings (D3): the replay double plays each case's process sections into the
// adapter. A case on `by-design/codex.ts` replays its docs frame. Beside the suite: the double's own guarantees
// (step 14), and one replay case per server request a recording provoked.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { byDesign } from './by-design/codex.js';
import {
  allFrames,
  observedTools,
  replayTransport,
  sectionsOf,
  type CodexSection,
  type ReplayTransport,
} from './replay/codex.js';
import type {
  HarnessEvent,
  JsonSchema,
  McpServer,
  SessionSpec,
} from '../../../agent/src/contracts.js';
import { codex } from '../../../agent/src/declarations/codex.js';
import { RECORDINGS_DIR } from '../../../agent/tests/contract/record.js';
import { minimiseConfigRead } from '../../../agent/tests/contract/scrub.js';
import { contractSuite, type ContractAdapter } from '../../../agent/tests/contract/suite.js';
import { createCodexHarness } from '../../src/adapter.js';
import type { Exit } from '../../src/transport.js';
import { requestsOf } from '../live/codex-transport.js';

/** The recording a case replays: its own, or the frame its by-design entry names. */
const FRAME_OF: Readonly<Record<string, string>> = {
  'subscription-guard': 'guard-api-key',
};

/** The agent package's root, as this checkout names it. */
// The core's root: the echo fixture is its, and the scrubber names that root <package> (its tests/contract/scrub.ts).
const PACKAGE_ROOT = resolve(import.meta.dirname, '../../../agent');

/**
 * The spec change a live trigger made, where the adapter itself, not the vendor's frames, decides the case: the
 * unknown model is refused against the recorded `model/list` answer (D15).
 */
const SPEC_OF: Readonly<Record<string, (spec: SessionSpec) => SessionSpec>> = {
  'error-invalid': (spec) => ({ ...spec, model: 'gpt-no-such-model-0' }),
};

let sections: CodexSection[] = [];
/** Every case's double, so the mismatch check reads them all. */
const replays: ReplayTransport[] = [];

const adapter: ContractAdapter = {
  declaration: codex,
  model: 'gpt-5.6-luna',
  effort: 'low',
  auth: 'subscription',
  harness: (caseName) => {
    const name = FRAME_OF[caseName] ?? caseName;
    if (!existsSync(join(RECORDINGS_DIR, 'codex', `${name}.json`)))
      return { missing: `tests/contract/recordings/codex/${name}.json` };
    sections = sectionsOf(name);
    const replay = replayTransport(sections);
    replays.push(replay);
    const factory = createCodexHarness({ transport: replay.transport });
    const edit = SPEC_OF[caseName];
    if (edit === undefined) return factory;
    return (context) => {
      const harness = factory(context);
      return {
        start: (spec, input) => harness.start(edit(spec), input),
        end: () => harness.end!(),
      };
    };
  },
  observedTools: (spec) => observedTools(allFrames(sections), spec),
};

contractSuite(adapter, 'replay', { byDesign });

const spec = (tools: SessionSpec['tools']['specs'] = [], text = 'recorded'): SessionSpec => ({
  model: 'gpt-5.6-luna',
  effort: 'low',
  access: { kind: 'subscription' },
  tooling: 'none',
  builtin: null,
  tools: { specs: tools, call: () => Promise.resolve({ ok: true, text }) },
  workspace: false,
  mcp: {},
  keepTranscript: true,
});

interface RecordedStart {
  readonly dynamicTools?: readonly { name: string; description: string; inputSchema: JsonSchema }[];
  readonly config?: { readonly mcp_servers?: Readonly<Record<string, Record<string, unknown>>> };
}

/** The agent's own MCP servers a `thread/start` declared, back in the spec's shape; a name disabled is the machine's. */
function recordedMcp(start: RecordedStart): SessionSpec['mcp'] {
  const mcp: Record<string, McpServer> = {};
  for (const [name, server] of Object.entries(start.config?.mcp_servers ?? {})) {
    if (typeof server['command'] === 'string')
      mcp[name] = { command: server['command'], args: server['args'] as string[] };
    else if (typeof server['url'] === 'string') mcp[name] = { url: server['url'] };
  }
  return mcp;
}
interface RecordedTurn {
  readonly input: readonly { type: string; text?: string }[];
  readonly outputSchema?: JsonSchema;
}

/**
 * A recording's session as it was started, so a replay sends what the recording did: its tools from the first
 * `thread/start`, and its input and output schema from the first `turn/start`. `over` changes the rest of the spec.
 */
function recorded(
  sections: readonly CodexSection[],
  over: Partial<SessionSpec> = {},
  text = 'recorded',
): { session: SessionSpec; input: string } {
  const frames = allFrames(sections);
  const start = requestsOf(frames, 'thread/start')[0] as RecordedStart;
  const turn = requestsOf(frames, 'turn/start')[0] as RecordedTurn | undefined;
  const tools = (start.dynamicTools ?? []).map((tool) => ({
    name: tool.name,
    description: tool.description,
    input: tool.inputSchema,
  }));
  return {
    session: {
      ...spec(tools, text),
      mcp: recordedMcp(start),
      ...(turn?.outputSchema ? { output: turn.outputSchema } : {}),
      ...over,
    },
    input: (turn?.input ?? []).map((part) => part.text ?? '').join(''),
  };
}

/** Runs one recording's session on its double to its first turn end or error, then closes it. */
async function replayOnce(
  double: ReplayTransport,
  { session, input }: { session: SessionSpec; input: string },
): Promise<HarnessEvent[]> {
  const started = createCodexHarness({ transport: double.transport })({ runId: 'r' }).start(
    session,
    input,
  );
  const events: HarnessEvent[] = [];
  for await (const event of started.events) {
    events.push(event);
    if (event.type === 'turnEnd' || event.type === 'error') break;
  }
  await started.close();
  return events;
}

/** The live recordings' names: a docs frame provokes nothing. */
const liveRecordings = readdirSync(join(RECORDINGS_DIR, 'codex'))
  .filter((name) => name.endsWith('.json'))
  .filter(
    (name) =>
      (JSON.parse(readFileSync(join(RECORDINGS_DIR, 'codex', name), 'utf8')) as { source?: string })
        .source !== 'docs',
  );

/** The server requests the live recordings provoked, by method. */
const provoked = [
  ...new Set(
    liveRecordings.flatMap((name) =>
      allFrames(sectionsOf(name.slice(0, -'.json'.length))).flatMap((frame) =>
        'received' in frame &&
        typeof frame.received['method'] === 'string' &&
        frame.received['id'] !== undefined
          ? [frame.received['method']]
          : [],
      ),
    ),
  ),
].sort();

describe('the codex recordings', () => {
  it('carry each `config/read` answer reduced to its MCP server names as server-<n> placeholders, never the machine’s config (D11)', () => {
    const answers = readdirSync(join(RECORDINGS_DIR, 'codex'))
      .filter((name) => name.endsWith('.json'))
      .flatMap((name) =>
        sectionsOf(name.slice(0, -'.json'.length)).flatMap((section) => {
          const asked = new Set<unknown>();
          return section.frames.flatMap((frame) => {
            if ('sent' in frame && frame.sent['method'] === 'config/read')
              asked.add(frame.sent['id']);
            return 'received' in frame &&
              frame.received['method'] === undefined &&
              asked.has(frame.received['id'])
              ? [frame.received['result']]
              : [];
          });
        }),
      );
    expect(answers.length).toBeGreaterThan(20);
    for (const answer of answers) {
      expect(answer).toEqual(minimiseConfigRead(answer));
      for (const name of Object.keys(minimiseConfigRead(answer).config.mcp_servers))
        expect(name).toMatch(/^server-\d+$/);
    }
  });
});

describe('codex replay double', () => {
  it('found no recorded server-request answer our handlers answer differently, in any case', () => {
    expect(replays.length).toBeGreaterThan(1);
    expect(replays.flatMap((r) => r.mismatches)).toEqual([]);
  });

  it('the recordings provoke these server requests, each replayed below', () => {
    expect(provoked).toEqual(['item/tool/call', 'mcpServer/elicitation/request']);
  });

  it('mcpServer/elicitation/request: the L16 capture replays at full, our answer equal to the recorded accept (D11)', async () => {
    const name = 'request-mcpServer-elicitation-request';
    const sections = sectionsOf(name);
    expect(
      (
        JSON.parse(readFileSync(join(RECORDINGS_DIR, 'codex', `${name}.json`), 'utf8')) as {
          source?: string;
        }
      ).source,
    ).toBe('live');
    const asked = allFrames(sections).find(
      (frame) =>
        'received' in frame && frame.received['method'] === 'mcpServer/elicitation/request',
    );
    const id = asked && 'received' in asked ? asked.received['id'] : undefined;
    expect(id).toBeDefined();
    const double = replayTransport(sections);
    const events = await replayOnce(
      double,
      recorded(sections, { tooling: 'full', builtin: 'read' }),
    );
    expect(events.at(-1)).toMatchObject({ type: 'turnEnd' });
    expect(double.sent[0]!.filter((m) => m['method'] === undefined && m['id'] === id)).toEqual([
      { id, result: { action: 'accept', content: null, _meta: null } },
    ]);
    expect(double.mismatches).toEqual([]);
  });

  it('item/tool/call: tool-args runs our handler, whose answer equals the recorded one', async () => {
    const sections = sectionsOf('tool-args');
    const double = replayTransport(sections);
    const events = await replayOnce(double, recorded(sections));
    expect(events.at(-1)).toMatchObject({ type: 'turnEnd' });
    const answers = double.sent[0]!.filter((m) => m['method'] === undefined);
    expect(answers).toEqual([
      { id: 0, result: { contentItems: [{ type: 'inputText', text: 'recorded' }], success: true } },
    ]);
    expect(double.mismatches).toEqual([]);
  });

  it('reports a server-request answer our handler gives differently (positive control)', async () => {
    const sections = sectionsOf('tool-args');
    const double = replayTransport(sections);
    await replayOnce(double, recorded(sections, {}, 'tampered'));
    expect(double.mismatches).toEqual([
      {
        process: 0,
        method: 'item/tool/call',
        recorded: { contentItems: [{ type: 'inputText', text: 'recorded' }], success: true },
        replayed: { contentItems: [{ type: 'inputText', text: 'tampered' }], success: true },
      },
    ]);
  });

  it('a retried case replays one app-server per attempt: retry-transient one killed then done, error-transient four killed', () => {
    const ends = (name: string) => sectionsOf(name).map((section) => section.end);
    const killed = { end: 'exit', signal: 'SIGKILL' };
    expect(ends('retry-transient')).toEqual([killed, { end: 'exit', signal: null }]);
    expect(ends('error-transient')).toEqual([killed, killed, killed, killed]);
  });
});

/** Every server request method the pinned protocol lists (`ServerRequest.ts`). */
const serverRequestMethods = [
  ...readFileSync(
    join(import.meta.dirname, '../../src/protocol/ServerRequest.ts'),
    'utf8',
  ).matchAll(/"method": "([^"]+)"/g),
]
  .map((match) => match[1]!)
  .sort();

/** The docs frame a server request no recording provoked replays from: `request-<method, '/' as '-'>.json`. */
const docsFrameOf = (method: string) => `request-${method.replaceAll('/', '-')}`;

describe('codex server requests no recording provoked', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const unprovoked = serverRequestMethods.filter((method) => !provoked.includes(method));

  it('are every protocol method but the provoked two', () => {
    expect(serverRequestMethods).toEqual(expect.arrayContaining(provoked));
    expect(unprovoked).toHaveLength(serverRequestMethods.length - 2);
  });

  it.each(unprovoked)(
    '%s replays from its docs frame, our answer equal to the one the frame records',
    async (method) => {
      const name = docsFrameOf(method);
      const file = join(RECORDINGS_DIR, 'codex', `${name}.json`);
      expect(existsSync(file), `tests/contract/recordings/codex/${name}.json`).toBe(true);
      const recording = JSON.parse(readFileSync(file, 'utf8')) as {
        source?: string;
        recordedAt?: string;
      };
      expect(recording.source).toBe('docs');
      // `currentTime/read` answers the clock: the frame's answer is the time it was built at.
      if (method === 'currentTime/read')
        vi.useFakeTimers({ toFake: ['Date'], now: new Date(recording.recordedAt!) });
      const sections = sectionsOf(name);
      const asked = allFrames(sections).find(
        (frame) => 'received' in frame && frame.received['method'] === method,
      );
      expect(asked).toBeDefined();
      const double = replayTransport(sections);
      const events = await replayOnce(double, recorded(sections));
      expect(events.at(-1)).toMatchObject({ type: 'turnEnd' });
      const id = 'received' in asked! ? asked.received['id'] : undefined;
      expect(
        double.sent[0]!.filter((m) => m['method'] === undefined && m['id'] === id),
      ).toHaveLength(1);
      expect(double.mismatches).toEqual([]);
    },
  );
});

describe('the codex replay double’s process', () => {
  const initialize = (end?: CodexSection['end']): CodexSection[] => [
    {
      process: 0,
      frames: [
        { seq: 0, sent: { id: 1, method: 'initialize', params: {} } },
        { seq: 1, received: { id: 1, result: { userAgent: 'x' } } },
      ],
      ...(end ? { end } : {}),
    },
  ];
  const exitOf = (transport: ReturnType<ReplayTransport['transport']>) =>
    new Promise<Exit>((resolve) => transport.onExit(resolve));

  it('a section ending { end: exit, signal } exits with that signal after its last frame', async () => {
    const transport = replayTransport(initialize({ end: 'exit', signal: 'SIGKILL' })).transport({});
    const exited = exitOf(transport);
    expect(await transport.request('initialize', {})).toEqual({ userAgent: 'x' });
    expect(await exited).toEqual({ code: null, signal: 'SIGKILL' });
    expect(transport.exited).toBe(true);
  });

  it('a section that exited with no signal, or ended running, exits when its stdin ends (D20)', async () => {
    for (const end of [{ end: 'exit', signal: null } as const, undefined]) {
      const transport = replayTransport(initialize(end)).transport({});
      const exited = exitOf(transport);
      await transport.request('initialize', {});
      // Played out, and still running: a request it holds no answer for waits until the exit rejects it.
      const pending = transport.request('thread/start', {});
      // Past the turn a recorded signal's exit would take.
      for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
      expect(transport.exited).toBe(false);
      transport.endInput();
      expect(await exited).toEqual({ code: 0, signal: null });
      await expect(pending).rejects.toThrow('exited (code 0)');
    }
  });

  // Process 1's frame sits between process 0's two; the adapter never spawns process 1, so its frame never plays.
  const unspawned: CodexSection[] = [
    {
      process: 0,
      frames: [
        { seq: 0, received: { method: 'note' } },
        { seq: 2, sent: { method: 'after', params: { n: 1 } } },
      ],
    },
    { process: 1, frames: [{ seq: 1, received: { method: 'other' } }] },
  ];

  it('a process that exits between frames, before a frame a never-spawned process holds back, reports that frame unsent', async () => {
    const double = replayTransport(unspawned);
    const transport = double.transport({});
    transport.onNotification(() => transport.kill());
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(transport.exited).toBe(true);
    expect(double.mismatches).toEqual([
      { process: 0, method: 'after', recorded: { n: 1 }, replayed: 'not sent' },
    ]);
  });

  it('a process that exits while a never-spawned process holds its next frame back reports that frame unsent', async () => {
    const double = replayTransport(unspawned);
    const transport = double.transport({});
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(double.mismatches).toEqual([]);
    transport.kill();
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(double.mismatches).toEqual([
      { process: 0, method: 'after', recorded: { n: 1 }, replayed: 'not sent' },
    ]);
  });

  it('a process that exits delivers no later recorded frame to the adapter', async () => {
    const double = replayTransport([
      {
        process: 0,
        frames: [
          { seq: 0, received: { method: 'first' } },
          { seq: 1, received: { method: 'second' } },
        ],
      },
    ]);
    const transport = double.transport({});
    const heard: string[] = [];
    transport.onNotification((method) => {
      heard.push(method);
      transport.kill();
    });
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(heard).toEqual(['first']);
  });

  it('kill() exits with SIGKILL', async () => {
    const transport = replayTransport(initialize()).transport({});
    const exited = exitOf(transport);
    transport.kill();
    expect(await exited).toEqual({ code: null, signal: 'SIGKILL' });
  });

  it('a request id stands for the recorded one by order, and an error answer rejects as RpcFailure', async () => {
    const transport = replayTransport([
      {
        process: 0,
        frames: [
          { seq: 0, sent: { id: 8, method: 'turn/steer', params: {} } },
          {
            seq: 1,
            received: { id: 8, error: { code: -32600, message: 'no active turn to steer' } },
          },
        ],
      },
    ]).transport({});
    await expect(transport.request('turn/steer', {})).rejects.toMatchObject({
      name: 'RpcFailure',
      code: -32600,
      message: 'no active turn to steer',
    });
  });

  it('each spawn plays the next section, and a frame waits for every earlier frame of another process', async () => {
    const double = replayTransport([
      {
        process: 0,
        frames: [
          { seq: 0, sent: { method: 'initialized' } },
          { seq: 3, received: { method: 'first/after-second' } },
        ],
      },
      {
        process: 1,
        frames: [
          { seq: 1, sent: { method: 'initialized' } },
          { seq: 2, received: { method: 'second' } },
        ],
      },
    ]);
    const order: string[] = [];
    const first = double.transport({});
    first.onNotification((method) => order.push(`0:${method}`));
    first.notify('initialized');
    // Process 0's notification waits for process 1's frames, which wait for its spawn and its message.
    await new Promise((resolve) => setImmediate(resolve));
    expect(order).toEqual([]);
    const second = double.transport({});
    const heard = new Promise<void>((resolve) => first.onNotification(() => resolve()));
    second.onNotification((method) => order.push(`1:${method}`));
    second.notify('initialized');
    await heard;
    expect(order).toEqual(['1:second', '0:first/after-second']);
    expect(double.spawns).toHaveLength(2);
  });

  it.each([
    ['before the double waits for it', false],
    ['while the double waits for it', true],
  ])(
    'a recorded message the adapter never sends is a mismatch: the process exits %s',
    async (_, waits) => {
      const double = replayTransport([
        {
          process: 0,
          frames: [
            { seq: 0, sent: { id: 1, method: 'initialize', params: {} } },
            { seq: 1, received: { id: 1, result: { userAgent: 'x' } } },
            {
              seq: 2,
              sent: {
                id: 2,
                method: 'thread/backgroundTerminals/clean',
                params: { threadId: 't' },
              },
            },
          ],
        },
      ]);
      const transport = double.transport({});
      const exited = new Promise((resolve) => transport.onExit(resolve));
      await transport.request('initialize', {});
      if (waits) await new Promise((resolve) => setImmediate(resolve));
      transport.endInput();
      await exited;
      await new Promise((resolve) => setImmediate(resolve));
      expect(double.mismatches).toEqual([
        {
          process: 0,
          method: 'thread/backgroundTerminals/clean',
          recorded: { threadId: 't' },
          replayed: 'not sent',
        },
      ]);
    },
  );

  it.each([
    [{ result: { success: true } }, { success: true }],
    [{ error: { code: -32603, message: 'x' } }, { error: { code: -32603, message: 'x' } }],
  ])(
    'a recorded answer to a server request the adapter never gives before the exit is a mismatch, by its method: %j',
    async (answer, shown) => {
      const double = replayTransport([
        {
          process: 0,
          frames: [
            { seq: 0, received: { id: 0, method: 'item/tool/call', params: {} } },
            { seq: 1, sent: { id: 0, ...answer } },
          ],
        },
      ]);
      const transport = double.transport({});
      const exited = new Promise((resolve) => transport.onExit(resolve));
      const asked = new Promise<void>((resolve) =>
        transport.onRequest(() => {
          resolve();
          return new Promise(() => undefined);
        }),
      );
      await asked;
      transport.endInput();
      await exited;
      await new Promise((resolve) => setImmediate(resolve));
      expect(double.mismatches).toEqual([
        { process: 0, method: 'item/tool/call', recorded: shown, replayed: 'not sent' },
      ]);
    },
  );

  it('a message whose params differ from the recorded ones is a mismatch; its cwd, which names the machine, is not compared', async () => {
    const section = (params: object): CodexSection[] => [
      { process: 0, frames: [{ seq: 0, sent: { id: 1, method: 'thread/start', params } }] },
    ];
    const same = replayTransport(section({ model: 'm', cwd: '<home>/Code/x' }));
    void same.transport({}).request('thread/start', { model: 'm', cwd: '/home/runner/work/x' });
    const other = replayTransport(section({ model: 'm', cwd: '<home>/Code/x' }));
    void other.transport({}).request('thread/start', { model: 'n', cwd: '<home>/Code/x' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(same.mismatches).toEqual([]);
    expect(other.mismatches).toEqual([
      {
        process: 0,
        method: 'thread/start',
        recorded: { model: 'm', cwd: '<cwd>' },
        replayed: { model: 'n', cwd: '<cwd>' },
      },
    ]);
  });

  it('compares the echo server’s node and script as <node> and <package>: a replay on another checkout, or another node, matches', async () => {
    const recordedParams = {
      config: {
        mcp_servers: {
          echo: { command: '<node>', args: ['<package>/tests/fixtures/mcp-echo.mjs'] },
        },
      },
    };
    const section: CodexSection[] = [
      {
        process: 0,
        frames: [{ seq: 0, sent: { id: 1, method: 'thread/start', params: recordedParams } }],
      },
    ];
    const params = (script: string) => ({
      config: {
        mcp_servers: { echo: { command: process.execPath, args: [join(PACKAGE_ROOT, script)] } },
      },
    });
    const same = replayTransport(section);
    void same.transport({}).request('thread/start', params('tests/fixtures/mcp-echo.mjs'));
    const other = replayTransport(section);
    void other.transport({}).request('thread/start', params('tests/fixtures/other.mjs'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(same.mismatches).toEqual([]);
    expect(other.mismatches).toEqual([
      {
        process: 0,
        method: 'thread/start',
        recorded: recordedParams,
        replayed: {
          config: {
            mcp_servers: {
              echo: { command: '<node>', args: ['<package>/tests/fixtures/other.mjs'] },
            },
          },
        },
      },
    ]);
  });

  it('a message the adapter sends other than the recorded one is a mismatch', async () => {
    const double = replayTransport([
      { process: 0, frames: [{ seq: 0, sent: { method: 'initialized' } }] },
    ]);
    const transport = double.transport({});
    transport.notify('something/else');
    await new Promise((resolve) => setImmediate(resolve));
    expect(double.mismatches).toEqual([
      { process: 0, method: 'initialized', recorded: 'initialized', replayed: 'something/else' },
    ]);
  });
});

describe('the vendor’s refusal of an output schema (D29 Phase 4 execution)', () => {
  it('replays live as invalid, naming the vendor’s message', async () => {
    const sections = sectionsOf('schema-refused');
    const double = replayTransport(sections);
    const events = await replayOnce(double, recorded(sections));
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'invalid' } });
    expect((events.at(-1) as Extract<HarnessEvent, { type: 'error' }>).error.message).toMatch(
      /^Invalid schema for response_format .*'additionalProperties' is required/,
    );
    expect(double.mismatches).toEqual([]);
  });
});
