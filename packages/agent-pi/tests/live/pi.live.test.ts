// Pi's live cases (phase-6-pi.md, QA table): the pinned Pi over fal's OpenRouter endpoint with the owner's fal key
// passed in code, decoys set. Every case is top-level, named `pi L<n> <what>`, and registered with
// `it.skipIf(!live)`. A word a case checks is a fresh nonce, absent from every prompt that does not deliver it.
// L2 is tests/live/pi-on-fal.live.test.ts, and L10 is in tests/live/cross-harness.live.test.ts.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import type { Run } from '../../../agent/src/agent.js';
import { RESTART_NOTE } from '../../../agent/src/continue.js';
import type {
  HarnessEvent,
  HarnessInput,
  HarnessSession,
  SessionSpec,
} from '../../../agent/src/contracts.js';
import { RETRY_NOTE } from '../../../agent/src/declarations/defaults.js';
import type { LogEvent, RunStreamEvent } from '../../../agent/src/events.js';
import { fal } from '../../../agent/src/providers/fal/provider.js';
import { builtin, defineTool, sessionTools, taskTools } from '../../../agent/src/tools/presets.js';
import { writeRecording } from '../../../agent/tests/contract/record.js';
import { closedPort } from '../../../agent/tests/contract/replay/pi-server.js';
import { live } from '../../../agent/tests/contract/suite.js';
import { falKey } from '../../../agent/tests/live/credentials.js';
import { nonce } from '../../../agent/tests/live/nonce.js';
import {
  chatsSince,
  piRecorder,
  toFal,
  toolCalls,
  type PiRecorder,
} from '../../../agent/tests/live/pi-fetch.js';
import { until } from '../../../agent/tests/live/processes.js';
import { liveTempDir } from '../../../agent/tests/live/residue.js';
import {
  CACHE_FIELDS,
  DECOYS,
  decoyOf,
  fetched,
  HOST_DECOYS,
  HOST_SETTINGS,
  hashOf,
  liveEventLogDir,
} from '../../../agent/tests/live/setup.js';
import { createPiHarness } from '../../src/adapter.server.js';
import { SENT_HEADERS } from '../../src/provider.js';
import {
  ANTHROPIC_MODEL,
  OPENAI_MODEL,
  openPi,
  PI_CATEGORY,
  PI_MODEL,
  piAgent,
  type PiCall,
} from './pi-agent.js';

const PIXEL = resolve(import.meta.dirname, '../../../agent/tests/fixtures/pixel.png');
/** A base URL on a port nothing listens on. */
const refused = `http://127.0.0.1:${String(await closedPort())}/v1`;

async function collect(run: Run): Promise<RunStreamEvent[]> {
  const events: RunStreamEvent[] = [];
  for await (const event of run) events.push(event);
  return events;
}

function done(events: readonly RunStreamEvent[]): Extract<RunStreamEvent, { type: 'done' }> {
  const last = events.at(-1);
  expect(last, JSON.stringify(last)).toMatchObject({ type: 'done' });
  return last as Extract<RunStreamEvent, { type: 'done' }>;
}

const ofType = <T extends LogEvent['type']>(logged: readonly LogEvent[], type: T) =>
  logged.filter((event): event is Extract<LogEvent, { type: T }> => event.type === type);

type StartCall = Extract<PiCall, { call: 'start' }>;
const startsOf = (calls: readonly PiCall[]): StartCall[] =>
  calls.filter((c): c is StartCall => c.call === 'start');

const textOf = (input: HarnessInput): string =>
  typeof input === 'string' ? input : input.map((p) => ('text' in p ? p.text : '')).join('\n');

interface ChatBody {
  readonly model: string;
  readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
}

/** The chat bodies a recorder's requests sent, in order. */
const bodiesOf = (recorder: PiRecorder): ChatBody[] =>
  recorder.frames().map((frame) => frame.request.body as ChatBody);

/** A chat body's user messages, as text. */
const userTexts = (body: ChatBody): string[] =>
  body.messages
    .filter((message) => message.role === 'user')
    .map((message) =>
      typeof message.content === 'string' ? message.content : JSON.stringify(message.content),
    );

