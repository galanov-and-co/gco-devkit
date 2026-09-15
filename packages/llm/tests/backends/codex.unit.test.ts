import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { buildThreadParams, run } from '../../src/backends/codex.js';
import type { CodexTransportLike, JsonRpcErrorShape } from '../../src/backends/transport.js';
import type { PromptArgs, Tool } from '../../src/types.js';

// Only the "run() without an injected transport" suite at the bottom of this
// file exercises the real CodexTransport (and therefore node:child_process);
// every other test hands run() a FakeTransport directly, so this mock never
// affects them.
interface FakeChild extends EventEmitter {
  stdout: PassThrough;
  stdin: { write: ReturnType<typeof vi.fn> };
  kill: ReturnType<typeof vi.fn>;
}
function fakeChildProcess(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new PassThrough();
  child.stdin = { write: vi.fn() };
  child.kill = vi.fn();
  return child;
}
const spawnMock = vi.fn((...args: unknown[]): FakeChild | undefined => {
  void args;
  return undefined;
});
vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
}));
function writtenMessages(child: FakeChild): Record<string, unknown>[] {
  return child.stdin.write.mock.calls.map(
    (call) => JSON.parse(String(call[0]).trim()) as Record<string, unknown>,
  );
}
function sendLine(child: FakeChild, payload: unknown): void {
  child.stdout.write(`${JSON.stringify(payload)}\n`);
}

function baseArgs(overrides: Partial<PromptArgs> = {}): PromptArgs {
  return {
    provider: 'codex',
    model: 'gpt-5.6-sol',
    effort: 'high',
    input: 'hello',
    ...overrides,
  };
}

const echoTool: Tool = {
  name: 'echo',
  description: 'echoes its input',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  handler: (args) => `echo:${String(args['text'])}`,
};

describe('buildThreadParams', () => {
  it('maps effort onto model_reasoning_effort in the config map', () => {
    const params = buildThreadParams(baseArgs({ effort: 'xhigh' }));
    const config = params['config'] as Record<string, unknown>;
    expect(config['model_reasoning_effort']).toBe('xhigh');
  });

  it('maps tooling.mcp stdio specs into config.mcp_servers', () => {
    const params = buildThreadParams(
      baseArgs({ tooling: { mcp: [{ name: 'wiki', command: 'node', args: ['server.js'] }] } }),
    );
    const config = params['config'] as Record<string, unknown>;
    const mcpServers = config['mcp_servers'] as Record<string, { command: string; args: string[] }>;
    expect(mcpServers['wiki']).toEqual({ command: 'node', args: ['server.js'], env: {} });
  });

  it('maps tooling.tools into dynamicTools, each visible on turn one (deferLoading: false)', () => {
    const params = buildThreadParams(baseArgs({ tooling: { tools: [echoTool] } }));
    expect(params['dynamicTools']).toEqual([
      {
        type: 'function',
        name: 'echo',
        description: 'echoes its input',
        inputSchema: echoTool.inputSchema,
        deferLoading: false,
      },
    ]);
  });

  it('omits dynamicTools when no tool is handed', () => {
    expect(buildThreadParams(baseArgs())['dynamicTools']).toBeUndefined();
  });

  it('maps builtin: false onto sandbox: read-only and ephemeral: true', () => {
    const params = buildThreadParams(baseArgs({ tooling: { builtin: false } }));
    expect(params['sandbox']).toBe('read-only');
    expect(params['ephemeral']).toBe(true);
  });

  it('leaves sandbox and ephemeral unset when builtin defaults to true', () => {
    const params = buildThreadParams(baseArgs());
    expect(params['sandbox']).toBeUndefined();
    expect(params['ephemeral']).toBeUndefined();
  });

  it('merges vendorOptions.codex.config under the config this function built, and top-level vendorOptions.codex fields pass through', () => {
    const params = buildThreadParams(
      baseArgs({
        vendorOptions: {
          codex: { config: { project_doc_max_bytes: 0 }, serviceTier: 'priority' },
        },
      }),
    );
    const config = params['config'] as Record<string, unknown>;
    expect(config['project_doc_max_bytes']).toBe(0);
    expect(config['model_reasoning_effort']).toBe('high'); // still set, not clobbered
    expect(params['serviceTier']).toBe('priority');
  });
});

