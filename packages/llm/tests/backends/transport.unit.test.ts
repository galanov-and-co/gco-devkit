import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeChild extends EventEmitter {
  stdout: PassThrough;
  stdin: { write: ReturnType<typeof vi.fn> };
  kill: ReturnType<typeof vi.fn>;
}

function makeFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new PassThrough();
  child.stdin = { write: vi.fn() };
  child.kill = vi.fn();
  return child;
}

let fakeChild: FakeChild;
const spawnMock = vi.fn((...args: unknown[]) => {
  void args;
  return fakeChild;
});

vi.mock('node:child_process', () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
}));

/** Read what was written to the fake child's stdin as parsed JSON-RPC lines. */
function writtenMessages(child: FakeChild): Record<string, unknown>[] {
  return child.stdin.write.mock.calls.map(
    (call) => JSON.parse(String(call[0]).trim()) as Record<string, unknown>,
  );
}

function sendLine(child: FakeChild, payload: unknown): void {
  child.stdout.write(`${JSON.stringify(payload)}\n`);
}

/** Let the readline `line` event (an async stream event) fire before asserting. */
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('CodexTransport', () => {
  beforeEach(() => {
    fakeChild = makeFakeChild();
    spawnMock.mockClear();
  });

  it('spawns the codex binary with the app-server subcommand by default', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    new CodexTransport();
    expect(spawnMock).toHaveBeenCalledWith('codex', ['app-server'], expect.objectContaining({}));
  });

  it('spawns an overridden command and args', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    new CodexTransport({ command: '/path/to/codex', args: ['app-server', '--experimental'] });
    expect(spawnMock).toHaveBeenCalledWith(
      '/path/to/codex',
      ['app-server', '--experimental'],
      expect.objectContaining({}),
    );
  });

  it('writes a JSON-RPC request line and resolves with the matching response result', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    const transport = new CodexTransport();

    const pending = transport.request('thread/start', { model: 'astra' });
    const [sent] = writtenMessages(fakeChild);
    expect(sent).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      method: 'thread/start',
      params: { model: 'astra' },
    });

    sendLine(fakeChild, { jsonrpc: '2.0', id: 1, result: { thread: { id: 'abc' } } });
    await expect(pending).resolves.toEqual({ thread: { id: 'abc' } });
  });

  it('rejects a pending request when the response carries an error', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    const transport = new CodexTransport();

    const pending = transport.request('thread/start', {});
    sendLine(fakeChild, { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'boom' } });
    await expect(pending).rejects.toMatchObject({ code: -32000, message: 'boom' });
  });

  it('assigns increasing ids across multiple requests and routes each response to its own call', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    const transport = new CodexTransport();

    const first = transport.request('a');
    const second = transport.request('b');
    sendLine(fakeChild, { jsonrpc: '2.0', id: 2, result: 'second' });
    sendLine(fakeChild, { jsonrpc: '2.0', id: 1, result: 'first' });

    await expect(first).resolves.toBe('first');
    await expect(second).resolves.toBe('second');
  });

  it('delivers a notification (no id) to its registered handler', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    const transport = new CodexTransport();

    const handler = vi.fn();
    transport.onNotification('turn/completed', handler);
    sendLine(fakeChild, {
      jsonrpc: '2.0',
      method: 'turn/completed',
      params: { turn: { status: 'completed' } },
    });
    await tick();

    expect(handler).toHaveBeenCalledWith({ turn: { status: 'completed' } });
  });

  it('delivers a server-initiated request to its registered handler with the request id', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    const transport = new CodexTransport();

    const handler = vi.fn();
    transport.onRequest('item/tool/call', handler);
    sendLine(fakeChild, {
      jsonrpc: '2.0',
      id: 7,
      method: 'item/tool/call',
      params: { tool: 'echo' },
    });
    await tick();

    expect(handler).toHaveBeenCalledWith({ tool: 'echo' }, 7);
  });

  it('answers an unhandled server request with method-not-found rather than hanging the server', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    new CodexTransport();

    sendLine(fakeChild, { jsonrpc: '2.0', id: 9, method: 'unhandled/thing', params: {} });
    await tick();

    const [reply] = writtenMessages(fakeChild);
    expect(reply).toMatchObject({ jsonrpc: '2.0', id: 9, error: { code: -32601 } });
  });

  it('respond() writes a JSON-RPC result line for the given id', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    const transport = new CodexTransport();
    transport.respond(3, { ok: true });
    expect(writtenMessages(fakeChild)).toContainEqual({
      jsonrpc: '2.0',
      id: 3,
      result: { ok: true },
    });
  });

  it('respondError() writes a JSON-RPC error line for the given id', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    const transport = new CodexTransport();
    transport.respondError(4, { code: -32602, message: 'bad' });
    expect(writtenMessages(fakeChild)).toContainEqual({
      jsonrpc: '2.0',
      id: 4,
      error: { code: -32602, message: 'bad' },
    });
  });

  it('ignores a non-JSON stdout line instead of throwing', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    new CodexTransport();
    fakeChild.stdout.write('not json at all\n');
    await tick();
    // No throw reaching the test is the assertion; nothing else to check.
  });

  it('ignores a blank stdout line', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    new CodexTransport();
    fakeChild.stdout.write('   \n');
    await tick();
    // No throw reaching the test is the assertion; nothing else to check.
  });

  it('drops a response whose id matches no pending request', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    new CodexTransport();
    // No throw and no pending call to (mis)resolve — this exercises the
    // "unmatched response" branch rather than asserting a return value.
    sendLine(fakeChild, { jsonrpc: '2.0', id: 999, result: 'nobody asked' });
    await tick();
  });

  it('rejects every pending request when the process exits', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    const transport = new CodexTransport();
    const pending = transport.request('thread/start', {});
    fakeChild.emit('exit', 1, null);
    await expect(pending).rejects.toMatchObject({ code: -32000 });
  });

  it('names the spawn error in the rejection reason when the process could not start', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    const transport = new CodexTransport();
    fakeChild.emit('error', new Error('ENOENT: codex not found'));
    const pending = transport.request('thread/start', {});
    fakeChild.emit('exit', 1, null);
    await expect(pending).rejects.toMatchObject({ message: 'ENOENT: codex not found' });
  });

  it('rejects a request made after the process has already exited', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    const transport = new CodexTransport();
    fakeChild.emit('exit', 1, null);
    await expect(transport.request('thread/start', {})).rejects.toThrow(/connection closed/);
  });

  it('close() kills the child process and is idempotent', async () => {
    const { CodexTransport } = await import('../../src/backends/transport.js');
    const transport = new CodexTransport();
    transport.close();
    transport.close();
    expect(fakeChild.kill).toHaveBeenCalledTimes(1);
  });
});