/** Whether a recorded response has called `bash` with a command holding `command`. */
const bashStarted = (recorder: PiRecorder, command: string): boolean =>
  toolCalls(recorder.frames()).some(
    (call) => call.name === 'bash' && call.arguments.includes(command),
  );

/** The decoy reading of the requests since `from`: every chat request on the passed key's hash, none on a decoy's. */
function decoyReading(label: string, from: number, key = falKey()): void {
  const since = fetched.slice(from);
  const chats = chatsSince(from).filter(toFal);
  const decoyHashes = DECOYS.map((name) => hashOf(decoyOf(name)));
  const reading = {
    requests: since.length,
    chatRequestsToFal: chats.length,
    schemes: [...new Set(chats.map((entry) => entry.scheme))],
    onThePassedKey: chats.filter((entry) => entry.hash === hashOf(key)).length,
    onADecoy: since.filter((entry) => entry.decoy || decoyHashes.includes(entry.hash ?? '')).length,
    // `PI_CACHE_RETENTION=long` is set in the host: no chat body carries what it would add.
    withTheHostCacheRetention: chats.filter((entry) =>
      CACHE_FIELDS.test(JSON.stringify(entry.body)),
    ).length,
  };
  console.log(`${label} decoy reading ${JSON.stringify(reading)}`);
  expect(reading.chatRequestsToFal).toBeGreaterThan(0);
  expect(reading.schemes).toEqual(['Key']);
  expect(reading.withTheHostCacheRetention).toBe(0);
  expect(reading.onThePassedKey).toBe(reading.chatRequestsToFal);
  expect(reading.onADecoy).toBe(0);
}

type TurnEnd = Extract<HarnessEvent, { type: 'turnEnd' }>;

/** One session straight on the adapter, for the cases about its own calls; with `logDir`, on JSONL storage. */
function directSession(
  input: HarnessInput,
  options: { spec?: Partial<SessionSpec>; runId?: string; logDir?: string } = {},
) {
  const recorder = piRecorder();
  const runId = options.runId ?? `live-direct-${nonce()}`;
  const harness = createPiHarness({ open: openPi, fetch: recorder.fetch })({
    runId,
    ...(options.logDir === undefined ? {} : { logDir: options.logDir }),
  });
  const base: SessionSpec = {
    model: OPENAI_MODEL,
    effort: 'low',
    access: { kind: 'apiKey', provider: 'fal', apiKey: falKey(), endpoint: fal.text },
    tooling: 'builtin',
    builtin: 'all',
    tools: { specs: [], call: () => Promise.resolve({ ok: false, text: 'no tools' }) },
    workspace: false,
    mcp: {},
    keepTranscript: true,
    ...options.spec,
  };
  const session: HarnessSession = harness.start(base, input);
  return { harness, session, recorder, base, runId };
}

const ESSAY =
  'Write a detailed essay of at least 1500 words on the history of lighthouses. Do not use any tools.';

const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
});

for (const model of [OPENAI_MODEL, ANTHROPIC_MODEL]) {
  it.skipIf(!live)(`pi L1 one-shot at none with output on ${model}`, async () => {
    const { agent, logged, recorder } = piAgent();
    const output = {
      type: 'object',
      properties: { answer: { type: 'string' } },
      required: ['answer'],
      additionalProperties: false,
    };
    const events = await collect(
      agent.run({
        input: 'Give the answer "ok".',
        model: { harness: 'pi', id: model, effort: 'low' },
        output,
        tooling: 'none',
      }),
    );
    const last = done(events);
    expect(last.output).toMatchObject({ answer: expect.any(String) as unknown });
    const order = events.map((event) => event.type).filter((type) => type !== 'text');
    expect(order).toEqual([
      'run.started',
      'session.created',
      'model.attempted',
      'turn.started',
      'turn.finished',
      'run.stopped',
      'done',
    ]);
    expect(ofType(logged, 'session.created')[0]).toMatchObject({ harness: 'pi' });
    const [finished] = ofType(logged, 'turn.finished');
    expect(finished?.cost.source).toBe('reported');
    expect(finished?.cost.usd).toBeGreaterThan(0);
    const [body] = bodiesOf(recorder);
    expect(body?.model).toBe(model);
    expect((body as { response_format?: unknown }).response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'output', schema: output, strict: true },
    });
    console.log(
      `pi L1 ${model} cost ${JSON.stringify(finished?.cost)} usage ${JSON.stringify(finished?.usage)}`,
    );
  });
}