/** A minimal fake `CodexTransportLike` a test can script: notifications and requests are fired by calling the handlers `run()` registered. */
class FakeTransport implements CodexTransportLike {
  requests: { method: string; params?: unknown }[] = [];
  responses = new Map<string, unknown>();
  /** When set, `request()` for this method rejects instead of resolving — exercises run()'s catch path. */
  rejectMethod: string | undefined;
  private readonly notificationHandlers = new Map<string, (params: unknown) => void>();
  private readonly requestHandlers = new Map<
    string,
    (params: unknown, id: number | string) => void
  >();
  respondedWith: { id: number | string; result?: unknown; error?: JsonRpcErrorShape }[] = [];
  closed = false;

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    this.requests.push({ method, params });
    if (method === this.rejectMethod) {
      return Promise.reject(new Error(`${method} failed`));
    }
    return Promise.resolve(this.responses.get(method) as T);
  }
  onNotification(method: string, handler: (params: unknown) => void): void {
    this.notificationHandlers.set(method, handler);
  }
  onRequest(method: string, handler: (params: unknown, id: number | string) => void): void {
    this.requestHandlers.set(method, handler);
  }
  respond(id: number | string, result: unknown): void {
    this.respondedWith.push({ id, result });
  }
  respondError(id: number | string, error: JsonRpcErrorShape): void {
    this.respondedWith.push({ id, error });
  }
  close(): void {
    this.closed = true;
  }

  /** Test helper: fire a notification as if the app-server sent it. */
  emitNotification(method: string, params: unknown): void {
    this.notificationHandlers.get(method)?.(params);
  }
  /** Test helper: fire a server-initiated request as if the app-server sent it. */
  emitRequest(method: string, params: unknown, id: number | string): void {
    this.requestHandlers.get(method)?.(params, id);
  }
}

