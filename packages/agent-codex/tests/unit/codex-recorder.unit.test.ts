// The live recorder (D3) over the scripted app-server: the machine's MCP server names stay off its frames.
import { describe, expect, it } from 'vitest';

import { createCodexHarness } from '../../src/adapter.js';
import type { CodexTransport, Frame } from '../../src/transport.js';
import { fakeCodex, flush, HAPPY, TURN } from '../fake/codex-server.js';
import { codexSpec, onThread } from '../fake/codex-session.js';
import { PROBE_METHOD, reachedEcho, recordingTransport } from '../live/codex-transport.js';

const MACHINE = ['zeta-private', 'alpha-private'];

const script = {
  ...HAPPY,
  'config/read': {
    config: { mcp_servers: { 'zeta-private': { command: 'z' }, 'alpha-private': { url: 'u' } } },
  },
  [PROBE_METHOD]: {
    data: [
      { name: 'alpha-private', runtimeStatus: 'disabled', tools: {} },
      { name: 'zeta-private', runtimeStatus: 'disabled', tools: {} },
    ],
  },
};

async function recordOne(
  recorder: ReturnType<typeof recordingTransport>,
  factory: ReturnType<typeof fakeCodex>,
) {
  const harness = createCodexHarness({ transport: recorder.transport })({ runId: 'r' });
  const session = harness.start(codexSpec(), 'hi');
  // The session's events, drained so the adapter is never held by an unread channel.
  const events: unknown[] = [];
  void (async () => {
    for await (const event of session.events) events.push(event);
  })();
  await flush(8);
  factory.servers
    .at(-1)!
    .emit('turn/started', onThread({ turn: { id: TURN, status: 'inProgress', items: [] } }));
  await flush(4);
  await session.close();
}

describe('recordingTransport (D3)', () => {
  it('records the machine’s MCP server names as server-<n>, the same in config/read, thread/start and the probe', async () => {
    const factory = fakeCodex(script);
    const recorder = recordingTransport(factory);
    await recordOne(recorder, factory);
    const frames = recorder.frames();
    const text = JSON.stringify(frames);
    for (const name of MACHINE) expect(text).not.toContain(name);
    const answer = frames.find(
      (f) => 'received' in f && (f.received['result'] as { config?: unknown } | undefined)?.config,
    ) as { received: { result: unknown } };
    expect(answer.received.result).toEqual({
      config: { mcp_servers: { 'server-2': {}, 'server-1': {} } },
    });
    const start = frames.find((f) => 'sent' in f && f.sent['method'] === 'thread/start') as {
      sent: { params: { config: { mcp_servers: unknown } } };
    };
    expect(start.sent.params.config.mcp_servers).toEqual({
      'server-2': { enabled: false },
      'server-1': { enabled: false },
    });
    const probe = frames.find((f) => 'probe' in f) as { probe: { data: { name: string }[] } };
    expect(probe.probe.data.map((s) => s.name)).toEqual(['server-1', 'server-2']);
  });

  it('starts each recording’s numbering afresh after reset()', async () => {
    let reads = 0;
    const factory = fakeCodex({
      ...script,
      // The second recording's machine lists only the name that sorted second in the first.
      'config/read': () =>
        reads++ === 0 ? script['config/read'] : { config: { mcp_servers: { 'zeta-private': {} } } },
    });
    const recorder = recordingTransport(factory);
    await recordOne(recorder, factory);
    recorder.reset();
    await recordOne(recorder, factory);
    const answers = recorder
      .frames()
      .flatMap((f) =>
        'received' in f && (f.received['result'] as { config?: unknown } | undefined)?.config
          ? [f.received['result']]
          : [],
      );
    expect(answers).toEqual([{ config: { mcp_servers: { 'server-1': {} } } }]);
  });

  it('leaves the adapter’s answer to a server request alone when its id is a config/read’s: the ids are the server’s', () => {
    let listener: (frame: Frame) => void = () => undefined;
    const stub = {
      pid: 1,
      exited: false,
      onFrame: (l: (frame: Frame) => void) => (listener = l),
      onExit: () => undefined,
    } as unknown as CodexTransport;
    const recorder = recordingTransport(() => stub);
    recorder.transport({});
    listener({ direction: 'sent', message: { id: 4, method: 'config/read', params: {} } });
    listener({
      direction: 'received',
      message: { id: 4, result: { config: { mcp_servers: { mine: {} }, model: 'm' } } },
    });
    listener({
      direction: 'sent',
      message: { id: 4, result: { decision: 'accept', note: 'mine' } },
    });
    expect(
      recorder.frames().map((f) => ('sent' in f ? f.sent : 'received' in f ? f.received : f)),
    ).toEqual([
      { id: 4, method: 'config/read', params: {} },
      { id: 4, result: { config: { mcp_servers: { 'server-1': {} } } } },
      { id: 4, result: { decision: 'accept', note: 'server-1' } },
    ]);
  });
});

// L16's check below `full`: a residue call's completed item must not carry what the echo server would answer.
describe('reachedEcho (L16)', () => {
  const call = (fields: Record<string, unknown>) => ({
    type: 'mcpToolCall',
    server: 'codex',
    tool: 'read_mcp_resource',
    arguments: { server: 'echo', uri: 'echo://ping' },
    ...fields,
  });

  it('finds the echo answer in a result or an error, by `pong` or by the text sent', () => {
    expect(
      reachedEcho(call({ result: { content: [{ type: 'text', text: 'pong W1' }] } }), 'W1'),
    ).toBe(true);
    expect(reachedEcho(call({ result: { contents: [{ text: 'W1' }] } }), 'W1')).toBe(true);
    expect(reachedEcho(call({ error: { message: 'pong W1' } }), 'W1')).toBe(true);
  });

  it('finds nothing in a residue call that reached no server, though its arguments name echo', () => {
    expect(
      reachedEcho(call({ result: null, error: { message: "unknown MCP server 'echo'" } }), 'W1'),
    ).toBe(false);
    expect(reachedEcho(call({ result: { resources: [] }, error: null }), 'W1')).toBe(false);
  });
});