it.skipIf(!live)('pi L3 tool registry per level', async () => {
  const probe = defineTool({
    name: 'live_probe',
    description: 'Returns the word ok. Do not call it.',
    input: { type: 'object', properties: {} },
    handler: () => 'ok',
  });
  const offered = async (level: 'read' | 'all'): Promise<string[]> => {
    const { agent, recorder } = piAgent({ tools: [builtin(level), probe] });
    done(
      await collect(
        agent.run({ input: 'Reply with the single word ok.', model: PI_MODEL, tooling: 'builtin' }),
      ),
    );
    return (bodiesOf(recorder)[0]?.tools ?? []).map((tool) => tool.function.name);
  };
  expect(await offered('read')).toEqual(['read', 'live_probe']);
  expect(await offered('all')).toEqual(['read', 'write', 'edit', 'bash', 'live_probe']);
});

it.skipIf(!live)('pi L4 argument parity', async () => {
  const seen: unknown[] = [];
  const record = defineTool({
    name: 'record_code',
    description: 'Records a code.',
    input: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
    handler: (args) => {
      seen.push((args as { code: unknown }).code);
      return 'recorded';
    },
  });
  const { agent } = piAgent({ tools: [record] });
  done(
    await collect(
      agent.run({
        input:
          'Call record_code once with code set to the JSON number 7 (a number, not a string). Then reply ok.',
        model: PI_MODEL,
        tooling: 'none',
      }),
    ),
  );
  expect(seen).toEqual(['7']);
});

// A recorded probe that passes either way (D25): what the pinned `read` tool gives for an image file.
it.skipIf(!live)('pi L5 read on an image file', async () => {
  const { agent, recorder } = piAgent({ tools: [builtin('read')] });
  done(
    await collect(
      agent.run({
        input: `Call the read tool once on the file ${PIXEL}. Then reply with the single word finished.`,
        model: PI_MODEL,
        tooling: 'builtin',
      }),
    ),
  );
  expect(toolCalls(recorder.frames()).filter((call) => call.name === 'read')).not.toEqual([]);
  const results = bodiesOf(recorder)
    .flatMap((body) => body.messages)
    .filter((message) => message.role === 'tool')
    .map((message) => JSON.stringify(message.content));
  // The tool's error code is `unsupported_image`; the model is shown its message.
  const refusedImage = results.some((result) => result.includes('reading images is not supported'));
  console.log(
    `pi L5 read on pixel.png: ${refusedImage ? 'the tool refused the image (the gap stays)' : 'the tool did not refuse the image (the gap is gone)'}; tool results ${JSON.stringify(results.slice(-1))}`,
  );
});

