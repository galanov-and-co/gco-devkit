// The D22 check (L2), paid: the adapter's provider registration alone, on a bare `pi-durable` Harness, against
// fal's OpenRouter endpoint with the owner's key, on one OpenAI and one Anthropic model. Seven items per model:
// streaming, tool calls, an image in a tool result, images in input, reasoning effort, `json_schema` with an image,
// and the error shapes (an unknown model id, a wrong key). Each also reads that Pi's `x-session-id` header went out
// and fal answered with it there. A failure here stops the phase. Every case is registered with
// `it.skipIf(!live)`: nothing here is sent without `AGENT_LIVE=1`.

import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
  MemoryStorage,
  type SettledSubmissionRecord,
} from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { Access, JsonSchema } from '../../../agent/src/contracts.js';
import { fal } from '../../../agent/src/providers/fal/provider.js';
import type { PiFrame } from '../../../agent/tests/contract/replay/pi-server.js';
import { live } from '../../../agent/tests/contract/suite.js';
import { falKey } from '../../../agent/tests/live/credentials.js';
import { piRecorder, toolCalls, type PiRecorder } from '../../../agent/tests/live/pi-fetch.js';
import { createPiModels } from '../../src/provider.js';
import { ANTHROPIC_MODEL, OPENAI_MODEL } from './pi-agent.js';

const context = BACKGROUND_CONTEXT;
const RED_DISC = readFileSync(
  join(import.meta.dirname, '../../../agent/tests/fixtures/red-disc.png'),
).toString('base64');
const image = { type: 'image' as const, data: RED_DISC, mimeType: 'image/png' };

const SCHEMA: JsonSchema = {
  type: 'object',
  properties: { colour: { type: 'string' }, shape: { type: 'string' } },
  required: ['colour', 'shape'],
  additionalProperties: false,
};

type Content = string | ({ type: 'text'; text: string } | typeof image)[];

interface Ran {
  readonly record: SettledSubmissionRecord;
  readonly frames: PiFrame[];
  /** The last response's text, its streamed pieces joined. */
  readonly text: string;
  readonly chunks: number;
  readonly reasoned: boolean;
  readonly took: string[];
}

interface Options {
  readonly model: string;
  readonly effort?: 'low';
  readonly output?: JsonSchema;
  readonly apiKey?: string;
}

function read(body: string): { text: string; chunks: number; reasoned: boolean } {
  let text = '';
  let chunks = 0;
  let reasoned = false;
  for (const line of body.split('\n')) {
    if (!line.startsWith('data: {')) continue;
    const delta = (
      JSON.parse(line.slice(6)) as {
        choices?: {
          delta?: { content?: string; reasoning?: string; reasoning_details?: unknown[] };
        }[];
      }
    ).choices?.[0]?.delta;
    if (delta === undefined) continue;
    chunks += 1;
    text += delta.content ?? '';
    if ((delta.reasoning ?? '') !== '' || (delta.reasoning_details ?? []).length > 0)
      reasoned = true;
  }
  return { text, chunks, reasoned };
}

/** One Pi run on the registration alone: a fresh Harness, one conversation, one input, awaited to its end. */
async function run(content: Content, options: Options): Promise<Ran> {
  const recorder: PiRecorder = piRecorder();
  const models = createPiModels(recorder.fetch);
  const access: Access = {
    kind: 'apiKey',
    provider: 'fal',
    apiKey: options.apiKey ?? falKey(),
    endpoint: fal.text,
  };
  const ref = models.register(access, options.model, options.output);
  const took: string[] = [];
  const photo = defineTool({
    name: 'take_photo',
    description: 'Takes a photo and returns it as an image.',
    parameters: { type: 'object', properties: {}, additionalProperties: false } as never,
    execute: () => {
      took.push('take_photo');
      return Promise.resolve({ output: [image] });
    },
  });
  const word = defineTool({
    name: 'secret_word',
    description: 'Returns the secret word.',
    parameters: { type: 'object', properties: {}, additionalProperties: false } as never,
    execute: () => {
      took.push('secret_word');
      return Promise.resolve({ output: [{ type: 'text' as const, text: 'heliotrope' }] });
    },
  });
  const extension = defineExtension({ name: 'd22', tools: [photo, word] });
  const registry = createRegistry();
  registry.install(extension);
  const harness = await Harness.open(
    new MemoryStorage(),
    {
      models: models.models,
      registry,
      settings: { extensions: [], retry: { enabled: false }, stream: { maxRetries: 0 } },
      env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? process.cwd() }),
    },
    context,
  );
  try {
    const conversation = await harness.createConversation(
      { ownership: { kind: 'ownerless' } },
      context,
    );
    await conversation.configure(
      {
        model: { provider: ref.provider, modelId: ref.modelId },
        thinkingLevel: options.effort ?? null,
        extensions: [extension],
      },
      context,
    );
    const submission = await conversation.submit({ type: 'input', content }, context);
    const record = await submission.wait(context);
    const frames = recorder.frames();
    const last = frames.at(-1);
    const body = last !== undefined && 'response' in last ? last.response.body : '';
    const all = frames.map((frame) =>
      'response' in frame ? read(frame.response.body) : undefined,
    );
    return {
      record,
      frames,
      text: read(body).text,
      chunks: Math.max(0, ...all.map((one) => one?.chunks ?? 0)),
      reasoned: all.some((one) => one?.reasoned === true),
      took,
    };
  } finally {
    await harness.close(context);
  }
}

