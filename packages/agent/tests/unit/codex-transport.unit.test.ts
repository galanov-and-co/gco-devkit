// The Codex transport (phase-4-codex.md steps 5 and 6): JSON-RPC over the app-server's stdio, its environment
// (D15, D29), the subscription flag at spawn, and a pending call rejected on a spawn error or an exit. Then the
// `turn/start` and `turn/steer` frames the adapter sends over it (steps 10 and 11; D4, D12).
import type { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CODEX_ARGS,
  RpcFailure,
  stdioTransport,
  type CodexTransport,
} from '../../src/harnesses/codex/transport.js';
import { fakeChild, fakeSpawn } from '../fake/codex-child.js';
import { flush, HANG, HAPPY, THREAD, TURN } from '../fake/codex-server.js';
import { codexSpec, completed, onThread, startCodex, type Started } from '../fake/codex-session.js';

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const saved = process.env['CODEX_HOME'];
afterEach(() => {
  if (saved === undefined) delete process.env['CODEX_HOME'];
  else process.env['CODEX_HOME'] = saved;
});

describe('the Codex transport', () => {
  it('rejects a pending call within 1 s naming ENOENT when the binary cannot be spawned, and reports the exit once', async () => {
    const transport = stdioTransport({ binary: () => '/nonexistent/codex' })({});
    const exits: unknown[] = [];
    transport.onExit((exit) => exits.push(exit));
    const started = Date.now();
    await expect(transport.request('initialize', {})).rejects.toThrow(/ENOENT/);
    expect(Date.now() - started).toBeLessThan(1000);
    await tick();
    expect(exits).toHaveLength(1);
    expect(transport.exited).toBe(true);
    await expect(transport.request('account/read', {})).rejects.toThrow(/exited|ENOENT/);
  });

  it('rejects a call pending when the process exits mid-call, naming the signal', async () => {
    const child = fakeChild();
    const transport = stdioTransport({ spawn: fakeSpawn(child) })({});
    const exits: unknown[] = [];
    transport.onExit((exit) => exits.push(exit));
    const pending = transport.request('turn/start', { threadId: 't' });
    await tick();
    child.exitWith(null, 'SIGKILL');
    await expect(pending).rejects.toThrow(/SIGKILL/);
    expect(exits).toEqual([{ code: null, signal: 'SIGKILL' }]);
  });

  it('sends a request as one JSON line and resolves with its answer; an error answer rejects with its code', async () => {
    const child = fakeChild();
    const transport = stdioTransport({ spawn: fakeSpawn(child) })({});
    const answer = transport.request('model/list', { includeHidden: true });
    await tick();
    expect(child.written).toEqual([
      { id: 1, method: 'model/list', params: { includeHidden: true } },
    ]);
    child.reply({ id: 1, result: { data: [], nextCursor: null } });
    await expect(answer).resolves.toEqual({ data: [], nextCursor: null });
    const refused = transport.request('turn/steer', {});
    await tick();
    child.reply({ id: 2, error: { code: -32600, message: 'no active turn to steer' } });
    const error = await refused.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RpcFailure);
    expect(error).toMatchObject({ code: -32600, message: 'no active turn to steer' });
  });

  it('answers a server request through its handler, and an RpcFailure as an error answer', async () => {
    const child = fakeChild();
    const transport = stdioTransport({ spawn: fakeSpawn(child) })({});
    transport.onRequest((method, params) => {
      if (method === 'currentTime/read') return Promise.resolve({ currentTimeAt: 7, params });
      return Promise.reject(new RpcFailure(-32003, `not ${method}`));
    });
    child.reply({ id: 'a', method: 'currentTime/read', params: { x: 1 } });
    child.reply({ id: 'b', method: 'attestation/generate', params: {} });
    await tick();
    await tick();
    expect(child.written).toEqual([
      { id: 'a', result: { currentTimeAt: 7, params: { x: 1 } } },
      { id: 'b', error: { code: -32003, message: 'not attestation/generate' } },
    ]);
  });

  it('answers a handler that throws another error with -32603', async () => {
    const child = fakeChild();
    const transport = stdioTransport({ spawn: fakeSpawn(child) })({});
    transport.onRequest(() => Promise.reject(new Error('boom')));
    child.reply({ id: 3, method: 'item/tool/call', params: {} });
    await tick();
    await tick();
    expect(child.written).toEqual([{ id: 3, error: { code: -32603, message: 'boom' } }]);
  });

  it('delivers notifications, sends one, and reports every frame in both directions', async () => {
    const child = fakeChild();
    const transport = stdioTransport({ spawn: fakeSpawn(child) })({});
    const notes: unknown[] = [];
    const frames: unknown[] = [];
    transport.onNotification((method, params) => notes.push({ method, params }));
    transport.onFrame((frame) => frames.push(frame));
    transport.notify('initialized');
    child.reply({ method: 'turn/started', params: { turn: { id: 'u' } } });
    child.raw('not json\n\n');
    await tick();
    expect(notes).toEqual([{ method: 'turn/started', params: { turn: { id: 'u' } } }]);
    expect(child.written).toEqual([{ method: 'initialized' }]);
    expect(frames).toEqual([
      { direction: 'sent', message: { method: 'initialized' } },
      { direction: 'received', message: { method: 'turn/started', params: { turn: { id: 'u' } } } },
    ]);
  });

  it('keeps an error answer’s data, and ignores answers to no pending call', async () => {
    const child = fakeChild();
    const transport = stdioTransport({ spawn: fakeSpawn(child) })({});
    const refused = transport.request('turn/steer', {});
    await tick();
    child.reply({ id: 'x', result: {} });
    child.reply({ id: 99, result: {} });
    child.reply({ id: 1, error: { code: -32600, message: 'no', data: { turnId: 't' } } });
    const error = await refused.catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: -32600, data: { turnId: 't' } });
  });

  it('answers a request with no handler -32601, a non-Error throw -32603, and nothing once exited', async () => {
    const child = fakeChild();
    const transport = stdioTransport({ spawn: fakeSpawn(child) })({});
    child.reply({ id: 1, method: 'currentTime/read', params: {} });
    await tick();
    await tick();
    let release: (value: unknown) => void = () => undefined;
    transport.onRequest(
      (method) =>
        method === 'late'
          ? new Promise((resolve) => {
              release = resolve;
            })
          : Promise.reject('plain'), // eslint-disable-line @typescript-eslint/prefer-promise-reject-errors
    );
    child.reply({ id: 2, method: 'item/tool/call', params: {} });
    child.reply({ id: 3, method: 'late', params: {} });
    await tick();
    await tick();
    expect(child.written).toEqual([
      { id: 1, error: { code: -32601, message: 'no handler for currentTime/read' } },
      { id: 2, error: { code: -32603, message: 'plain' } },
    ]);
    child.exitWith(0, null);
    await tick();
    release({});
    await tick();
    expect(child.written).toHaveLength(2);
    transport.notify('after');
    await tick();
    expect(child.written).toHaveLength(2);
  });

  it('reports an exit at once when stdout has already ended, delivering its last lines first', async () => {
    const child = fakeChild();
    const transport = stdioTransport({ spawn: fakeSpawn(child) })({});
    const answer = transport.request('model/list', {});
    await tick();
    child.reply({ id: 1, result: { data: [] } });
    (child.stdout as PassThrough).end();
    await tick();
    await tick();
    child.emit('exit', 0, null);
    expect(transport.exited).toBe(true);
    await expect(answer).resolves.toEqual({ data: [] });
  });

  it('reports an exit whose stdout never ends after the drain window', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const child = fakeChild();
      const transport = stdioTransport({ spawn: fakeSpawn(child) })({});
      const pending = transport.request('turn/start', {});
      child.emit('exit', null, 'SIGKILL');
      expect(transport.exited).toBe(false);
      vi.advanceTimersByTime(1000);
      expect(transport.exited).toBe(true);
      await expect(pending).rejects.toThrow(/SIGKILL/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores an error on stdin, as when the process has gone', () => {
    const child = fakeChild();
    stdioTransport({ spawn: fakeSpawn(child) })({});
    expect(() => child.stdin.emit('error', new Error('EPIPE'))).not.toThrow();
  });

  it('exposes the spawned child’s pid', () => {
    const child = fakeChild(9137);
    const transport: CodexTransport = stdioTransport({ spawn: fakeSpawn(child) })({});
    expect(transport.pid).toBe(child.pid);
    expect(transport.pid).toBe(9137);
  });

  it('spawns `app-server` with the fixed `-c` pairs: the ChatGPT login, plugins and shell snapshot off (D15, D29)', () => {
    const spawn = fakeSpawn(fakeChild());
    stdioTransport({ spawn, binary: () => '/abs/codex' })({});
    expect(spawn.calls[0]!.args).toEqual([
      'app-server',
      '-c',
      'forced_login_method="chatgpt"',
      '-c',
      'features.plugins=false',
      '-c',
      'features.shell_snapshot=false',
    ]);
    expect(CODEX_ARGS).toContain('forced_login_method="chatgpt"');
  });

  it('turns off every fixed feature for every process, each value after a `-c`, whatever the session asks (D29)', () => {
    const spawn = fakeSpawn(fakeChild(), fakeChild());
    const factory = stdioTransport({ spawn, binary: () => '/abs/codex' });
    factory({});
    factory({ childEnv: { CODEX_HOME: '/b' } });
    for (const call of spawn.calls) {
      const features = call.args.filter((arg) => arg.startsWith('features.'));
      expect(features).toEqual(['features.plugins=false', 'features.shell_snapshot=false']);
      for (const feature of features) expect(call.args[call.args.indexOf(feature) - 1]).toBe('-c');
    }
  });

  it('gives the child the allowlist plus CODEX_HOME, a session’s childEnv entry winning, and no credential (D15, D29)', () => {
    process.env['CODEX_HOME'] = '/a';
    const spawn = fakeSpawn(fakeChild(), fakeChild());
    const factory = stdioTransport({ spawn, binary: () => '/abs/codex' });
    factory({ childEnv: { CODEX_HOME: '/b', OPENAI_API_KEY: 'x' } });
    factory({});
    expect(spawn.calls[0]!.env['CODEX_HOME']).toBe('/b');
    expect(spawn.calls[0]!.env).not.toHaveProperty('OPENAI_API_KEY');
    expect(spawn.calls[1]!.env['CODEX_HOME']).toBe('/a');
    expect(spawn.calls[1]!.env['PATH']).toBe(process.env['PATH']);
  });

  it('ends stdin on endInput() and sends SIGKILL on kill()', async () => {
    const child = fakeChild();
    const transport = stdioTransport({ spawn: fakeSpawn(child) })({});
    transport.endInput();
    await tick();
    expect(child.stdinEnded).toBe(true);
    transport.kill();
    await tick();
    expect(child.signals).toEqual(['SIGKILL']);
    expect(transport.exited).toBe(true);
    transport.notify('ignored');
    transport.kill();
    expect(child.signals).toEqual(['SIGKILL']);
  });
});