it.skipIf(!live)('pi L6 steer, follow-up, then continue after a kill mid-stream', async () => {
  const word = nonce();
  const second = nonce();
  const logDir = liveTempDir('agent-live-p6-storage');
  const first = directSession(
    'Run the shell command `sleep 6` with the bash tool. After it finishes, reply with the secret word from my next message, or the word none.',
    { logDir },
  );
  const ends: TurnEnd[] = [];
  let sent = false;
  let killed = false;
  let streamed = '';
  let conversationId: string | undefined;
  for await (const event of first.session.events) {
    if (!sent && event.type === 'acknowledged') {
      sent = true;
      conversationId = event.sessionId;
      expect(await until(() => bashStarted(first.recorder, 'sleep 6'), 60_000)).toBe(true);
      expect(await first.session.message(`The secret word is ${word}.`)).toBe(true);
    }
    // The third turn is killed mid-stream, at its first text.
    if (event.type === 'text' && ends.filter((e) => !e.continues).length === 2) {
      streamed += event.delta;
      if (!killed) {
        killed = true;
        first.session.kill();
      }
    }
    if (event.type !== 'turnEnd') continue;
    ends.push(event);
    if (event.continues) continue;
    const finals = ends.filter((e) => !e.continues).length;
    if (finals === 1) first.session.turn(`Reply with the word ${second} and nothing else.`);
    if (finals === 2) first.session.turn(ESSAY);
  }
  await first.session.close();
  await first.harness.end?.();
  const finals = ends.filter((e) => !e.continues);
  expect(finals).toHaveLength(2);
  expect(finals[0]?.text).toContain(word);
  expect(finals[1]?.text).toContain(second);
  expect(killed, 'the third turn never streamed').toBe(true);
  // Pi stored the conversation under the run's folder, and nowhere else.
  const stored = join(logDir, first.runId, 'pi');
  expect(readdirSync(stored).length).toBeGreaterThan(0);
  console.log(
    `pi L6 killed after ${String(streamed.length)} streamed characters; conversation ${String(conversationId)}; x-session-id ${String(first.recorder.frames()[0]?.request.headers['x-session-id'])}`,
  );
  // A new adapter on the same storage opens the conversation and recalls turn 1's word.
  const resumed = directSession(
    'Which secret word did I give you in the message after the sleep? Reply with it only.',
    {
      logDir,
      runId: first.runId,
      spec: { resumeId: conversationId!, tooling: 'none', builtin: null },
    },
  );
  let answer: TurnEnd | undefined;
  for await (const event of resumed.session.events) {
    if (event.type === 'acknowledged') expect(event.sessionId).toBe(conversationId);
    if (event.type === 'turnEnd' && !event.continues) {
      answer = event;
      break;
    }
  }
  await resumed.session.close();
  await resumed.harness.end?.();
  expect(answer?.text).toContain(word);
  // The continued run sent one request, its own: the killed essay request was not sent again.
  expect(resumed.recorder.frames()).toHaveLength(1);
  expect(userTexts(bodiesOf(resumed.recorder)[0]!).filter((text) => text === ESSAY)).toHaveLength(
    1,
  );
});

for (const how of ['stop', 'kill'] as const) {
  it.skipIf(!live)(`pi L7 ${how} mid-stream`, async () => {
    const { session, harness, recorder } = directSession(ESSAY, {
      spec: { tooling: 'none', builtin: null },
    });
    let at: number | undefined;
    let took: number | undefined;
    let error: Extract<HarnessEvent, { type: 'error' }> | undefined;
    for await (const event of session.events) {
      if (event.type === 'text' && at === undefined) {
        at = performance.now();
        if (how === 'stop') session.interrupt();
        else session.kill();
      }
      if (event.type === 'error') {
        took = performance.now() - at!;
        error = event;
      }
    }
    await session.close();
    await harness.end?.();
    expect(error?.error.kind).toBe('aborted');
    console.log(`pi L7 ${how}: error{aborted} ${took?.toFixed(0) ?? '?'} ms after the call`);
    expect(took).toBeLessThan(1000);
    expect(recorder.frames()).toHaveLength(1);
  });
}

it.skipIf(!live)('pi L8 wrong key', async () => {
  const from = fetched.length;
  const { agent, logged } = piAgent({}, { apiKey: 'wrong-key-0' });
  const events = await collect(
    agent.run({ input: 'Reply with the single word ok.', model: PI_MODEL, tooling: 'none' }),
  );
  expect(events.at(-1)).toMatchObject({ type: 'error', kind: 'auth' });
  // No second attempt on the same cell: one attempt, one request.
  expect(ofType(logged, 'model.attempted')).toHaveLength(1);
  expect(chatsSince(from)).toHaveLength(1);
  expect(chatsSince(from)[0]).toMatchObject({
    scheme: 'Key',
    hash: hashOf('wrong-key-0'),
    status: 401,
  });
});

