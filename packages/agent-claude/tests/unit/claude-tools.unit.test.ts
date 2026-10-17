// Our tools on Claude's in-process MCP server `gco` (D13): each listing and result carries `alwaysLoad` and, with a
// cap, `maxResultSizeChars`; a call reaches the core's call-back with the model's arguments as sent.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';

import type { SessionTools, ToolCall } from '../../../agent/src/contracts.js';
import { checkArgs, resultChars } from '../../../agent/src/tool-args.js';
import { toolServer } from '../../src/tools.js';

const schema = { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] };

async function connect(tools: SessionTools) {
  const server = toolServer(tools);
  expect(server).toMatchObject({ type: 'sdk', name: 'gco' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.instance.connect(serverSide);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
  return client;
}

describe('the gco tool server (D13)', () => {
  it('lists every tool with its schema, alwaysLoad, and maxResultSizeChars = min(tokens x 4, 500000)', async () => {
    const calls: ToolCall[] = [];
    const client = await connect({
      specs: [
        { name: 'small', description: 'a', input: schema, maxResultChars: resultChars(100)! },
        { name: 'huge', description: 'b', input: schema, maxResultChars: resultChars(1_000_000)! },
        { name: 'plain', description: 'c', input: schema },
      ],
      call: (call) => {
        calls.push(call);
        return Promise.resolve({ ok: true, text: 'x' });
      },
    });
    const { tools } = await client.listTools();
    expect(tools).toEqual([
      {
        name: 'small',
        description: 'a',
        inputSchema: schema,
        _meta: { 'anthropic/alwaysLoad': true, 'anthropic/maxResultSizeChars': 400 },
      },
      {
        name: 'huge',
        description: 'b',
        inputSchema: schema,
        _meta: { 'anthropic/alwaysLoad': true, 'anthropic/maxResultSizeChars': 500_000 },
      },
      {
        name: 'plain',
        description: 'c',
        inputSchema: schema,
        _meta: { 'anthropic/alwaysLoad': true },
      },
    ]);
    const result = await client.callTool({ name: 'small', arguments: { code: 'a' } });
    expect(result).toEqual({
      content: [{ type: 'text', text: 'x' }],
      isError: false,
      _meta: { 'anthropic/alwaysLoad': true, 'anthropic/maxResultSizeChars': 400 },
    });
    expect(await client.callTool({ name: 'plain', arguments: { code: 'a' } })).toMatchObject({
      _meta: { 'anthropic/alwaysLoad': true },
    });
    await client.close();
  });

  it("hands a call to the core with the model's arguments as sent, so the core's coercion runs on them", async () => {
    const calls: ToolCall[] = [];
    const client = await connect({
      specs: [{ name: 'record', description: 'r', input: schema }],
      // The core's own check (run.ts callTool), which coerces 7 to "7".
      call: (call) => {
        calls.push(call);
        const checked = checkArgs(schema, call.args);
        return Promise.resolve(
          checked.ok
            ? { ok: true, text: JSON.stringify(checked.value) }
            : { ok: false, text: checked.message },
        );
      },
    });
    const result = await client.callTool({ name: 'record', arguments: { code: 7 } });
    expect(calls).toEqual([
      { callId: expect.any(String) as unknown, name: 'record', args: { code: 7 } },
    ]);
    expect(result).toMatchObject({
      content: [{ type: 'text', text: '{"code":"7"}' }],
      isError: false,
    });
    const failed = await client.callTool({ name: 'record', arguments: {} });
    expect(failed).toMatchObject({ isError: true });
    const second = await client.callTool({ name: 'record', arguments: { code: 'x' } });
    expect(second).toMatchObject({ isError: false });
    expect(new Set(calls.map((c) => c.callId)).size).toBe(3);
    await client.close();
  });

  it('answers a call to a tool it does not list with an error result, without calling the core', async () => {
    const calls: ToolCall[] = [];
    const client = await connect({
      specs: [],
      call: (call) => {
        calls.push(call);
        return Promise.resolve({ ok: true, text: '' });
      },
    });
    expect(await client.callTool({ name: 'nope', arguments: {} })).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'unknown tool nope' }],
    });
    expect(calls).toEqual([]);
    await client.close();
  });
});