/** Pi's affinity header went out on every request, a UUID and nothing of the caller's, and fal answered with it. */
function sessionHeader(ran: Ran, status = 200): void {
  expect(ran.frames.length).toBeGreaterThan(0);
  const key = falKey();
  for (const frame of ran.frames) {
    const id = frame.request.headers['x-session-id'];
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(key).not.toContain(id!);
    expect('response' in frame && frame.response.status).toBe(status);
  }
  console.log(
    `pi-on-fal reading: ${String(ran.frames.length)} request(s), x-session-id ${String(
      new Set(ran.frames.map((frame) => frame.request.headers['x-session-id'])).size,
    )} distinct UUIDv7 value(s), status ${String(status)}`,
  );
}

const detailOf = (record: SettledSubmissionRecord): string =>
  typeof record.detail === 'string' ? record.detail : JSON.stringify(record.detail);

const bodyOf = (frame: PiFrame): Record<string, unknown> =>
  frame.request.body as Record<string, unknown>;

describe.each([OPENAI_MODEL, ANTHROPIC_MODEL])('the D22 check on %s', (model) => {
  it.skipIf(!live)(`pi-on-fal streaming on ${model}`, async () => {
    const ran = await run('Write the numbers one to twenty as words, separated by commas.', {
      model,
    });
    expect(ran.record.status).toBe('done');
    expect(bodyOf(ran.frames[0]!)['stream']).toBe(true);
    expect(ran.chunks).toBeGreaterThan(1);
    expect(ran.text.toLowerCase()).toContain('twenty');
    sessionHeader(ran);
  });

  it.skipIf(!live)(`pi-on-fal tool calls on ${model}`, async () => {
    const ran = await run('Call the secret_word tool, then reply with the word it returned.', {
      model,
    });
    expect(ran.record.status).toBe('done');
    expect(ran.took).toEqual(['secret_word']);
    expect(toolCalls(ran.frames).map((call) => call.name)).toEqual(['secret_word']);
    expect(ran.text.toLowerCase()).toContain('heliotrope');
    sessionHeader(ran);
  });

  it.skipIf(!live)(`pi-on-fal an image in a tool result on ${model}`, async () => {
    const ran = await run(
      'Call the take_photo tool, then reply with the single word naming the colour of the shape in the photo.',
      { model },
    );
    expect(ran.record.status).toBe('done');
    expect(ran.took).toEqual(['take_photo']);
    expect(JSON.stringify(bodyOf(ran.frames.at(-1)!))).toContain('data:image/png;base64,');
    expect(ran.text.toLowerCase()).toContain('red');
    sessionHeader(ran);
  });

  it.skipIf(!live)(`pi-on-fal images in input on ${model}`, async () => {
    const ran = await run(
      [{ type: 'text', text: 'Reply with the single word naming the colour of the shape.' }, image],
      { model },
    );
    expect(ran.record.status).toBe('done');
    expect(JSON.stringify(bodyOf(ran.frames[0]!))).toContain('data:image/png;base64,');
    expect(ran.text.toLowerCase()).toContain('red');
    sessionHeader(ran);
  });

  it.skipIf(!live)(`pi-on-fal reasoning effort on ${model}`, async () => {
    const ran = await run('What is 17 times 23? Reply with the number only.', {
      model,
      effort: 'low',
    });
    expect(ran.record.status).toBe('done');
    expect(bodyOf(ran.frames[0]!)['reasoning']).toEqual({ effort: 'low' });
    expect(ran.text).toContain('391');
    console.log(`pi-on-fal reading: reasoning text streamed on ${model}: ${String(ran.reasoned)}`);
    sessionHeader(ran);
  });

  it.skipIf(!live)(`pi-on-fal json_schema with an image on ${model}`, async () => {
    const ran = await run(
      [{ type: 'text', text: 'Name the colour and the shape in the image, in lower case.' }, image],
      { model, output: SCHEMA },
    );
    expect(ran.record.status).toBe('done');
    const body = bodyOf(ran.frames[0]!);
    expect(body['model']).toBe(model);
    expect(body['response_format']).toMatchObject({ type: 'json_schema' });
    const answer = JSON.parse(ran.text) as { colour: string; shape: string };
    expect(answer.colour).toBe('red');
    expect(['circle', 'disc', 'disk', 'dot']).toContain(answer.shape);
    sessionHeader(ran);
  });

  it.skipIf(!live)(`pi-on-fal error shapes on ${model}`, async () => {
    const vendor = model.split('/')[0]!;
    const unknown = await run('Reply with the single word ok.', {
      model: `${vendor}/does-not-exist-zz9`,
    });
    expect(unknown.record).toMatchObject({ status: 'unanswered', reason: 'model_error' });
    expect(detailOf(unknown.record)).toContain('is not a valid model ID');
    expect(detailOf(unknown.record)).toMatch(/^400/);
    sessionHeader(unknown, 400);
    console.log(`pi-on-fal reading: unknown id detail on ${model}: ${detailOf(unknown.record)}`);

    const wrong = await run('Reply with the single word ok.', { model, apiKey: 'wrong-key-0' });
    expect(wrong.record).toMatchObject({ status: 'unanswered', reason: 'model_error' });
    expect(detailOf(wrong.record)).toMatch(/^401/);
    sessionHeader(wrong, 401);
    console.log(`pi-on-fal reading: wrong key detail on ${model}: ${detailOf(wrong.record)}`);
  });
});
