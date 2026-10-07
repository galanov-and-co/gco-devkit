// The Pi replay server's own guarantees (step 11, D29 S5): a throw frame is a real refused connection, a response
// frame is played to the next request of its conversation, and a spent recording fails the request by name.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { closedPort, conversationOf, piServer, type PiFrame, type PiReplay } from './pi-server.js';

const BASE = 'https://fal.run/openrouter/router/openai/v1';

const body = (user: string, extra: object[] = []) => ({
  model: 'm',
  messages: [{ role: 'system', content: 's' }, { role: 'user', content: user }, ...extra],
});

const request = (user: string): PiFrame['request'] => ({
  method: 'POST',
  path: '/chat/completions',
  headers: {},
  body: body(user),
});

const thrown = (user = 'hi'): PiFrame => ({
  request: request(user),
  throw: { message: 'fetch failed', code: 'ECONNREFUSED' },
});

const answered = (text: string, user = 'hi', complete?: boolean): PiFrame => ({
  request: request(user),
  response: {
    status: 200,
    body: `data: ${text}\n\n`,
    ...(complete === undefined ? {} : { complete }),
  },
});

const post = (replay: PiReplay, user = 'hi', init: RequestInit = {}) =>
  replay.fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { authorization: 'Key the-key', 'content-type': 'application/json' },
    body: JSON.stringify(body(user)),
    ...init,
  });

/** The `cause.code` of a rejected fetch. */
async function codeOf(promise: Promise<Response>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return ((error as Error).cause as { code?: unknown } | undefined)?.code;
  }
  return 'resolved';
}

let replay: PiReplay | undefined;
const serve = (frames: PiFrame[], name = 'a-case'): PiReplay =>
  (replay = piServer({ name, frames }));

afterEach(async () => {
  vi.restoreAllMocks();
  await replay?.close();
  replay = undefined;
});