const schema = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const text = (value: string) => [{ type: 'text', text: value, text_elements: [] }];

type Server = ReturnType<Started['server']>;
const userItem = (server: Server, clientId: string, id = `u-${clientId}`) =>
  server.emit(
    'item/started',
    onThread({ item: { type: 'userMessage', id, content: [], clientId } }),
  );
const agentItem = (server: Server, id: string) =>
  server.emit(
    'item/completed',
    onThread({ item: { type: 'agentMessage', id, text: 'ok', phase: null } }),
  );
const steerIds = (server: Server): string[] =>
  server.paramsOf('turn/steer').map((params) => params['clientUserMessageId'] as string);

describe('every turn/start of a session with output carries its outputSchema (D12)', () => {
  it('the first, the wake’s, the steer re-send’s and the one after thread/resume', async () => {
    const started = startCodex(codexSpec({ output: schema }));
    await flush(5);
    const server = started.server();
    expect(await started.session.message('more')).toBe(true);
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    // The unanswered steer was re-sent; that turn ends, and the wake starts another.
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    started.session.turn('wake');
    await flush(3);
    const resumed = started.again(codexSpec({ output: schema, resumeId: THREAD }), 'resume');
    await flush(5);
    const starts = [...server.paramsOf('turn/start'), ...resumed.server().paramsOf('turn/start')];
    expect(starts.map((params) => params['input'])).toEqual([
      text('hi'),
      text('more'),
      text('wake'),
      text('resume'),
    ]);
    for (const params of starts) expect(params['outputSchema']).toEqual(schema);
  });

  it('without output no turn/start carries one', async () => {
    const started = startCodex();
    await flush(5);
    expect(await started.session.message('more')).toBe(true);
    started.server().emit('turn/completed', completed('completed'));
    await flush(3);
    started.server().emit('turn/completed', completed('completed'));
    await flush(3);
    started.session.turn('wake');
    await flush(3);
    const starts = started.server().paramsOf('turn/start');
    expect(starts).toHaveLength(3);
    for (const params of starts) expect(params).not.toHaveProperty('outputSchema');
  });
});

