import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it, vi } from 'vitest';

import {
  buildOptions,
  type ClaudeSdk,
  type RawSdkMessage,
  resultSizeMeta,
  run,
} from '../../src/backends/claude.js';
import type { PromptArgs, Tool, TurnEvent } from '../../src/types.js';

function baseArgs(overrides: Partial<PromptArgs> = {}): PromptArgs {
  return {
    provider: 'claude',
    model: 'opus',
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

describe('buildOptions', () => {
  it('maps model and effort onto the SDK option names', () => {
    const options = buildOptions(baseArgs({ model: 'fable', effort: 'xhigh' }));
    expect(options['model']).toBe('fable');
    expect(options['effort']).toBe('xhigh');
  });

  it('leaves settingSources unset when builtin defaults to true, matching today’s (leaky) CLI-default behaviour', () => {
    expect(buildOptions(baseArgs())['settingSources']).toBeUndefined();
  });

  it('locks bare mode down to genuinely no ambient config: settingSources, strictMcpConfig, disableClaudeAiConnectors', () => {
    const options = buildOptions(baseArgs({ tooling: { builtin: false } }));
    expect(options['settingSources']).toEqual([]);
    expect(options['strictMcpConfig']).toBe(true);
    expect(options['settings']).toEqual({ disableClaudeAiConnectors: true });
  });

  it('does not lock down settingSources/strictMcpConfig/settings when builtin defaults to true', () => {
    const options = buildOptions(baseArgs());
    expect(options['strictMcpConfig']).toBeUndefined();
    expect(options['settings']).toBeUndefined();
  });

  it('replaces the systemPrompt in bare mode with a non-empty custom prompt, instead of leaving it unset (which defaults to the whole claude_code preset)', () => {
    const options = buildOptions(baseArgs({ tooling: { builtin: false } }));
    // A plain '' is *not* a valid replacement here: the installed SDK's own
    // option normalisation (sdk.mjs) treats systemPrompt === undefined and
    // systemPrompt === '' identically (`s === void 0` and `typeof s ===
    // 'string'` both land on `p = ''`), so an empty string is
    // observationally a no-op against leaving the option unset entirely —
    // only a non-empty `{ type: 'custom', prompt }` takes a different branch
    // (`p = s.prompt`). This test pins the shape that actually replaces the
    // preset, not merely a falsy value.
    const systemPrompt = options['systemPrompt'] as { type: string; prompt: string };
    expect(systemPrompt.type).toBe('custom');
    expect(systemPrompt.prompt.length).toBeGreaterThan(0);
  });

  it('leaves systemPrompt unset when builtin defaults to true', () => {
    expect(buildOptions(baseArgs())['systemPrompt']).toBeUndefined();
  });

  it('lets vendorOptions.claude.systemPrompt opt back into the preset even in bare mode', () => {
    const options = buildOptions(
      baseArgs({
        tooling: { builtin: false },
        vendorOptions: { claude: { systemPrompt: { type: 'preset', preset: 'claude_code' } } },
      }),
    );
    expect(options['systemPrompt']).toEqual({ type: 'preset', preset: 'claude_code' });
  });

  it('spreads process.env then vendorOptions.env, since the SDK replaces rather than merges', () => {
    const options = buildOptions(baseArgs({ vendorOptions: { env: { FOO: 'bar' } } }));
    const env = options['env'] as Record<string, string | undefined>;
    expect(env['FOO']).toBe('bar');
    // process.env is still spread in underneath the caller's own additions.
    expect(env['PATH']).toBe(process.env['PATH']);
  });

  it('maps tooling.mcp stdio specs into mcpServers, keyed by name', () => {
    const options = buildOptions(
      baseArgs({ tooling: { mcp: [{ name: 'wiki', command: 'node', args: ['server.js'] }] } }),
    );
    const mcpServers = options['mcpServers'] as Record<string, { command: string; args: string[] }>;
    expect(mcpServers['wiki']).toEqual({ command: 'node', args: ['server.js'], env: undefined });
  });

  // The regression this pair exists for: mapping the server into `mcpServers`
  // without granting it left a caller-supplied server connected but unusable.
  // `prompt()` is non-interactive, so the permission prompt nobody can answer
  // ends the turn with the model reporting it lacked permission — a failure
  // that reads like the model's and is the package's.
  it('pre-allows a caller-supplied mcp server at the server level', () => {
    const options = buildOptions(
      baseArgs({
        tooling: {
          builtin: false,
          mcp: [{ name: 'wiki', command: 'node', args: ['server.js'] }],
        },
      }),
    );
    expect(options['allowedTools']).toEqual(['mcp__wiki']);
  });

  it('pre-allows handed servers and in-process tools together, servers first', () => {
    const options = buildOptions(
      baseArgs({
        tooling: {
          mcp: [
            { name: 'wiki', command: 'node', args: ['server.js'] },
            { name: 'other', command: 'node', args: ['other.js'] },
          ],
          tools: [echoTool],
        },
      }),
    );
    expect(options['allowedTools']).toEqual(['mcp__wiki', 'mcp__other', 'mcp__gco__echo']);
  });

  it('builds an in-process gco server from tooling.tools and pre-allows each as mcp__gco__<name>', () => {
    const options = buildOptions(baseArgs({ tooling: { tools: [echoTool] } }));
    expect(options['allowedTools']).toEqual(['mcp__gco__echo']);
    const mcpServers = options['mcpServers'] as Record<string, { type: string; name: string }>;
    expect(mcpServers['gco']).toMatchObject({ type: 'sdk', name: 'gco' });
  });

  it('omits mcpServers and allowedTools when no tool or mcp server is handed', () => {
    const options = buildOptions(baseArgs());
    expect(options['mcpServers']).toBeUndefined();
    expect(options['allowedTools']).toBeUndefined();
  });

  it('maps builtin: false onto tools: [] and persistSession: false', () => {
    const options = buildOptions(baseArgs({ tooling: { builtin: false } }));
    expect(options['tools']).toEqual([]);
    expect(options['persistSession']).toBe(false);
  });

  it('leaves tools and persistSession unset when builtin defaults to true', () => {
    const options = buildOptions(baseArgs());
    expect(options['tools']).toBeUndefined();
    expect(options['persistSession']).toBeUndefined();
  });

  it('maps resumeId onto the resume option', () => {
    expect(buildOptions(baseArgs({ resumeId: 'sess-123' }))['resume']).toBe('sess-123');
  });

  it('omits resume when no resumeId is given', () => {
    expect(buildOptions(baseArgs())['resume']).toBeUndefined();
  });

  it('lets vendorOptions.claude override anything this function set, passed through verbatim', () => {
    const options = buildOptions(
      baseArgs({ vendorOptions: { claude: { model: 'sonnet', maxTurns: 5 } } }),
    );
    expect(options['model']).toBe('sonnet');
    expect(options['maxTurns']).toBe(5);
  });
});

/**
 * Drive the in-process `gco` server with a real MCP `Client` over
 * `InMemoryTransport.createLinkedPair()` — the SDK's own supported way to
 * test a server end to end, so these tests exercise the exact wire protocol
 * (`tools/list`, `tools/call`) rather than reaching into private fields.
 */
async function connectClient(server: McpServer): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([client.connect(clientTransport), server.server.connect(serverTransport)]);
  return client;
}

/** Reach the `gco` server instance `buildOptions` built, or fail loudly with a clear message rather than a bare "possibly undefined". */
function gcoServer(options: Record<string, unknown>): McpServer {
  const servers = options['mcpServers'] as Record<string, { instance: McpServer }> | undefined;
  const entry = servers?.['gco'];
  if (!entry) throw new Error('buildOptions did not build a gco server for these tooling.tools');
  return entry.instance;
}

describe('the in-process gco tool server', () => {
  it('lists the handed tool with its JSON Schema verbatim and alwaysLoad set', async () => {
    const options = buildOptions(baseArgs({ tooling: { tools: [echoTool] } }));
    const client = await connectClient(gcoServer(options));

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({
      name: 'echo',
      description: 'echoes its input',
      inputSchema: echoTool.inputSchema,
      _meta: { 'anthropic/alwaysLoad': true },
    });
  });

  it('dispatches a call to the matching tool handler and wraps a string result as text content', async () => {
    const options = buildOptions(baseArgs({ tooling: { tools: [echoTool] } }));
    const client = await connectClient(gcoServer(options));

    const result = await client.callTool({ name: 'echo', arguments: { text: 'hi' } });
    expect(result.content).toEqual([{ type: 'text', text: 'echo:hi' }]);
  });

  it('leaves the result-size cap alone when tooling.maxResultTokens is unset, so the vendor default applies', async () => {
    const options = buildOptions(baseArgs({ tooling: { tools: [echoTool] } }));
    const client = await connectClient(gcoServer(options));

    const { tools } = await client.listTools();
    expect(tools[0]?._meta).not.toHaveProperty('anthropic/maxResultSizeChars');
    const result = await client.callTool({ name: 'echo', arguments: { text: 'hi' } });
    expect(result._meta).toBeUndefined();
    expect((options['env'] as Record<string, string>)['MAX_MCP_OUTPUT_TOKENS']).toBeUndefined();
  });

  it('raises the cap on the listing, on every result, and in the session env when tooling.maxResultTokens is set', async () => {
    // Probe (b) measured the default cap between 12,000 and 15,000 estimated
    // tokens and this raise carrying 110,000 intact; four characters per
    // token is the corpus's own estimate.
    const options = buildOptions(
      baseArgs({ tooling: { tools: [echoTool], maxResultTokens: 100_000 } }),
    );
    const client = await connectClient(gcoServer(options));

    const { tools } = await client.listTools();
    expect(tools[0]?._meta).toMatchObject({ 'anthropic/maxResultSizeChars': 400_000 });
    const result = await client.callTool({ name: 'echo', arguments: { text: 'hi' } });
    expect(result._meta).toEqual({ 'anthropic/maxResultSizeChars': 400_000 });
    expect((options['env'] as Record<string, string>)['MAX_MCP_OUTPUT_TOKENS']).toBe('100000');
  });

  it('lets an explicit MAX_MCP_OUTPUT_TOKENS in vendorOptions.env win over the one maxResultTokens derives', () => {
    const options = buildOptions(
      baseArgs({
        tooling: { tools: [echoTool], maxResultTokens: 100_000 },
        vendorOptions: { env: { MAX_MCP_OUTPUT_TOKENS: '7' } },
      }),
    );
    expect((options['env'] as Record<string, string>)['MAX_MCP_OUTPUT_TOKENS']).toBe('7');
  });

  it("refuses a maxResultTokens past Claude's documented 500,000-character per-tool ceiling", () => {
    // 125,000 tokens × 4 characters = exactly the ceiling: the last value
    // that can be honoured.
    expect(() =>
      buildOptions(baseArgs({ tooling: { tools: [echoTool], maxResultTokens: 125_000 } })),
    ).not.toThrow();
    expect(() =>
      buildOptions(baseArgs({ tooling: { tools: [echoTool], maxResultTokens: 125_001 } })),
    ).toThrow(/exceeds Claude's documented per-tool ceiling of 500000 characters/);
  });

  it('surfaces resultSizeMeta’s own RangeError for an invalid maxResultTokens, not mislabelled as exceeding the bound', () => {
    expect(() =>
      buildOptions(baseArgs({ tooling: { tools: [echoTool], maxResultTokens: -1 } })),
    ).toThrow(RangeError);
    expect(() =>
      buildOptions(baseArgs({ tooling: { tools: [echoTool], maxResultTokens: -1 } })),
    ).not.toThrow(/exceeds Claude's documented per-tool ceiling/);
  });

  it('resultSizeMeta converts tokens to characters at 4 characters per token', () => {
    expect(resultSizeMeta(100_000)).toEqual({ 'anthropic/maxResultSizeChars': 400_000 });
  });

  it('resultSizeMeta allows exactly the 500,000-character bound (125,000 tokens) and throws one token past it', () => {
    expect(resultSizeMeta(125_000)).toEqual({ 'anthropic/maxResultSizeChars': 500_000 });
    expect(() => resultSizeMeta(125_001)).toThrow(
      /exceeds Claude's documented per-tool ceiling of 500000 characters/,
    );
  });

  it('resultSizeMeta rejects NaN with a RangeError, not the bound-exceeded message', () => {
    expect(() => resultSizeMeta(NaN)).toThrow(RangeError);
    expect(() => resultSizeMeta(NaN)).toThrow(/finite, non-negative/);
  });

  it('resultSizeMeta rejects a negative token count with a RangeError, not the bound-exceeded message', () => {
    expect(() => resultSizeMeta(-1)).toThrow(RangeError);
    expect(() => resultSizeMeta(-1)).toThrow(/finite, non-negative/);
  });

  it('throws for an unknown tool name', async () => {
    const options = buildOptions(baseArgs({ tooling: { tools: [echoTool] } }));
    const client = await connectClient(gcoServer(options));

    await expect(client.callTool({ name: 'nope', arguments: {} })).rejects.toThrow(/unknown tool/);
  });
});

describe('mapMessage (via run())', () => {
  function fakeSdk(messages: RawSdkMessage[]): ClaudeSdk {
    let i = 0;
    return {
      query: () => ({
        [Symbol.asyncIterator]: () => ({
          next: (): Promise<IteratorResult<RawSdkMessage>> => {
            if (i >= messages.length) return Promise.resolve({ value: undefined, done: true });
            const value = messages[i];
            i += 1;
            return Promise.resolve(
              value === undefined ? { value: undefined, done: true } : { value, done: false },
            );
          },
        }),
      }),
    };
  }

  it('yields compacted for a system/compact_boundary message', async () => {
    // `SDKCompactBoundaryMessage` (sdk.d.ts). Unmapped, an auto-compaction
    // reached the consumer as nothing at all.
    const sdk = fakeSdk([
      {
        type: 'system',
        subtype: 'compact_boundary',
        session_id: 'abc',
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events).toEqual([{ kind: 'compacted' }]);
  });

  it('yields init with the vendor session id from the system/init message', async () => {
    const sdk = fakeSdk([{ type: 'system', subtype: 'init', session_id: 'abc' }]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events[0]).toEqual({ kind: 'init', vendorSessionId: 'abc' });
  });

  it('omits vendorInit entirely when the system/init message carries none of the SDKSystemMessage fields', async () => {
    const sdk = fakeSdk([{ type: 'system', subtype: 'init', session_id: 'abc' }]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events[0]).not.toHaveProperty('vendorInit');
  });

  it('carries the SDKSystemMessage fields (tools, mcp_servers, skills, plugins) onto the init event as vendorInit — the structural signal probe (a) asserts instead of asking the model', async () => {
    const sdk = fakeSdk([
      {
        type: 'system',
        subtype: 'init',
        session_id: 'abc',
        tools: ['mcp__gco__blob'],
        mcp_servers: [{ name: 'gco', status: 'connected' }],
        skills: [],
        plugins: [],
        agents: [],
        cwd: '/repo',
        permissionMode: 'default',
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events[0]).toEqual({
      kind: 'init',
      vendorSessionId: 'abc',
      vendorInit: {
        tools: ['mcp__gco__blob'],
        mcp_servers: [{ name: 'gco', status: 'connected' }],
        skills: [],
        plugins: [],
        agents: [],
        cwd: '/repo',
        permissionMode: 'default',
      },
    });
  });

  it('yields text for an assistant text block', async () => {
    const sdk = fakeSdk([
      { type: 'assistant', message: { content: [{ type: 'text', text: 'hi there' }] } },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events).toEqual([{ kind: 'text', text: 'hi there' }]);
  });

  it('yields tool_call for an assistant tool_use block, then tool_result naming it by id', async () => {
    const sdk = fakeSdk([
      {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: 'tu_1', name: 'echo', input: { text: 'hi' } }],
        },
      },
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'echo:hi' }] },
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events).toEqual([
      { kind: 'tool_call', name: 'echo', args: { text: 'hi' } },
      { kind: 'tool_result', name: 'echo', result: 'echo:hi' },
    ]);
  });

  it('joins a tool_result whose content is an array of text blocks', async () => {
    const sdk = fakeSdk([
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'tu_1', name: 'echo', input: {} }] },
      },
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tu_1',
              content: [
                { type: 'text', text: 'part one ' },
                { type: 'text', text: 'part two' },
              ],
            },
          ],
        },
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events[1]).toEqual({ kind: 'tool_result', name: 'echo', result: 'part one part two' });
  });

  it('falls back to an empty result string when tool_result content is neither a string nor an array', async () => {
    const sdk = fakeSdk([
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 42 }] },
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events).toEqual([{ kind: 'tool_result', name: 'tu_1', result: '' }]);
  });

  it('names a tool_result by its tool_use_id when no matching tool_use was seen in this stream', async () => {
    const sdk = fakeSdk([
      {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'unseen', content: 'x' }] },
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events).toEqual([{ kind: 'tool_result', name: 'unseen', result: 'x' }]);
  });

  it('ends with done carrying normalised usage, cache writes counted as input', async () => {
    const sdk = fakeSdk([
      { type: 'system', subtype: 'init', session_id: 'abc', model: 'claude-opus-4-8' },
      {
        type: 'result',
        subtype: 'success',
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 5,
          cache_read_input_tokens: 3,
          output_tokens: 20,
        },
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events[1]).toEqual({
      kind: 'done',
      usage: { input: 15, cached: 3, output: 20, model: 'claude-opus-4-8' },
      // The vendor's own block beside the normalised one — `normalise` is
      // lossy (input folds the cache write in and drops the cache read), so
      // a question about a raw field is unanswerable without it.
      vendorUsage: {
        input_tokens: 10,
        cache_creation_input_tokens: 5,
        cache_read_input_tokens: 3,
        output_tokens: 20,
      },
    });
  });

  it("prefers modelUsage's single key over the init-captured model when both are present — the SDK's own guidance for token/cost accounting, gco-devkit#403", async () => {
    const sdk = fakeSdk([
      { type: 'system', subtype: 'init', session_id: 'abc', model: 'claude-opus-4-8' },
      {
        type: 'result',
        subtype: 'success',
        // A different, dated model than init announced — the shape a
        // refusal fallback produces. modelUsage's one key must win.
        modelUsage: { 'claude-opus-4-8-20260901': { inputTokens: 10, outputTokens: 5 } },
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 5,
        },
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    const done = events.find((e): e is Extract<TurnEvent, { kind: 'done' }> => e.kind === 'done');
    expect(done?.usage.model).toBe('claude-opus-4-8-20260901');
  });

  it('falls back to the init-captured model when modelUsage names zero models', async () => {
    const sdk = fakeSdk([
      { type: 'system', subtype: 'init', session_id: 'abc', model: 'claude-opus-4-8' },
      {
        type: 'result',
        subtype: 'success',
        modelUsage: {},
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 5,
        },
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    const done = events.find((e): e is Extract<TurnEvent, { kind: 'done' }> => e.kind === 'done');
    expect(done?.usage.model).toBe('claude-opus-4-8');
  });

  it('falls back to the init-captured model when modelUsage names more than one (a subagent or sidechain ran a different model)', async () => {
    const sdk = fakeSdk([
      { type: 'system', subtype: 'init', session_id: 'abc', model: 'claude-opus-4-8' },
      {
        type: 'result',
        subtype: 'success',
        modelUsage: {
          'claude-opus-4-8': { inputTokens: 10, outputTokens: 5 },
          'claude-haiku-4-8': { inputTokens: 100, outputTokens: 1 },
        },
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 5,
        },
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    const done = events.find((e): e is Extract<TurnEvent, { kind: 'done' }> => e.kind === 'done');
    expect(done?.usage.model).toBe('claude-opus-4-8');
  });

  it('reads Usage.model off the init event, matching the real SDK shape where the terminal result carries no model at all — gco-devkit#403', async () => {
    const sdk = fakeSdk([
      { type: 'system', subtype: 'init', session_id: 'abc', model: 'claude-opus-4-8' },
      {
        type: 'result',
        subtype: 'success',
        // Deliberately no `model` here — `SDKResultSuccess`/`SDKResultError`
        // carry none (the bug gco-devkit#403 reported: `message.model ?? ''`
        // on a message that never has one). If this regresses to reading
        // `message.model` alone, `usage.model` goes back to `''`.
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 5,
        },
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    const done = events.find((e): e is Extract<TurnEvent, { kind: 'done' }> => e.kind === 'done');
    expect(done?.usage.model).toBe('claude-opus-4-8');
  });

  it('reads Usage.usd off the result message’s total_cost_usd — gco-devkit#403', async () => {
    const sdk = fakeSdk([
      { type: 'system', subtype: 'init', session_id: 'abc', model: 'claude-opus-4-8' },
      {
        type: 'result',
        subtype: 'success',
        total_cost_usd: 0.0842,
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 5,
        },
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    const done = events.find((e): e is Extract<TurnEvent, { kind: 'done' }> => e.kind === 'done');
    expect(done?.usage.usd).toBe(0.0842);
  });

  it('leaves Usage.usd unset when the result message carried no total_cost_usd', async () => {
    const sdk = fakeSdk([
      {
        type: 'result',
        subtype: 'success',
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 5,
        },
      },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    const done = events.find((e): e is Extract<TurnEvent, { kind: 'done' }> => e.kind === 'done');
    expect(done).toBeDefined();
    expect(done?.usage.usd).toBeUndefined();
  });

  it('omits vendorUsage when the result message carried no usage block at all', async () => {
    const sdk = fakeSdk([{ type: 'result', subtype: 'success', model: 'claude-opus-4-8' }]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events[0]).not.toHaveProperty('vendorUsage');
  });

  it('ends with error, classified, on a non-success result', async () => {
    const sdk = fakeSdk([{ type: 'result', subtype: 'error_max_turns' }]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'error', classified: { kind: 'transient' } });
  });

  it('prefers the granular assistant error code over the result subtype when classifying', async () => {
    const sdk = fakeSdk([
      { type: 'assistant', error: 'authentication_failed', message: { content: [] } },
      { type: 'result', subtype: 'error_during_execution' },
    ]);
    const events = [];
    for await (const event of run(baseArgs(), sdk)) events.push(event);
    expect(events[events.length - 1]).toMatchObject({
      kind: 'error',
      classified: { kind: 'fatal' },
    });
  });
});

describe('run() with no injected sdk', () => {
  it('lazily imports @anthropic-ai/claude-agent-sdk and calls its query()', async () => {
    const queryMock = vi.fn(() => ({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.resolve({ value: undefined, done: true } as const),
      }),
    }));
    vi.doMock('@anthropic-ai/claude-agent-sdk', () => ({ query: queryMock }));
    vi.resetModules();
    const { run: freshRun } = await import('../../src/backends/claude.js');

    const events = [];
    for await (const event of freshRun(baseArgs())) events.push(event);

    expect(events).toEqual([]);
    expect(queryMock).toHaveBeenCalledOnce();
    vi.doUnmock('@anthropic-ai/claude-agent-sdk');
    vi.resetModules();
  });
});