describe('the Pi replay server', () => {
  it('[throw, response]: the first request is refused at the connection, the second gets the response', async () => {
    const server = serve([thrown(), answered('one')]);
    expect(await codeOf(post(server))).toBe('ECONNREFUSED');
    const response = await post(server);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(await response.text()).toBe('data: one\n\n');
    expect(server.requests).toHaveLength(1);
    expect(server.unplayed()).toBe(0);
  });

  it('[throw, throw, throw, throw]: four refused connections, and nothing served', async () => {
    const server = serve([thrown(), thrown(), thrown(), thrown()]);
    for (let i = 0; i < 4; i++) expect(await codeOf(post(server))).toBe('ECONNREFUSED');
    expect(server.requests).toEqual([]);
    expect(server.unplayed()).toBe(0);
  });

  it('a spent recording fails the next request, naming the recording', async () => {
    const server = serve([answered('one')], 'spent-case');
    await (await post(server)).text();
    await expect(post(server)).rejects.toThrow(
      'recording spent-case has no frame left for a request to /chat/completions',
    );
    expect(server.requests).toHaveLength(1);
  });

  it('logs each request’s method, path, headers and body, without its own routing header', async () => {
    const server = serve([answered('one')]);
    await (await post(server)).text();
    expect(server.requests).toHaveLength(1);
    const [seen] = server.requests;
    expect(seen).toMatchObject({ method: 'POST', path: '/chat/completions', body: body('hi') });
    expect(seen!.headers['authorization']).toBe('Key the-key');
    expect(Object.keys(seen!.headers).filter((name) => name.startsWith('x-pi-replay'))).toEqual([]);
  });

  it('plays a conversation’s frames in order, whatever order the conversations’ requests arrive in', async () => {
    const server = serve([
      answered('a1', 'a'),
      answered('b1', 'b'),
      answered('a2', 'a'),
      answered('b2', 'b'),
    ]);
    const texts: string[] = [];
    for (const user of ['b', 'b', 'a', 'a']) texts.push(await (await post(server, user)).text());
    expect(texts).toEqual(['data: b1\n\n', 'data: b2\n\n', 'data: a1\n\n', 'data: a2\n\n']);
    expect(server.played).toEqual([1, 3, 0, 2]);
  });

  it('a request of a conversation the recording does not hold is refused by name', async () => {
    const server = serve([answered('a1', 'a')], 'one-conversation');
    await expect(post(server, 'other')).rejects.toThrow(
      'recording one-conversation has no frame left',
    );
    expect(server.unplayed()).toBe(1);
  });

  it('a non-200 frame is played with its status and body', async () => {
    const server = serve([
      { request: request('hi'), response: { status: 401, body: '{"detail":"no"}' } },
    ]);
    const response = await post(server);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ detail: 'no' });
  });

  it('a response recorded cut is played and held open until the client aborts', async () => {
    const server = serve([answered('partial', 'hi', false)]);
    const abort = new AbortController();
    const response = await post(server, 'hi', { signal: abort.signal });
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe('data: partial\n\n');
    const rest = reader.read();
    abort.abort();
    await expect(rest).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('a response that ended after a later request was sent keeps its end until that request arrives', async () => {
    const END = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    const first: PiFrame = {
      request: request('a'),
      response: { status: 200, body: `data: one\n\n${END}`, after: 2 },
    };
    const server = serve([first, answered('two', 'b')]);
    const response = await post(server, 'a');
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';
    let ended = false;
    const reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        seen += decoder.decode(value, { stream: true });
      }
      ended = true;
    })();
    // The recorded bytes before the finish are played at once; the finish waits.
    while (seen === '') await new Promise((resolve) => setImmediate(resolve));
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(seen).toBe('data: one\n\n');
    expect(ended).toBe(false);
    expect(await (await post(server, 'b')).text()).toBe('data: two\n\n');
    await reading;
    expect(seen).toBe(`data: one\n\n${END}`);
  });

  it('a recording played in part never waits for a request it does not hold', async () => {
    const only: PiFrame = {
      request: request('a'),
      response: { status: 200, body: 'data: {"finish_reason":"stop"}\n\n', after: 5 },
    };
    const server = serve([only]);
    expect(await (await post(server, 'a')).text()).toBe('data: {"finish_reason":"stop"}\n\n');
  });

  it('hands the platform’s fetch the caller’s own signal, from the init or from a Request, and none when none was passed', async () => {
    const server = serve([answered('one'), answered('two'), answered('three')]);
    const platform = vi.spyOn(globalThis, 'fetch');
    const handed = () => platform.mock.calls.at(-1)![1];
    const fromInit = new AbortController();
    await (await post(server, 'hi', { signal: fromInit.signal })).text();
    // The same object: a signal of a Request the double built stops following the caller's once that Request is
    // collected.
    expect(handed()?.signal).toBe(fromInit.signal);
    const fromRequest = new Request(`${BASE}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify(body('hi')),
      signal: new AbortController().signal,
    });
    await (await server.fetch(fromRequest)).text();
    expect(handed()?.signal).toBe(fromRequest.signal);
    await (await post(server)).text();
    expect(handed()).not.toHaveProperty('signal');
  });

  it('names a conversation by its first user message', () => {
    expect(conversationOf(body('a', [{ role: 'user', content: 'later' }]))).toBe(
      conversationOf(body('a')),
    );
    expect(conversationOf(body('a'))).not.toBe(conversationOf(body('b')));
    expect(conversationOf({})).toBe('null');
  });

  it('closedPort gives a port that refuses a connection, one no listen(0) can be handed', async () => {
    const port = await closedPort();
    expect(await codeOf(fetch(`http://127.0.0.1:${String(port)}/`))).toBe('ECONNREFUSED');
    // Below the well-known boundary: the OS hands `listen(0)` a port from its ephemeral range, far above it.
    expect(port).toBeLessThan(1024);
  });
});