describe('turn/steer and the message ids (D4)', () => {
  it('start sends thread/start then turn/start with the input; with resumeId, thread/resume instead', async () => {
    const fresh = startCodex(codexSpec(), 'first');
    await flush(5);
    expect(fresh.server().methods().slice(-2)).toEqual(['thread/start', 'turn/start']);
    expect(fresh.server().paramsOf('turn/start')[0]).toMatchObject({
      threadId: THREAD,
      input: text('first'),
    });
    const resumed = startCodex(codexSpec({ resumeId: THREAD }), 'again');
    await flush(5);
    expect(resumed.server().methods().slice(-2)).toEqual(['thread/resume', 'turn/start']);
    expect(resumed.server().methods()).not.toContain('thread/start');
  });

  it('a steer carries the turn id from TurnStartResponse when it arrives before turn/started', async () => {
    const started = startCodex();
    await flush(5);
    expect(await started.session.message('more')).toBe(true);
    expect(started.server().paramsOf('turn/steer')[0]).toMatchObject({
      threadId: THREAD,
      expectedTurnId: TURN,
      input: text('more'),
    });
  });

  it('a steer carries the turn id from turn/started when that arrives first', async () => {
    const started = startCodex(codexSpec(), 'hi', { script: { ...HAPPY, 'turn/start': HANG } });
    await flush(5);
    const accepted = started.session.message('more');
    await flush(3);
    expect(started.server().paramsOf('turn/steer')).toEqual([]);
    started
      .server()
      .emit(
        'turn/started',
        onThread({ turn: { id: 'turn-from-note', status: 'inProgress', items: [] } }),
      );
    expect(await accepted).toBe(true);
    expect(started.server().paramsOf('turn/steer')[0]?.['expectedTurnId']).toBe('turn-from-note');
  });

  it('every turn/start and turn/steer carries its own clientUserMessageId', async () => {
    const started = startCodex();
    await flush(5);
    const server = started.server();
    expect(await started.session.message('one')).toBe(true);
    expect(await started.session.message('two')).toBe(true);
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    const ids = [
      ...server.paramsOf('turn/start').map((params) => params['clientUserMessageId'] as string),
      ...steerIds(server),
    ];
    expect(ids).toHaveLength(4);
    for (const id of ids) expect(id).toMatch(UUID);
    expect(new Set(ids).size).toBe(3);
    // The re-send carries the first unanswered steer's own id.
    expect(server.paramsOf('turn/start')[1]?.['clientUserMessageId']).toBe(steerIds(server)[0]);
  });

  it.each([
    ['-32600 with no active turn', new RpcFailure(-32600, 'no active turn to steer')],
    [
      'a turn-id mismatch',
      new RpcFailure(-32600, 'expected turn id does not match the active turn'),
    ],
    ['activeTurnNotSteerable', new RpcFailure(-32600, 'activeTurnNotSteerable')],
  ])('%s is reported not accepted', async (_, failure) => {
    const started = startCodex(codexSpec(), 'hi', { script: { ...HAPPY, 'turn/steer': failure } });
    await flush(5);
    expect(await started.session.message('more')).toBe(false);
    started.server().emit('turn/completed', completed('completed'));
    await flush(3);
    expect(started.server().paramsOf('turn/start')).toHaveLength(1);
    expect(started.events.at(-1)).toMatchObject({ type: 'turnEnd', continues: false });
  });

  it('after turn/completed a message sends no steer and is not accepted; turn() starts a turn that accepts one', async () => {
    const started = startCodex();
    await flush(5);
    const server = started.server();
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    expect(await started.session.message('late')).toBe(false);
    expect(server.methods()).not.toContain('turn/steer');
    started.session.turn('wake');
    await flush(3);
    expect(server.paramsOf('turn/start').map((params) => params['input'])).toEqual([
      text('hi'),
      text('wake'),
    ]);
    expect(await started.session.message('mid')).toBe(true);
    expect(server.paramsOf('turn/steer')).toHaveLength(1);
  });

  it('turn() mid-turn sends nothing', async () => {
    const started = startCodex();
    await flush(5);
    started.session.turn('early');
    await flush(3);
    expect(started.server().paramsOf('turn/start')).toHaveLength(1);
  });
});

