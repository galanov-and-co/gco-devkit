// The contract suite on Pi's recordings (D3): the replay server plays each case's recorded fal responses to the
// real adapter on the real `pi-durable`, and a throw frame's request fails at a closed port. A case on
// `by-design/pi.ts` replays its frame: a docs frame, or for `output-invalid` a live capture. Beside the suite: the replay request log, the replayed connection
// failures (D29 S5), and an abort mid-stream.
import { Harness } from '@earendil-works/pi-durable';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import type { HarnessEvent, SessionSpec } from '../../../agent/src/contracts.js';
import { RETRIES } from '../../../agent/src/declarations/defaults.js';
import { pi } from '../../../agent/src/declarations/pi.js';
import { fal } from '../../../agent/src/providers/fal/provider.js';
import { RECORDINGS_DIR } from '../../../agent/tests/contract/record.js';
import {
  observedTools,
  piServer,
  type PiFrame,
  type PiReplay,
} from '../../../agent/tests/contract/replay/pi-server.js';
import { contractSuite, type ContractAdapter } from '../../../agent/tests/contract/suite.js';
import { createPiHarness, type OpenHarness } from '../../src/adapter.server.js';
import { classifyError } from '../../src/errors.js';
import { byDesign } from './by-design/pi.js';

/** The key a recording names in place of the live one, passed here as the key (tests/live/pi-fetch.ts). */
const RECORDED_KEY = 'recorded-key';
const MODEL = 'openai/gpt-5-nano';
const DECOYS = ['FAL_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY'];

const open: OpenHarness = (storage, options, context) => Harness.open(storage, options, context);

interface Recording {
  readonly frames: readonly PiFrame[];
}

const fileOf = (name: string): string => join(RECORDINGS_DIR, 'pi', `${name}.json`);
const framesOf = (name: string): readonly PiFrame[] =>
  (JSON.parse(readFileSync(fileOf(name), 'utf8')) as Recording).frames;

/** The cases Pi's declaration refuses before any request: nothing was recorded, and nothing is played. */
const REFUSED = ['tooling-full', 'subscription-guard', 'steer-refused'];

/** The spec change a live trigger made that the adapter itself reads: the unknown model has no price (D17). */
const SPEC_OF: Readonly<Record<string, (spec: SessionSpec) => SessionSpec>> = {
  'error-invalid': (spec) => ({ ...spec, model: 'openai/does-not-exist-zz9' }),
};

/** The TCP servers this process is listening on. */
const listeners = (): number =>
  process.getActiveResourcesInfo().filter((resource) => resource === 'TCPServerWrap').length;
const LISTENING_BEFORE = listeners();

/**
 * Every header name a replayed request arrived with: the four the adapter forwards, the one fal's declaration fixes
 * for its endpoint, and what Node's `fetch` adds.
 */
const WIRE_HEADERS = [
  'accept',
  'accept-encoding',
  'accept-language',
  'authorization',
  'connection',
  'content-length',
  'content-type',
  'host',
  'sec-fetch-mode',
  'user-agent',
  'x-app-fal-disable-fallback',
  'x-session-id',
];

let current: PiReplay | undefined;
/** Every case's replay, so the request log check reads them all. */
const replays: { name: string; replay: PiReplay }[] = [];
/** The running case's replays: a case that builds its harness twice has two. */
const listening: PiReplay[] = [];

function replayOf(name: string, frames: readonly PiFrame[]): PiReplay {
  const replay = piServer({ name, frames });
  replays.push({ name, replay });
  listening.push(replay);
  return replay;
}

const adapter: ContractAdapter = {
  declaration: pi,
  model: MODEL,
  effort: 'low',
  auth: { provider: 'fal', apiKey: RECORDED_KEY },
  providers: [fal],
  harness: (caseName) => {
    const refused = REFUSED.includes(caseName);
    if (!refused && !existsSync(fileOf(caseName)))
      return { missing: `tests/contract/recordings/pi/${caseName}.json` };
    const replay = (current = replayOf(caseName, refused ? [] : framesOf(caseName)));
    const factory = createPiHarness({ open, fetch: replay.fetch });
    const edit = SPEC_OF[caseName];
    if (edit === undefined) return factory;
    return (context) => {
      const harness = factory(context);
      return {
        start: (spec, input) => harness.start(edit(spec), input),
        end: () => harness.end!(),
      };
    };
  },
  observedTools: () => observedTools((current?.requests ?? []).map((request) => ({ request }))),
};

for (const name of DECOYS) vi.stubEnv(name, `decoy-${name}`);

// A case's server stops listening when the case ends; its request log stays for the checks below.
afterEach(async () => {
  for (const replay of listening.splice(0)) await replay.close();
  current = undefined;
});

afterAll(() => {
  vi.unstubAllEnvs();
});

// `retry-transient` asks for the shell command `sleep 6`, which gives Claude's and Codex's live triggers a call to
// cut. Pi's trigger fails the first request instead, so the recorded retry runs the command to its end, and the
// replay runs it again on the real tool: six seconds of waiting, under a timeout that leaves a starved runner room.
contractSuite(adapter, 'replay', { byDesign, timeouts: { 'retry-transient': 60_000 } });