describe('run() against the app-server protocol', () => {
  it('initializes with experimentalApi, starts the thread, yields init with the thread id, then starts the turn', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const iterator = run(baseArgs(), transport)[Symbol.asyncIterator]();
    // Drive one event at a time so we can assert requests were sent in order
    // without the turn/completed notification (never fired here) blocking forever.
    const initEvent = await iterator.next();
    events.push(initEvent.value);

    expect(events[0]).toEqual({ kind: 'init', vendorSessionId: 'thread-1' });
    expect(transport.requests[0]).toMatchObject({
      method: 'initialize',
      params: { capabilities: { experimentalApi: true, requestAttestation: false } },
    });
    expect(transport.requests[1]?.method).toBe('thread/start');
    expect(transport.requests[2]).toMatchObject({
      method: 'turn/start',
      params: { threadId: 'thread-1', input: [{ type: 'text', text: 'hello', text_elements: [] }] },
    });
  });

  it('resumes by id via thread/resume without a dynamicTools field', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/resume', { thread: { id: 'thread-1' } });

    const iterator = run(
      baseArgs({ resumeId: 'thread-1', tooling: { tools: [echoTool] } }),
      transport,
    )[Symbol.asyncIterator]();
    await iterator.next();

    const resumeCall = transport.requests.find((r) => r.method === 'thread/resume');
    expect(resumeCall?.params).toMatchObject({ threadId: 'thread-1' });
    expect((resumeCall?.params as Record<string, unknown>)['dynamicTools']).toBeUndefined();
  });

  it('answers item/tool/call by running the matching handler and yields tool_call then tool_result', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs({ tooling: { tools: [echoTool] } }), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    // Wait for the thread to start (the init event), then simulate the
    // server calling the dynamic tool, then complete the turn.
    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitRequest(
      'item/tool/call',
      {
        threadId: 'thread-1',
        turnId: 't1',
        callId: 'c1',
        namespace: null,
        tool: 'echo',
        arguments: { text: 'hi' },
      },
      1,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    expect(events).toContainEqual({ kind: 'tool_call', name: 'echo', args: { text: 'hi' } });
    expect(events).toContainEqual({ kind: 'tool_result', name: 'echo', result: 'echo:hi' });
    expect(transport.respondedWith[0]).toMatchObject({
      id: 1,
      result: { contentItems: [{ type: 'inputText', text: 'echo:hi' }], success: true },
    });
  });

  it('yields text for an item/completed agentMessage item', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('item/completed', {
      item: { type: 'agentMessage', text: 'hi there' },
    });
    // A non-agentMessage item, and an agentMessage with no text, both yield nothing.
    transport.emitNotification('item/completed', { item: { type: 'reasoning' } });
    transport.emitNotification('item/completed', { item: { type: 'agentMessage', text: '' } });
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    expect(events.filter((e) => (e as { kind: string }).kind === 'text')).toEqual([
      { kind: 'text', text: 'hi there' },
    ]);
  });

  it('wraps a non-string tool result (already MCP-style content blocks) verbatim into contentItems', async () => {
    const blockTool: Tool = {
      name: 'blocks',
      description: 'returns content blocks',
      inputSchema: { type: 'object' },
      handler: () => ({ content: [{ type: 'text', text: 'a' }] }),
    };
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs({ tooling: { tools: [blockTool] } }), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitRequest(
      'item/tool/call',
      {
        threadId: 'thread-1',
        turnId: 't1',
        callId: 'c1',
        namespace: null,
        tool: 'blocks',
        arguments: {},
      },
      5,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    expect(transport.respondedWith[0]).toMatchObject({
      id: 5,
      result: { contentItems: [{ type: 'text', text: 'a' }], success: true },
    });
  });

  it('ends with done carrying the latest thread/tokenUsage/updated breakdown on turn/completed', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('thread/tokenUsage/updated', {
      tokenUsage: {
        last: {
          totalTokens: 30,
          inputTokens: 20,
          cachedInputTokens: 5,
          cacheWriteInputTokens: 2,
          outputTokens: 10,
          reasoningOutputTokens: 0,
        },
      },
    });
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    const done = events[events.length - 1] as { kind: string; usage: Record<string, unknown> };
    expect(done.kind).toBe('done');
    // inputTokens (20) already includes cachedInputTokens (5); normalise
    // subtracts it back out then adds the cache write (2): 20 - 5 + 2 = 17.
    expect(done.usage).toEqual({ input: 17, cached: 5, output: 10, model: 'gpt-5.6-sol' });
  });

  it('ends with error, classified from codexErrorInfo, when the turn fails', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('turn/completed', {
      turn: {
        status: 'failed',
        error: { message: 'rate limited', codexErrorInfo: 'rateLimitExceeded' },
      },
    });
    await collector;

    expect(events[events.length - 1]).toMatchObject({
      kind: 'error',
      classified: { kind: 'limit' },
    });
  });

  it('answers an item/tool/call for an unrecognised tool name with a JSON-RPC error, no event', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs({ tooling: { tools: [echoTool] } }), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitRequest(
      'item/tool/call',
      {
        threadId: 'thread-1',
        turnId: 't1',
        callId: 'c1',
        namespace: null,
        tool: 'nope',
        arguments: {},
      },
      2,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    expect(events.some((e) => (e as { kind: string }).kind === 'tool_call')).toBe(false);
    expect(transport.respondedWith[0]).toMatchObject({ id: 2, error: { code: -32602 } });
  });

  it('answers an item/tool/call whose handler throws with success: false and the error message', async () => {
    const throwingTool: Tool = {
      name: 'boom',
      description: 'always throws',
      inputSchema: { type: 'object' },
      handler: () => {
        throw new Error('kaboom');
      },
    };
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs({ tooling: { tools: [throwingTool] } }), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitRequest(
      'item/tool/call',
      {
        threadId: 'thread-1',
        turnId: 't1',
        callId: 'c1',
        namespace: null,
        tool: 'boom',
        arguments: {},
      },
      3,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    expect(transport.respondedWith[0]).toMatchObject({
      id: 3,
      result: { contentItems: [{ type: 'inputText', text: 'kaboom' }], success: false },
    });
  });

  it('stringifies a non-Error rejection from a tool handler', async () => {
    const throwingTool: Tool = {
      name: 'boom',
      description: 'always rejects with a plain string',
      inputSchema: { type: 'object' },
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- deliberately a non-Error rejection: this test asserts run() stringifies it.
      handler: () => Promise.reject('nope'),
    };
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs({ tooling: { tools: [throwingTool] } }), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitRequest(
      'item/tool/call',
      {
        threadId: 'thread-1',
        turnId: 't1',
        callId: 'c1',
        namespace: null,
        tool: 'boom',
        arguments: {},
      },
      6,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    expect(transport.respondedWith[0]).toMatchObject({
      id: 6,
      result: { contentItems: [{ type: 'inputText', text: 'nope' }], success: false },
    });
  });

  it("defaults a partially-populated tokenUsage breakdown's missing fields to zero", async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('thread/tokenUsage/updated', {
      tokenUsage: { last: { inputTokens: 10 } },
    });
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    const done = events[events.length - 1] as { kind: string; usage: Record<string, number> };
    expect(done.usage).toEqual({ input: 10, cached: 0, output: 0, model: 'gpt-5.6-sol' });
  });

  it('classifies a turn error whose codexErrorInfo is not a plain string (e.g. an HTTP-status variant) with no structured info', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('turn/completed', {
      turn: {
        status: 'failed',
        error: {
          message: 'connection failed',
          codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 502 } },
        },
      },
    });
    await collector;

    expect(events[events.length - 1]).toMatchObject({
      kind: 'error',
      classified: { kind: 'transient' },
    });
  });

  it('ends with error, classified transient, on a bare "error" notification', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('error', { message: 'something went wrong' });
    await collector;

    expect(events[events.length - 1]).toMatchObject({
      kind: 'error',
      classified: { kind: 'transient' },
    });
  });

  it('ends with error, classified, when initialize itself rejects', async () => {
    const transport = new FakeTransport();
    transport.rejectMethod = 'initialize';

    const events: unknown[] = [];
    for await (const event of run(baseArgs(), transport)) events.push(event);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'error', classified: { kind: 'transient' } });
  });
});