describe('the unanswered-steer re-send at a completed turn (D4)', () => {
  async function steered(steers: readonly string[]) {
    const started = startCodex();
    await flush(5);
    for (const steer of steers) expect(await started.session.message(steer)).toBe(true);
    return { started, server: started.server(), ids: steerIds(started.server()) };
  }
  const ends = (started: Started) => started.events.filter((event) => event.type === 'turnEnd');

  it('a steer whose userMessage item comes last re-sends it as the next turn', async () => {
    const { started, server, ids } = await steered(['more']);
    agentItem(server, 'a1');
    userItem(server, ids[0]!);
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    expect(ends(started)).toEqual([expect.objectContaining({ continues: true })]);
    expect(server.paramsOf('turn/start')).toHaveLength(2);
    expect(server.paramsOf('turn/start')[1]).toMatchObject({
      input: text('more'),
      clientUserMessageId: ids[0],
    });
  });

  it('a steer with no userMessage item re-sends it as the next turn', async () => {
    const { started, server } = await steered(['more']);
    agentItem(server, 'a1');
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    expect(ends(started)).toEqual([expect.objectContaining({ continues: true })]);
    expect(server.paramsOf('turn/start')[1]).toMatchObject({ input: text('more') });
  });

  it('a steer followed by an agent item is answered: no re-send', async () => {
    const { started, server, ids } = await steered(['more']);
    userItem(server, ids[0]!);
    agentItem(server, 'a1');
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    expect(ends(started)).toEqual([expect.objectContaining({ continues: false })]);
    expect(server.paramsOf('turn/start')).toHaveLength(1);
  });

  it('an item that is not output does not answer a steer', async () => {
    const { started, server, ids } = await steered(['more']);
    userItem(server, ids[0]!);
    server.emit(
      'item/started',
      onThread({ item: { type: 'reasoning', id: 'r1', summary: [], content: [] } }),
    );
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    expect(ends(started)).toEqual([expect.objectContaining({ continues: true })]);
  });

  it('two steers, only the second unanswered: exactly one re-send, with the second’s input and id', async () => {
    const { started, server, ids } = await steered(['one', 'two']);
    userItem(server, ids[0]!);
    agentItem(server, 'a1');
    userItem(server, ids[1]!);
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    expect(ends(started)).toEqual([expect.objectContaining({ continues: true })]);
    expect(server.paramsOf('turn/start')).toHaveLength(2);
    expect(server.paramsOf('turn/start')[1]).toMatchObject({
      input: text('two'),
      clientUserMessageId: ids[1],
    });
    // The re-sent turn answers it.
    server.emit('turn/completed', completed('completed'));
    await flush(3);
    expect(ends(started).map((end) => (end as { continues: boolean }).continues)).toEqual([
      true,
      false,
    ]);
    expect(server.paramsOf('turn/start')).toHaveLength(2);
  });

  it.each([
    ['interrupted', null],
    [
      'failed',
      { message: 'x', codexErrorInfo: 'badRequest', additionalDetails: null, misalignment: null },
    ],
  ] as const)('an %s turn with an unanswered steer re-sends nothing', async (status, error) => {
    const { started, server } = await steered(['more']);
    server.emit('turn/completed', completed(status, error));
    await flush(3);
    expect(server.paramsOf('turn/start')).toHaveLength(1);
    expect(ends(started)).toEqual([]);
    expect(started.events.at(-1)?.type).toBe('error');
  });
});
