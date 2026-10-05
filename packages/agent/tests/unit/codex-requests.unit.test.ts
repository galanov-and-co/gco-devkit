// The Codex adapter's answer to every server request in the generated protocol (phase-4-codex.md step 8, D11): one
// case per `ServerRequest` method, and which MCP servers' tool-call elicitations are accepted.
import { describe, expect, it } from 'vitest';

import type { SessionSpec, ToolCall } from '../../src/contracts.js';
import { RpcFailure } from '../../src/harnesses/codex/transport.js';
import { flush, HAPPY, THREAD, TURN } from '../fake/codex-server.js';
import { codexSpec, startCodex } from '../fake/codex-session.js';

const REJECTION = '@galanov-and-co/agent answers approvals itself and grants none';

/** A started session's server, once the thread is up and `turn/start` is out. */
async function serverFor(spec: SessionSpec = codexSpec(), configRead: unknown = { config: {} }) {
  const started = startCodex(spec, 'hi', { script: { ...HAPPY, 'config/read': configRead } });
  await flush(5);
  expect(started.server().methods()).toContain('turn/start');
  return started.server();
}

const elicitation = (serverName: string, kind: unknown = 'mcp_tool_call') => ({
  threadId: THREAD,
  turnId: TURN,
  serverName,
  mode: 'form',
  _meta: { codex_approval_kind: kind },
  message: 'Allow the tool call?',
  requestedSchema: { type: 'object', properties: {} },
});

describe('the server-request answers (step 8)', () => {
  it('item/tool/call runs our tool through the core and answers { contentItems, success }', async () => {
    const calls: ToolCall[] = [];
    const server = await serverFor(
      codexSpec({
        tools: {
          specs: [],
          call: (call) => {
            calls.push(call);
            return Promise.resolve({ ok: false, text: 'no such word' });
          },
        },
      }),
    );
    const answer = await server.ask('item/tool/call', {
      threadId: THREAD,
      turnId: TURN,
      callId: 'call-1',
      namespace: null,
      tool: 'lookup',
      arguments: { word: 'x' },
    });
    expect(calls).toEqual([{ callId: 'call-1', name: 'lookup', args: { word: 'x' } }]);
    expect(answer).toEqual({
      contentItems: [{ type: 'inputText', text: 'no such word' }],
      success: false,
    });
  });

  it('item/commandExecution/requestApproval is declined', async () => {
    const server = await serverFor();
    expect(await server.ask('item/commandExecution/requestApproval', { threadId: THREAD })).toEqual(
      {
        decision: 'decline',
      },
    );
  });

  it('item/fileChange/requestApproval is declined', async () => {
    const server = await serverFor();
    expect(await server.ask('item/fileChange/requestApproval', { threadId: THREAD })).toEqual({
      decision: 'decline',
    });
  });

  it('item/permissions/requestApproval gets an empty grant for the turn', async () => {
    const server = await serverFor();
    expect(await server.ask('item/permissions/requestApproval', { threadId: THREAD })).toEqual({
      permissions: { network: { enabled: false }, fileSystem: { read: [], write: [] } },
      scope: 'turn',
    });
  });

  it('item/tool/requestUserInput gets no answers', async () => {
    const server = await serverFor();
    expect(await server.ask('item/tool/requestUserInput', { threadId: THREAD })).toEqual({
      answers: {},
    });
  });

  it.each(['applyPatchApproval', 'execCommandApproval'])(
    '%s is denied with a rejection naming the package',
    async (method) => {
      const server = await serverFor();
      expect(await server.ask(method, { conversationId: THREAD })).toEqual({
        decision: { denied: { rejection: REJECTION } },
      });
    },
  );

  it.each(['account/chatgptAuthTokens/refresh', 'attestation/generate'])(
    '%s is answered with error -32003',
    async (method) => {
      const server = await serverFor();
      const { failure } = (await server.ask(method, {})) as { failure: RpcFailure };
      expect(failure).toBeInstanceOf(RpcFailure);
      expect(failure.code).toBe(-32003);
      expect(failure.message).toContain('@galanov-and-co/agent');
    },
  );

  it('currentTime/read gets the current time in seconds', async () => {
    const server = await serverFor();
    const before = Math.floor(Date.now() / 1000);
    const answer = (await server.ask('currentTime/read', {})) as { currentTimeAt: number };
    expect(answer.currentTimeAt).toBeGreaterThanOrEqual(before);
    expect(answer.currentTimeAt).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  });

  it('a method the protocol does not list is answered -32601', async () => {
    const server = await serverFor();
    const { failure } = (await server.ask('item/unknown/request', {})) as { failure: RpcFailure };
    expect(failure.code).toBe(-32601);
  });
});

describe('MCP tool-call elicitations (D11)', () => {
  const echo = { command: 'node', args: ['echo.mjs'] };
  const declined = { action: 'decline', content: null, _meta: null };
  const accepted = { action: 'accept', content: null, _meta: null };
  const projectServer = { config: { mcp_servers: { proj: { command: 'proj' } } } };

  it('accepts a tool call on the agent’s own server at full', async () => {
    const server = await serverFor(codexSpec({ tooling: 'full', builtin: 'read', mcp: { echo } }));
    expect(await server.ask('mcpServer/elicitation/request', elicitation('echo'))).toEqual(
      accepted,
    );
  });

  it('declines a server not enabled for the session', async () => {
    const server = await serverFor(codexSpec({ tooling: 'full', builtin: 'read', mcp: { echo } }));
    expect(await server.ask('mcpServer/elicitation/request', elicitation('other'))).toEqual(
      declined,
    );
  });

  it('declines the agent’s own server below full', async () => {
    const server = await serverFor(
      codexSpec({ tooling: 'builtin', builtin: 'read', mcp: { echo } }),
    );
    expect(await server.ask('mcpServer/elicitation/request', elicitation('echo'))).toEqual(
      declined,
    );
  });

  it('declines an elicitation that is not a tool-call approval, even on an enabled server', async () => {
    const server = await serverFor(codexSpec({ tooling: 'full', builtin: 'read', mcp: { echo } }));
    expect(
      await server.ask('mcpServer/elicitation/request', elicitation('echo', 'something_else')),
    ).toEqual(declined);
  });

  it('accepts a project server config/read reported at full with workspace: true', async () => {
    const server = await serverFor(
      codexSpec({ tooling: 'full', builtin: 'read', workspace: true }),
      projectServer,
    );
    expect(server.paramsOf('config/read')).toEqual([{ cwd: process.cwd(), includeLayers: false }]);
    expect(await server.ask('mcpServer/elicitation/request', elicitation('proj'))).toEqual(
      accepted,
    );
  });

  it('declines the same project server at workspace: false', async () => {
    const server = await serverFor(
      codexSpec({ tooling: 'full', builtin: 'read', workspace: false }),
      projectServer,
    );
    expect(await server.ask('mcpServer/elicitation/request', elicitation('proj'))).toEqual(
      declined,
    );
  });
});