describe('run() without an injected transport', () => {
  it('constructs its own CodexTransport (spawning `codex app-server` by default) and closes it once the stream ends', async () => {
    // A fresh fake child per test, wired the same way
    // tests/backends/transport.unit.test.ts drives CodexTransport directly —
    // this test's own concern is one layer up: that run(), given no
    // transport, owns the one it creates and closes it on the way out.
    const child = fakeChildProcess();
    spawnMock.mockReturnValueOnce(child);

    const events: unknown[] = [];
    const gen = run(baseArgs());
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    const [initializeCall] = writtenMessages(child);
    expect(initializeCall).toMatchObject({ method: 'initialize' });
    sendLine(child, { jsonrpc: '2.0', id: (initializeCall as { id: number }).id, result: {} });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const startCall = writtenMessages(child).find((m) => m['method'] === 'thread/start') as {
      id: number;
    };
    sendLine(child, { jsonrpc: '2.0', id: startCall.id, result: { thread: { id: 'thread-1' } } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const turnStartCall = writtenMessages(child).find((m) => m['method'] === 'turn/start') as {
      id: number;
    };
    sendLine(child, { jsonrpc: '2.0', id: turnStartCall.id, result: {} });
    await new Promise((resolve) => setTimeout(resolve, 0));

    sendLine(child, {
      jsonrpc: '2.0',
      method: 'turn/completed',
      params: { turn: { status: 'completed', error: null } },
    });
    await collector;

    expect(spawnMock).toHaveBeenCalledWith('codex', ['app-server'], expect.objectContaining({}));
    expect(child.kill).toHaveBeenCalledTimes(1);
  });
});