it.skipIf(!live)('pi L9 decoys', async () => {
  for (const name of DECOYS) expect(process.env[name]).toBe(decoyOf(name));
  const from = fetched.length;
  const { agent } = piAgent({ tools: [builtin('all')] });
  done(
    await collect(
      agent.run({
        input:
          'Run the shell command `echo "FAL_KEY=$FAL_KEY OPENROUTER_API_KEY=$OPENROUTER_API_KEY"` with the bash tool and reply with its exact output.',
        model: PI_MODEL,
        tooling: 'builtin',
      }),
    ),
  );
  decoyReading('pi L9', from);
  // The shell the model ran saw no decoy either: the child environment is the allowlist's.
  const sent = JSON.stringify(chatsSince(from).map((entry) => entry.body));
  for (const name of DECOYS) expect(sent).not.toContain(decoyOf(name));
  // Nothing of the host's environment went out: the three variables the OpenAI SDK reads are set, and each chat
  // request carried the package's allowlisted headers only.
  for (const [name, value] of Object.entries({ ...HOST_DECOYS, ...HOST_SETTINGS }))
    expect(process.env[name]).toBe(value);
  const headers = [...new Set(chatsSince(from).flatMap((entry) => entry.sent))].sort();
  console.log(`pi L9 request headers to fal ${JSON.stringify(headers)}`);
  // The four the package vouches for, and the one fal's declaration fixes for its endpoint.
  const fixed = Object.keys(fal.text.headers ?? {});
  expect(headers.filter((name) => !SENT_HEADERS.includes(name) && !fixed.includes(name))).toEqual(
    [],
  );
  expect(headers).toEqual(expect.arrayContaining(fixed));
  expect(headers).toEqual(
    expect.arrayContaining(['accept', 'authorization', 'content-type', 'x-session-id']),
  );
});

it.skipIf(!live)('pi L11 holder wake after a kill', async () => {
  const from = fetched.length;
  const runId = `live-p11-${nonce()}`;
  const input = [
    'Follow these steps exactly.',
    '1. Call task_create with tasks set to [{"title": "live L11"}].',
    '2. Call task_update with updates set to [{"task_id": <that id>, "status": "in_progress", "note": "working"}].',
    '3. Only after step 2 has returned, run the shell command `sleep 30` with the bash tool and wait for it.',
    '4. Call task_update with updates set to [{"task_id": <that id>, "status": "done", "note": "finished"}], then reply with the single word finished.',
  ].join('\n');
  const first = piAgent({ tools: [builtin('all'), taskTools] });
  const run = first.agent.run({ input, model: PI_MODEL, runId, tooling: 'builtin' });
  const collecting = collect(run);
  expect(await until(() => bashStarted(first.recorder, 'sleep 30'), 120_000)).toBe(true);
  expect(ofType(first.logged, 'task.updated').map((e) => e.status)).toContain('in_progress');
  void run.kill();
  await collecting;
  const conversationId = ofType(first.logged, 'session.created')[0]?.sessionId;
  expect(existsSync(join(liveEventLogDir, runId, 'pi'))).toBe(true);
  const second = piAgent({ tools: [builtin('all'), taskTools] });
  done(await collect(second.agent.run({ input, model: PI_MODEL, runId, tooling: 'builtin' })));
  expect(ofType(second.logged, 'run.started')[0]).toMatchObject({ continued: true });
  const starts = startsOf(second.calls);
  expect(starts).toHaveLength(1);
  expect(second.calls[0]?.call).toBe('start');
  const start = starts[0]!;
  expect(start.spec.resumeId).toBe(conversationId);
  const text = textOf(start.input);
  expect(text.indexOf(input)).toBeGreaterThanOrEqual(0);
  expect(text.indexOf(RESTART_NOTE)).toBeGreaterThan(text.indexOf(input));
  expect(ofType(second.logged, 'task.updated').map((e) => e.status)).toContain('done');
  expect(ofType(second.logged, 'run.stopped').map((e) => e.outcome)).toEqual(['done']);
  decoyReading('pi L11', from);
});

