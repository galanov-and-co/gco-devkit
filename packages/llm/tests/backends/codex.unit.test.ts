import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { SERVER_REQUEST_METHODS, buildThreadParams, run } from '../../src/backends/codex.js';
import type { CodexTransportLike, JsonRpcErrorShape } from '../../src/backends/transport.js';
import type { PromptArgs, Tool } from '../../src/types.js';

// Only the "run() without an injected transport" suite at the bottom of this
// file exercises the real CodexTransport (and therefore node:child_process);
// every other test hands run() a FakeTransport directly, so this mock never
// affects them.
interface FakeStdin extends EventEmitter {
  write: ReturnType<typeof vi.fn>;
}
interface FakeChild extends EventEmitter {
  stdout: PassThrough;
  stderr: PassThrough;
  stdin: FakeStdin;
  kill: ReturnType<typeof vi.fn>;
}
function fakeChildProcess(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const stdin = new EventEmitter() as FakeStdin;
  stdin.write = vi.fn();
  child.stdin = stdin;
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

  it('sets the top-level tool_output_token_limit only when tooling.maxResultTokens is set, and never a server-level key', () => {
    const mcp = [{ name: 'wiki', command: 'node', args: ['server.js'] }];
    const withoutLimit = buildThreadParams(baseArgs({ tooling: { mcp } }));
    const bareConfig = withoutLimit['config'] as Record<string, unknown>;
    expect(bareConfig).not.toHaveProperty('tool_output_token_limit');
    expect(
      (bareConfig['mcp_servers'] as Record<string, Record<string, unknown>>)['wiki'],
    ).not.toHaveProperty('output_token_limit');

    const withLimit = buildThreadParams(baseArgs({ tooling: { mcp, maxResultTokens: 100_000 } }));
    const raisedConfig = withLimit['config'] as Record<string, unknown>;
    expect(raisedConfig['tool_output_token_limit']).toBe(100_000);
    // The server-level spelling the previous version wrote is not a field of
    // codex-cli 0.153.4's own MCP-server config struct (see the module doc
    // comment); it must not come back.
    expect(
      (raisedConfig['mcp_servers'] as Record<string, Record<string, unknown>>)['wiki'],
    ).not.toHaveProperty('output_token_limit');
  });

  it('sets project_doc_max_bytes to 0 so the working directory AGENTS.md is never read', () => {
    const config = buildThreadParams(baseArgs())['config'] as Record<string, unknown>;
    expect(config['project_doc_max_bytes']).toBe(0);
  });

  it('rejects vendorOptions.codex.approvalPolicy: never, the one value that removes the package fence', () => {
    expect(() =>
      buildThreadParams(baseArgs({ vendorOptions: { codex: { approvalPolicy: 'never' } } })),
    ).toThrow(/approvalPolicy: 'never'/);
    // Any other value still passes through — the escape hatch stays open.
    expect(
      buildThreadParams(baseArgs({ vendorOptions: { codex: { approvalPolicy: 'on-failure' } } }))[
        'approvalPolicy'
      ],
    ).toBe('on-failure');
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
          codex: {
            config: { model_auto_compact_token_limit: 200_000, project_doc_max_bytes: 4_096 },
            serviceTier: 'priority',
          },
        },
      }),
    );
    const config = params['config'] as Record<string, unknown>;
    expect(config['model_auto_compact_token_limit']).toBe(200_000);
    // The caller's own value wins over the package's default of 0.
    expect(config['project_doc_max_bytes']).toBe(4_096);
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
  private readonly closeHandlers: ((reason: JsonRpcErrorShape) => void)[] = [];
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
  onClose(handler: (reason: JsonRpcErrorShape) => void): void {
    this.closeHandlers.push(handler);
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

  /** Test helper: every request method `run()` registered a handler for. */
  registeredRequestMethods(): string[] {
    return [...this.requestHandlers.keys()];
  }
  /** Test helper: fire a notification as if the app-server sent it. */
  emitNotification(method: string, params: unknown): void {
    this.notificationHandlers.get(method)?.(params);
  }
  /** Test helper: fire a server-initiated request as if the app-server sent it. */
  emitRequest(method: string, params: unknown, id: number | string): void {
    this.requestHandlers.get(method)?.(params, id);
  }
  /** Test helper: fire onClose as if the child process had exited. */
  emitClose(reason: JsonRpcErrorShape): void {
    for (const handler of this.closeHandlers) handler(reason);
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

    expect(events[0]).toEqual({
      kind: 'init',
      vendorSessionId: 'thread-1',
      vendorInit: { thread: { id: 'thread-1' } },
    });
    expect(transport.requests[0]).toMatchObject({
      method: 'initialize',
      params: { capabilities: { experimentalApi: true, requestAttestation: false } },
    });
    expect(transport.requests[1]?.method).toBe('thread/start');
    expect(transport.requests[1]).toMatchObject({
      method: 'thread/start',
      params: { approvalPolicy: 'on-request' },
    });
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

    const done = events[events.length - 1] as {
      kind: string;
      usage: Record<string, unknown>;
      vendorUsage?: Record<string, unknown>;
    };
    expect(done.kind).toBe('done');
    // inputTokens (20) already includes cachedInputTokens (5); normalise
    // subtracts it back out then adds the cache write (2): 20 - 5 + 2 = 17.
    expect(done.usage).toEqual({ input: 17, cached: 5, output: 10, model: 'gpt-5.6-sol' });
    // The raw breakdown carried through unchanged: `normalise` above is lossy,
    // so probe (a)'s "does inputTokens already include cacheWriteInputTokens?"
    // is only answerable from these numbers.
    expect(done.vendorUsage).toEqual({
      totalTokens: 30,
      inputTokens: 20,
      cachedInputTokens: 5,
      cacheWriteInputTokens: 2,
      outputTokens: 10,
      reasoningOutputTokens: 0,
    });
  });

  it('reads Usage.model off thread/start’s own resolved model, not the requested args.model — gco-devkit#403', async () => {
    const transport = new FakeTransport();
    // The app-server's own resolved model can differ from what was requested
    // (`ThreadStartResponse.model`, codex-cli 0.153.4) — a dated alias here,
    // distinct from baseArgs()'s bare 'gpt-5.6-sol', proves usage.model comes
    // from the response rather than merely echoing the request.
    transport.responses.set('thread/start', {
      thread: { id: 'thread-1' },
      model: 'gpt-5.6-sol-2026-09-01',
    });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    const done = events[events.length - 1] as { kind: string; usage: Record<string, unknown> };
    expect(done.kind).toBe('done');
    expect(done.usage['model']).toBe('gpt-5.6-sol-2026-09-01');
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

  it('classifies a turn error whose codexErrorInfo is an object-shaped HTTP-status variant carrying a non-401/429 status as transient', async () => {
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

  it('classifies a turn error whose codexErrorInfo is an object-shaped variant carrying httpStatusCode 401 as fatal', async () => {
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
          message: 'unauthorized',
          codexErrorInfo: { responseStreamConnectionFailed: { httpStatusCode: 401 } },
        },
      },
    });
    await collector;

    expect(events[events.length - 1]).toMatchObject({
      kind: 'error',
      classified: { kind: 'fatal' },
    });
  });

  it('ends with error, classified from codexErrorInfo, on an "error" notification with willRetry: false', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('error', {
      error: { message: 'rate limited', codexErrorInfo: 'rateLimitExceeded' },
      willRetry: false,
      threadId: 'thread-1',
      turnId: 't1',
    });
    await collector;

    // Regression: this handler used to hardcode `info: null`, so a
    // rate-limit or auth error arriving as a bare "error" notification
    // (rather than a failed turn/completed) misclassified as transient.
    expect(events[events.length - 1]).toMatchObject({
      kind: 'error',
      classified: { kind: 'limit' },
    });
  });

  it('classifies unauthorized the same way on the "error" notification path', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('error', {
      error: { message: 'not authorized', codexErrorInfo: 'unauthorized' },
      willRetry: false,
      threadId: 'thread-1',
      turnId: 't1',
    });
    await collector;

    expect(events[events.length - 1]).toMatchObject({
      kind: 'error',
      classified: { kind: 'fatal' },
    });
  });

  it('does not end the stream on an "error" notification with willRetry: true — Codex is retrying the turn itself', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    // Only the init event so far (thread/start resolves immediately in
    // FakeTransport) — no error event yet.
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'init', vendorSessionId: 'thread-1' });

    transport.emitNotification('error', {
      error: { message: 'server overloaded, retrying', codexErrorInfo: 'serverOverloaded' },
      willRetry: true,
      threadId: 'thread-1',
      turnId: 't1',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Still just the init event — the stream is still open, waiting on
    // Codex's own retry, not ended by the willRetry:true notification.
    expect(events).toHaveLength(1);

    // The turn eventually completes on its own; the earlier willRetry:true
    // notification must not have already ended the stream.
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;
    expect(events[events.length - 1]).toMatchObject({ kind: 'done' });
  });

  it('closing the transport mid-turn settles the stream instead of hanging forever', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    // Past thread/start and turn/start (both resolved by FakeTransport),
    // nothing else ever fires — the child died mid-turn.
    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitClose({ code: -32000, message: 'codex app-server exited' });
    await collector;

    expect(events[events.length - 1]).toMatchObject({
      kind: 'error',
      classified: { kind: 'transient' },
    });
  });

  it('a transport close after the turn already completed is a no-op (settle is idempotent)', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;
    transport.emitClose({ code: -32000, message: 'codex app-server exited' });

    // init + done, and nothing else — the close after the fact never added a
    // second terminal event.
    expect(events).toHaveLength(2);
    expect(events[events.length - 1]).toMatchObject({ kind: 'done' });
  });

  // `on-request`, not `never`: under `never` the app-server refuses a
  // `tooling.mcp` tool call outright ("MCP tool call requires approval, but
  // approval policy is never") without ever asking the client, so no handler
  // can rescue it. The fence is these handlers, which decline every
  // escalation on the spot — never a human, never a wait.
  it('registers a handler for every ServerRequest method the protocol declares, so an unanswered one can never fall through to the transport -32601', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) void event;
    })();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const registered = [...transport.registeredRequestMethods()].sort();
    // Both directions: nothing in the protocol's union is unhandled, and
    // nothing is registered that the union does not declare. A new member in
    // a future codex-cli therefore fails here (once SERVER_REQUEST_METHODS is
    // regenerated) instead of aborting a live turn.
    expect(registered).toEqual([...SERVER_REQUEST_METHODS].sort());

    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;
  });

  it('answers every approval/elicitation/input request with a well-formed response rather than a generic protocol error', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(transport.requests.find((r) => r.method === 'thread/start')?.params).toMatchObject({
      approvalPolicy: 'on-request',
    });

    transport.emitRequest('item/commandExecution/requestApproval', {}, 10);
    transport.emitRequest('item/fileChange/requestApproval', {}, 11);
    transport.emitRequest('applyPatchApproval', {}, 12);
    transport.emitRequest('execCommandApproval', {}, 13);
    transport.emitRequest(
      'item/tool/requestUserInput',
      { questions: [{ id: 'q1', header: 'h', question: 'which branch?' }] },
      14,
    );
    transport.emitRequest('mcpServer/elicitation/request', {}, 15);
    transport.emitRequest('item/permissions/requestApproval', {}, 16);
    transport.emitRequest('currentTime/read', { threadId: 'thread-1' }, 17);
    transport.emitRequest('account/chatgptAuthTokens/refresh', { reason: 'unauthorized' }, 18);
    transport.emitRequest('attestation/generate', {}, 19);
    await new Promise((resolve) => setTimeout(resolve, 0));

    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    const byId = new Map(transport.respondedWith.map((r) => [r.id, r]));
    expect(byId.get(10)).toMatchObject({ result: { decision: 'decline' } });
    expect(byId.get(11)).toMatchObject({ result: { decision: 'decline' } });
    const deniedRejection =
      'auto-denied: this session answers approvals programmatically and grants no escalation';
    expect(byId.get(12)).toMatchObject({
      result: { decision: { denied: { rejection: deniedRejection } } },
    });
    expect(byId.get(13)).toMatchObject({
      result: { decision: { denied: { rejection: deniedRejection } } },
    });
    expect(byId.get(14)).toMatchObject({ result: { answers: {} } });
    expect(byId.get(15)).toMatchObject({ result: { action: 'decline' } });
    // The modern permission family, the broadest escalation the protocol can
    // ask for (network egress and filesystem access, grantable for a whole
    // session): answered with an empty grant at the narrowest scope, never
    // left to the transport's -32601.
    expect(byId.get(16)).toMatchObject({
      result: {
        permissions: { network: { enabled: false }, fileSystem: { read: [], write: [] } },
        scope: 'turn',
      },
    });
    const now = Math.floor(Date.now() / 1000);
    const time = (byId.get(17)?.result as { currentTimeAt: number }).currentTimeAt;
    expect(time).toBeGreaterThanOrEqual(now - 5);
    expect(time).toBeLessThanOrEqual(now + 5);
    // Neither of these can be answered truthfully by a client that manages no
    // credentials — but a *specific* JSON-RPC error names the reason, where
    // the transport's generic "no handler for <method>" does not.
    expect(byId.get(18)?.error?.code).toBe(-32003);
    expect(byId.get(19)?.error?.code).toBe(-32003);
    // None of the denials became a turn event, except the user-input question
    // (see its own test below).
    expect(events.some((e) => (e as { kind: string }).kind === 'tool_call')).toBe(false);
  });

  it('accepts an mcpServer/elicitation/request tagged mcp_tool_call only when serverName is one this call handed over', async () => {
    // Codex overloads this one RPC method for two different purposes: a
    // genuine MCP elicitation (declined — no human to ask), and — tagged
    // via this `_meta` field, undocumented in the generated protocol types
    // and found by inspecting the app-server's raw JSON-RPC traffic — its
    // own gate on an *external* MCP server's tool call. `_meta` is
    // `JsonValue | null` and mirrors the MCP server's own `_meta` in several
    // elicitation modes, so any server reachable by the session can set that
    // tag — including the account-level app connectors probe (a) recorded as
    // a Codex bare-mode residual. `serverName` is a first-class protocol
    // field the server fills in, so acceptance is gated on that instead.
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(
      baseArgs({ tooling: { mcp: [{ name: 'wiki', command: 'node', args: ['server.js'] }] } }),
      transport,
    );
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitRequest(
      'mcpServer/elicitation/request',
      { serverName: 'wiki', mode: 'form', _meta: { codex_approval_kind: 'mcp_tool_call' } },
      20,
    );
    // Same forgeable tag, a server this call never handed over.
    transport.emitRequest(
      'mcpServer/elicitation/request',
      { serverName: 'codex_apps', mode: 'form', _meta: { codex_approval_kind: 'mcp_tool_call' } },
      21,
    );
    // A handed server, but a genuine elicitation rather than the approval
    // gate — still declined, there is no human to ask.
    transport.emitRequest('mcpServer/elicitation/request', { serverName: 'wiki' }, 22);
    // The tag alone, with no serverName at all.
    transport.emitRequest(
      'mcpServer/elicitation/request',
      { _meta: { codex_approval_kind: 'mcp_tool_call' } },
      23,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    const byId = new Map(transport.respondedWith.map((r) => [r.id, r]));
    expect(byId.get(20)).toMatchObject({ result: { action: 'accept' } });
    expect(byId.get(21)).toMatchObject({ result: { action: 'decline' } });
    expect(byId.get(22)).toMatchObject({ result: { action: 'decline' } });
    expect(byId.get(23)).toMatchObject({ result: { action: 'decline' } });
  });

  it('counts a server handed only through vendorOptions.codex.config.mcp_servers as handed too', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const gen = run(
      baseArgs({
        vendorOptions: { codex: { config: { mcp_servers: { blob: { command: 'node' } } } } },
      }),
      transport,
    );
    const collector = (async () => {
      for await (const event of gen) void event;
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitRequest(
      'mcpServer/elicitation/request',
      { serverName: 'blob', _meta: { codex_approval_kind: 'mcp_tool_call' } },
      30,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    expect(transport.respondedWith.find((r) => r.id === 30)).toMatchObject({
      result: { action: 'accept' },
    });
  });

  it('yields a question event for item/tool/requestUserInput before answering it empty', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitRequest(
      'item/tool/requestUserInput',
      {
        questions: [
          { id: 'q1', header: 'Branch', question: 'which branch?' },
          { id: 'q2', header: 'Scope', question: 'how far back?' },
        ],
      },
      40,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    expect(events).toContainEqual({ kind: 'question', text: 'which branch?\nhow far back?' });
    expect(transport.respondedWith.find((r) => r.id === 40)).toMatchObject({
      result: { answers: {} },
    });
  });

  it('maps a built-in tool item on item/completed to a tool_call event, and contextCompaction to compacted', async () => {
    const transport = new FakeTransport();
    transport.responses.set('thread/start', { thread: { id: 'thread-1' } });

    const events: unknown[] = [];
    const gen = run(baseArgs(), transport);
    const collector = (async () => {
      for await (const event of gen) events.push(event);
    })();

    await new Promise((resolve) => setTimeout(resolve, 0));
    transport.emitNotification('item/completed', {
      item: { type: 'commandExecution', id: 'i1', command: 'cat /tmp/spill' },
    });
    transport.emitNotification('item/completed', {
      item: { type: 'mcpToolCall', id: 'i2', server: 'blob', tool: 'blob', arguments: { n: 3 } },
    });
    transport.emitNotification('item/completed', {
      item: { type: 'functionCallOutput', id: 'i3', name: 'apply_patch' },
    });
    transport.emitNotification('item/completed', { item: { type: 'contextCompaction', id: 'i4' } });
    // Already reported by the item/tool/call request handler — not doubled.
    transport.emitNotification('item/completed', {
      item: { type: 'dynamicToolCall', id: 'i5', tool: 'echo' },
    });
    // Carries no tool call and no compaction.
    transport.emitNotification('item/completed', { item: { type: 'reasoning', id: 'i6' } });
    transport.emitNotification('turn/completed', { turn: { status: 'completed', error: null } });
    await collector;

    expect(events).toContainEqual({ kind: 'tool_call', name: 'commandExecution', args: {} });
    expect(events).toContainEqual({ kind: 'tool_call', name: 'blob', args: { n: 3 } });
    expect(events).toContainEqual({ kind: 'tool_call', name: 'apply_patch', args: {} });
    expect(events).toContainEqual({ kind: 'compacted' });
    expect(events.filter((e) => (e as { kind: string }).kind === 'tool_call')).toHaveLength(3);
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

  it('passes vendorOptions.env through to the spawned transport, on top of process.env — the Codex equivalent of buildOptions.env on the Claude side', async () => {
    const child = fakeChildProcess();
    spawnMock.mockReturnValueOnce(child);

    const gen = run(baseArgs({ vendorOptions: { env: { FOO: 'bar' } } }));
    void gen.next();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const lastCall = spawnMock.mock.calls[spawnMock.mock.calls.length - 1];
    const spawnedEnv = (lastCall?.[2] as { env?: Record<string, string> })?.env;
    expect(spawnedEnv?.['FOO']).toBe('bar');
    expect(spawnedEnv?.['PATH']).toBe(process.env['PATH']);

    // Drain the generator so nothing leaks a dangling handle into later tests.
    const [initializeCall] = writtenMessages(child);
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
    const drained: unknown[] = [];
    for await (const event of gen) drained.push(event);
    expect(drained[drained.length - 1]).toMatchObject({ kind: 'done' });
  });
});
