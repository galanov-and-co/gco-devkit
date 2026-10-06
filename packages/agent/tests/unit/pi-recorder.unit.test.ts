// Pi's live recorder (D3) over the replay server: what it writes for a whole stream, a stream the adapter cut, a
// refused connection and an error status, and the order it keeps between a run's concurrent requests.
import { afterEach, describe, expect, it } from 'vitest';

import { createPiHarness } from '../../src/harnesses/pi/adapter.server.js';
import { piServer, type PiFrame, type PiReplay } from '../contract/replay/pi-server.js';
import { answering, openPi, reading, refusing, specOf, streaming } from '../fake/pi-mock.js';
import { piRecorderOn, RECORDED_KEY } from '../live/pi-recorder.js';

const BASE = 'https://fal.run/openrouter/router/openai/v1';

let replay: PiReplay | undefined;
const serve = (frames: PiFrame[]): PiReplay => (replay = piServer({ name: 'recorder', frames }));
afterEach(async () => {
  await replay?.close();
  replay = undefined;
});

const post = (fetchImpl: typeof fetch, user: string) =>
  fetchImpl(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      authorization: 'Key the-live-key',
      'content-type': 'application/json',
      'x-session-id': 'a-session',
      'user-agent': 'a-machine',
    },
    body: JSON.stringify({ messages: [{ role: 'user', content: user }] }),
  });

const responseOf = (frame: PiFrame | undefined): object | undefined =>
  frame !== undefined && 'response' in frame ? frame.response : undefined;

const thrown: PiFrame = {
  request: answering('hi', '').request,
  throw: { message: 'fetch failed', code: 'ECONNREFUSED' },
};

describe('Pi’s live recorder', () => {
  it('a stream the adapter read to its last event is recorded whole, though the reader stops there', async () => {
    const source = answering('hi', 'hello');
    const recorder = piRecorderOn(serve([source]).fetch);
    const harness = createPiHarness({ open: openPi, fetch: recorder.fetch })({ runId: 'r1' });
    const read = reading(harness.start(specOf(), 'hi'));
    await read.next('turnEnd');
    read.session.kill();
    await read.ended;
    await read.session.close();
    await harness.end?.();
    const frames = recorder.frames();
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ response: { status: 200, body: source.response.body } });
    expect(responseOf(frames[0])).not.toHaveProperty('complete');
    expect(responseOf(frames[0])).not.toHaveProperty('after');
  });

  it('a stream the adapter cut is recorded with the bytes it got and complete: false', async () => {
    const source = streaming('hi', 'one two');
    const recorder = piRecorderOn(serve([source]).fetch);
    const harness = createPiHarness({ open: openPi, fetch: recorder.fetch })({ runId: 'r1' });
    const read = reading(harness.start(specOf(), 'hi'));
    await read.next('text');
    read.session.interrupt();
    await read.ended;
    await read.session.close();
    await harness.end?.();
    expect(recorder.frames()).toMatchObject([
      { response: { status: 200, body: source.response.body, complete: false } },
    ]);
  });

  it('keeps the request’s path, body and the headers a replay needs, and never its Authorization', async () => {
    const recorder = piRecorderOn(serve([answering('hi', 'x')]).fetch);
    await (await post(recorder.fetch, 'hi')).text();
    const [frame] = recorder.frames();
    expect(frame!.request).toEqual({
      method: 'POST',
      path: '/chat/completions',
      headers: { 'content-type': 'application/json', 'x-session-id': 'a-session' },
      body: { messages: [{ role: 'user', content: 'hi' }] },
    });
    expect(JSON.stringify(recorder.frames())).not.toContain('the-live-key');
    expect(JSON.stringify(recorder.frames())).not.toContain(RECORDED_KEY);
  });

  it('a refused connection is a throw frame with fetch’s message and its cause’s code', async () => {
    const recorder = piRecorderOn(serve([thrown]).fetch);
    await expect(post(recorder.fetch, 'hi')).rejects.toThrow('fetch failed');
    expect(recorder.frames()).toMatchObject([
      { throw: { message: 'fetch failed', code: 'ECONNREFUSED' } },
    ]);
  });

  it('an error status is recorded whole with its body', async () => {
    const source = refusing('hi', 503);
    const recorder = piRecorderOn(serve([source]).fetch);
    const response = await post(recorder.fetch, 'hi');
    expect(response.status).toBe(503);
    await response.text();
    expect(recorder.frames()).toMatchObject([
      { response: { status: 503, body: source.response.body } },
    ]);
    expect(responseOf(recorder.frames()[0])).not.toHaveProperty('complete');
  });

  it('a response that ended after a later request was sent records how many were out by then', async () => {
    const first = answering('a', 'one');
    const held: PiFrame = { ...first, response: { ...first.response, after: 2 } };
    const recorder = piRecorderOn(serve([held, answering('b', 'two')]).fetch);
    const a = await post(recorder.fetch, 'a');
    const reading = a.text();
    // The first response's finish is held by the server until the second request arrives.
    await (await post(recorder.fetch, 'b')).text();
    await reading;
    const [one, two] = recorder.frames();
    expect(responseOf(one)).toMatchObject({ after: 2 });
    expect(responseOf(two)).not.toHaveProperty('after');
  });

  it('reset() starts a new recording, and redirect() sends the chosen requests elsewhere', async () => {
    const server = serve([answering('hi', 'x'), answering('hi', 'y')]);
    const recorder = piRecorderOn(server.fetch);
    await (await post(recorder.fetch, 'hi')).text();
    recorder.reset();
    expect(recorder.frames()).toEqual([]);
    let seen = 0;
    recorder.watchOutput(() => (seen += 1));
    recorder.redirect((n) => n === 1, 'https://elsewhere.invalid/v1');
    await (await post(recorder.fetch, 'hi')).text();
    expect(seen).toBe(1);
    expect(recorder.frames()).toHaveLength(1);
  });
});