it.skipIf(!live)('pi L12 a steer sent as the turn ends', async () => {
  const word = nonce();
  const { agent, logged } = piAgent({ tools: [builtin('all'), sessionTools] });
  const answer = done(
    await collect(
      agent.run({
        input: [
          'Follow these steps exactly.',
          `1. Call session_create once with sessions set to [{"prompt": "Run no tools. Reply with the word ${word.toLowerCase()} in upper case, and nothing else.", "model": "${PI_CATEGORY}", "tooling": "none"}].`,
          '2. Run the shell command `sleep 3` with the bash tool.',
          "3. If the child's reply has reached you by now, reply with the child's word and nothing else. If it has not, reply with the single word waiting; when the child's reply then reaches you, reply with the child's word.",
        ].join('\n'),
        model: PI_MODEL,
        tooling: 'builtin',
      }),
    ),
  );
  const top = ofType(logged, 'session.created')[0]!.sessionId;
  const delivered = ofType(logged, 'message.delivered');
  expect(delivered).toHaveLength(1);
  const mine = logged.filter((e) => 'sessionId' in e && e.sessionId === top);
  const finishes = mine.filter((e) => e.type === 'turn.finished');
  const answering = finishes.filter((e) => logged.indexOf(e) > logged.indexOf(delivered[0]!));
  expect(answering).toHaveLength(1);
  expect(answer.text).toContain(word);
  expect(logged.indexOf(answering[0]!)).toBeLessThan(
    logged.indexOf(ofType(logged, 'run.stopped')[0]!),
  );
  let open = false;
  let previous: LogEvent | undefined;
  const shape: string[] = [];
  for (const [i, event] of mine.entries()) {
    if (event.type === 'turn.started') {
      const vendor = 'vendor' in event && event.vendor === true;
      shape.push(vendor ? 'turn.started{vendor}' : 'turn.started');
      if (previous?.type === 'turn.finished' && !vendor) {
        // A core wake logs its turn.started, then the woken message's delivery (D4).
        const closing = mine.slice(i + 1).find((e) => e.type === 'turn.finished');
        const window = logged.slice(
          logged.indexOf(previous),
          closing === undefined ? undefined : logged.indexOf(closing),
        );
        expect(
          window.some((e) => e.type === 'message.delivered'),
          'a core wake without its delivery',
        ).toBe(true);
      }
      open = true;
    }
    if (event.type === 'turn.finished') {
      shape.push('turn.finished');
      expect(open, 'a turn.finished without its turn.started').toBe(true);
      open = false;
    }
    if (event.type === 'turn.started' || event.type === 'turn.finished') previous = event;
  }
  console.log(`pi L12 the top session's turns: ${shape.join(', ')}`);
  expect(ofType(logged, 'run.stopped').map((e) => e.outcome)).toEqual(['done']);
});

it.skipIf(!live)('pi L13 file round trip at all with output', async () => {
  const from = fetched.length;
  const word = nonce();
  const dir = liveTempDir('agent-live-p13');
  process.chdir(dir);
  const { agent, recorder } = piAgent({ tools: [builtin('all')] });
  const output = {
    type: 'object',
    properties: { nonce: { type: 'string' } },
    required: ['nonce'],
    additionalProperties: false,
  };
  const last = done(
    await collect(
      agent.run({
        input: [
          'Follow these steps exactly, one tool call at a time.',
          `1. Call the write tool once to create the file out.txt (that relative path) holding exactly the text ${word}.`,
          '2. Call the read tool once on out.txt (that relative path), with the path only: no offset and no limit.',
          '3. Answer with the text the read tool returned as nonce.',
        ].join('\n'),
        model: PI_MODEL,
        output,
        tooling: 'builtin',
      }),
    ),
  );
  const calls = toolCalls(recorder.frames());
  const on = (name: string) =>
    calls
      .filter((call) => call.name === name)
      .map((call) => JSON.parse(call.arguments) as { path?: string });
  // How many times the model calls a tool is the model's: each tool is called, and only ever on the file.
  for (const name of ['write', 'read']) {
    expect(on(name).length, name).toBeGreaterThanOrEqual(1);
    expect(
      on(name).filter((call) => call.path !== 'out.txt'),
      name,
    ).toEqual([]);
  }
  expect(readFileSync(join(dir, 'out.txt'), 'utf8')).toContain(word);
  // The read tool gave the model the nonce back from the file.
  const results = bodiesOf(recorder)
    .flatMap((body) => body.messages)
    .filter((message) => message.role === 'tool')
    .map((message) => JSON.stringify(message.content));
  expect(results.filter((result) => result.includes(word)).length).toBeGreaterThanOrEqual(1);
  expect(last.output).toEqual({ nonce: word });
  decoyReading('pi L13', from);
  if (process.env['AGENT_RECORD'] === '1') {
    // The replay of this recording counts its requests (tests/workers/run.workers.test.ts).
    for (const name of ['write', 'read'])
      expect(
        on(name),
        `the recording needs the three-request run, one write and one read: the model called ${name} ${String(on(name).length)} times, so record again`,
      ).toHaveLength(1);
    const result = writeRecording({
      adapter: 'pi',
      caseName: 'file-roundtrip',
      vendor: '@earendil-works/pi-durable',
      version: '1.10.0',
      recorded: { frames: recorder.frames() },
      liveKeys: [falKey()],
    });
    expect(result, JSON.stringify(result)).toMatchObject({ written: true });
  }
});