describe('the Pi replay’s request log (D15)', () => {
  it('no replay server is left listening once its case ended', async () => {
    expect(replays.length).toBeGreaterThan(20);
    // A closed server's handle is released one turn of the event loop after its close is confirmed.
    for (let turn = 0; turn < 2; turn++) await new Promise((resolve) => setImmediate(resolve));
    expect(listeners()).toBe(LISTENING_BEFORE);
  });

  it('every replayed request carried Authorization: Key <the passed key>, and no decoy value', () => {
    const requests = replays.flatMap(({ replay }) => replay.requests);
    expect(requests.length).toBeGreaterThan(20);
    const schemes = new Set(requests.map((request) => request.headers['authorization']));
    expect([...schemes]).toEqual([`Key ${RECORDED_KEY}`]);
    const sent = JSON.stringify(requests);
    for (const name of DECOYS) expect(sent).not.toContain(`decoy-${name}`);
    // What reached the server, the platform's `fetch` included: its own headers name the runtime (`node`) and
    // nothing of the host.
    const names = new Set(requests.flatMap((request) => Object.keys(request.headers)));
    expect([...names].sort()).toEqual(WIRE_HEADERS);
    for (const request of requests) expect(request.headers['user-agent']).toBe('node');
    // Pi's affinity header is there too: a conversation's own id.
    for (const request of requests)
      expect(request.headers['x-session-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('every replayed case played its whole recording', () => {
    const left = replays
      .map(({ name, replay }) => ({ name, unplayed: replay.unplayed(), played: replay.played }))
      .filter((entry) => entry.unplayed > 0);
    expect(left).toEqual([]);
  });
});

describe('Pi’s recorded connection failures (D29 S5)', () => {
  const spec = (over: Partial<SessionSpec> = {}): SessionSpec => ({
    model: MODEL,
    effort: 'low',
    access: { kind: 'apiKey', provider: 'fal', apiKey: RECORDED_KEY, endpoint: fal.text },
    tooling: 'none',
    builtin: null,
    tools: { specs: [], call: () => Promise.resolve({ ok: true, text: 'ok' }) },
    workspace: false,
    mcp: {},
    keepTranscript: false,
    ...over,
  });
  let replay: PiReplay | undefined;
  afterEach(async () => {
    await replay?.close();
    replay = undefined;
  });

  const throwsOf = (name: string) =>
    framesOf(name).filter(
      (frame): frame is Extract<PiFrame, { throw: unknown }> => 'throw' in frame,
    );

  it('error-transient holds four throw frames, and retry-transient one, then the retried request’s response', () => {
    const failed = { throw: { message: 'fetch failed', code: 'ECONNREFUSED' } };
    expect(framesOf('error-transient')).toMatchObject(Array(RETRIES + 1).fill(failed));
    const [first, ...rest] = framesOf('retry-transient');
    expect(first).toMatchObject(failed);
    expect(rest.length).toBeGreaterThan(0);
    for (const frame of rest) expect(frame).toMatchObject({ response: { status: 200 } });
  });

  it('each replayed error’s cause.code equals its frame’s code, and classifyError gives transient on what Pi surfaces', async () => {
    const frames = throwsOf('error-transient');
    expect(frames).toHaveLength(RETRIES + 1);
    replay = piServer({ name: 'error-transient', frames });
    for (const frame of frames) {
      let cause: { code?: unknown } | undefined;
      let message = '';
      try {
        await replay.fetch(`${fal.text.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(frame.request.body),
        });
      } catch (error) {
        message = (error as Error).message;
        cause = (error as Error).cause as { code?: unknown };
      }
      expect(cause?.code).toBe(frame.throw.code);
      expect(message).toBe(frame.throw.message);
      expect(classifyError(message).kind).toBe('transient');
    }
    expect(replay.requests).toEqual([]);
    // And through Pi itself: the string it surfaces for that failure classifies transient.
    const again = piServer({ name: 'error-transient', frames });
    try {
      const harness = createPiHarness({ open, fetch: again.fetch })({ runId: 'r1' });
      const first = (
        frames[0]!.request.body as { messages: { role: string; content: string }[] }
      ).messages.find((m) => m.role === 'user')!.content;
      const session = harness.start(spec(), first);
      const events: HarnessEvent[] = [];
      for await (const event of session.events) events.push(event);
      await session.close();
      await harness.end?.();
      const error = events.find((e) => e.type === 'error');
      expect(error).toMatchObject({ error: { kind: 'transient' } });
      expect(classifyError(error!.error.message).kind).toBe('transient');
    } finally {
      await again.close();
    }
  });

  // The replay never ends a response whose frame is `complete: false`, so the session can end only by the abort
  // cutting it: the order proves it, with no clock.
  it('an abort mid-stream ends the session on a response the server never ends, and no further request is sent', async () => {
    const held = framesOf('stop').map((frame) =>
      'response' in frame ? { ...frame, response: { ...frame.response, complete: false } } : frame,
    );
    replay = piServer({ name: 'stop', frames: held });
    const harness = createPiHarness({ open, fetch: replay.fetch })({ runId: 'r1' });
    const first = (
      held[0]!.request.body as { messages: { role: string; content: string }[] }
    ).messages.find((m) => m.role === 'user')!.content;
    const session = harness.start(spec(), first);
    let interrupted = false;
    const events: HarnessEvent[] = [];
    for await (const event of session.events) {
      events.push(event);
      if (event.type === 'text' && !interrupted) {
        interrupted = true;
        session.interrupt();
      }
    }
    expect(interrupted).toBe(true);
    await session.close();
    await harness.end?.();
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { kind: 'aborted' } });
    expect(replay.requests).toHaveLength(1);
  });
});