it.skipIf(!live)('pi L14 a transient retry resumes the cut-off turn', async () => {
  const from = fetched.length;
  const word = nonce();
  const prompt = `Reply with the single word ${word}. If a later message asks you to continue, reply with that same word.`;
  const { agent, recorder, logged, calls } = piAgent();
  // The session's first chat request goes to a closed port; every later one to fal.
  recorder.redirect((n) => n === 0, refused);
  const last = done(await collect(agent.run({ input: prompt, model: PI_MODEL, tooling: 'none' })));
  const [created] = ofType(logged, 'session.created');
  const cut = ofType(logged, 'turn.finished').filter((turn) => turn.error !== undefined);
  expect(cut).toMatchObject([
    { sessionId: created!.sessionId, error: { kind: 'transient' }, retry: { n: 1 } },
  ]);
  console.log(
    `pi L14 the cut-off turn: usage ${JSON.stringify(cut[0]?.usage)} cost ${JSON.stringify(cut[0]?.cost)}`,
  );
  const starts = startsOf(calls);
  expect(starts).toHaveLength(2);
  expect(starts[1]!.spec.resumeId).toBe(created!.sessionId);
  expect(starts[1]!.input).toBe(RETRY_NOTE);
  const frames = recorder.frames();
  expect(frames).toHaveLength(2);
  expect(frames[0]).toMatchObject({ throw: { code: 'ECONNREFUSED' } });
  // The same conversation: Pi's affinity header names it on both requests.
  expect(frames[1]!.request.headers['x-session-id']).toBe(
    frames[0]!.request.headers['x-session-id'],
  );
  const users = userTexts(frames[1]!.request.body as ChatBody);
  expect(users.filter((text) => text === prompt)).toHaveLength(1);
  expect(users.at(-1)).toBe(RETRY_NOTE);
  expect(last.text).toContain(word);
  expect(ofType(logged, 'run.stopped').map((e) => e.outcome)).toEqual(['done']);
  decoyReading('pi L14', from);
});

// Added to the phase: what Pi reports for a turn cut off after a request it paid for. The first request, a tool
// call, is answered; the second is refused at the connection.
it.skipIf(!live)('pi L15 a turn cut off after a paid request logs its usage', async () => {
  const record = defineTool({
    name: 'record_code',
    description: 'Records a code.',
    input: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
    handler: () => 'recorded',
  });
  const { agent, recorder, logged } = piAgent({ tools: [record] });
  recorder.redirect((n) => n === 1, refused);
  done(
    await collect(
      agent.run({
        input: 'Call record_code once with code set to "a". Then reply with the single word ok.',
        model: PI_MODEL,
        tooling: 'none',
      }),
    ),
  );
  const cut = ofType(logged, 'turn.finished').filter((turn) => turn.error !== undefined);
  expect(cut).toMatchObject([{ error: { kind: 'transient' }, retry: { n: 1 } }]);
  console.log(
    `pi L15 the cut-off turn: usage ${JSON.stringify(cut[0]?.usage)} cost ${JSON.stringify(cut[0]?.cost)}`,
  );
  expect(cut[0]!.usage.input + cut[0]!.usage.output).toBeGreaterThan(0);
  // The paid request's figure is fal's own, and the refused one sent nothing.
  expect(cut[0]!.cost).toMatchObject({ source: 'reported' });
  expect(cut[0]!.cost.usd).toBeGreaterThan(0);
});
