// The fal adapter of the edge build in `workerd`, on `workerd`'s own `fetch` and Web Crypto, its requests answered
// by the scripted fal of fal-script.ts: P3's upload (initiate, then the PUT), the sign request of D16 (b) and the
// reuse of an upload by the bytes' SHA-256; P2's download stall on `workerd`'s timers; and P4, where a connection
// `workerd` fails states no cause, so a submit sent into it carries no `sent`. The script fails a connection by
// destroying its socket before any reply (fal-script.ts).
import { describe, expect, it } from 'vitest';

import { STALL_CASE, type Logged, type Scenario, type ScenarioLog } from './script.js';
import type { MediaRequest } from '../../../../agent/src/contracts.js';
import { defaults } from '../../../../agent/src/declarations/defaults.js';
import { AgentError, SubmitUnanswered } from '../../../../agent/src/errors.js';
import { createFalMedia } from '../../../../agent/src/providers/fal/media.js';

const SCRIPT = 'https://fal-script.test';
const ENDPOINT = 'openai/gpt-image-2.5/sunburst/edit';
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function scenario(name: string, script: Scenario = {}): Promise<void> {
  const response = await fetch(`${SCRIPT}/scenario`, {
    method: 'POST',
    body: JSON.stringify({ name, ...script }),
  });
  expect(response.status).toBe(200);
}

async function requests(name: string): Promise<Logged[]> {
  const log = (await (await fetch(`${SCRIPT}/log?name=${name}`)).json()) as ScenarioLog;
  return [...log.requests];
}

const edit = (...images: Uint8Array[]): MediaRequest => ({
  kind: 'image',
  endpoint: ENDPOINT,
  input: { prompt: 'a heron', images },
});

const reference = (tail: number): Uint8Array => new Uint8Array([...PNG, tail, tail]);

async function rejection(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('it resolved');
}

describe('P3 in workerd: a reference uploaded, signed and reused', () => {
  it('uploads bytes by initiate and PUT, signs the file for the submit, and reuses the upload for the same bytes', async () => {
    const name = 'p3';
    await scenario(name);
    const adapter = createFalMedia();
    const access = { apiKey: name };

    await adapter.submit(access, edit(reference(1)));
    const first = await requests(name);
    expect(first.map((request) => request.step)).toEqual(['initiate', 'upload', 'sign', 'submit']);
    const [initiate, upload, sign, submit] = first as [Logged, Logged, Logged, Logged];

    expect(initiate).toMatchObject({
      method: 'POST',
      url: 'https://rest.fal.ai/storage/upload/initiate',
      body: { content_type: 'image/png', file_name: 'reference.png' },
    });
    expect(initiate.headers['authorization']).toBe(`Key ${name}`);
    expect(JSON.parse(initiate.headers['x-fal-object-lifecycle-preference']!)).toEqual({
      expiration_duration_seconds: defaults.mediaUploadLifetimeS,
      initial_acl: { default: 'forbid' },
    });

    // The PUT carries the bytes and no key.
    expect(upload).toMatchObject({
      method: 'PUT',
      url: `https://storage.example/${name}/1`,
      bytes: 10,
    });
    expect(upload.headers['content-type']).toBe('image/png');
    expect(upload.headers).not.toHaveProperty('authorization');

    // D16 (b): the private file is signed for the submit, for mediaUploadReuseS.
    const fileUrl = `https://v3.fal.media/files/${name}/1.png`;
    expect(sign).toMatchObject({
      method: 'POST',
      url: `https://api.fal.ai/v1/storage/files/sign?url=${encodeURIComponent(fileUrl)}`,
      body: { expiration_seconds: defaults.mediaUploadReuseS },
    });
    expect(sign.headers['authorization']).toBe(`Key ${name}`);
    expect(submit).toMatchObject({
      method: 'POST',
      url: `https://queue.fal.run/${ENDPOINT}`,
      body: { prompt: 'a heron', image_urls: [`${fileUrl}?signature=3`] },
    });

    // The same bytes in another array: their SHA-256 on Web Crypto finds the upload, so only a sign and the submit.
    await adapter.submit(access, edit(reference(1)));
    // Other bytes: a second upload.
    await adapter.submit(access, edit(reference(2)));
    const later = (await requests(name)).slice(first.length);
    expect(later.map((request) => request.step)).toEqual([
      'sign',
      'submit',
      'initiate',
      'upload',
      'sign',
      'submit',
    ]);
    expect(later[0]!.url).toBe(sign.url);
    expect(later[3]!.url).toBe(`https://storage.example/${name}/2`);
  });
});

describe('P2 in workerd: a download that stalls', () => {
  // At 2026-02-24 `workerd` also rejects a promise of its own, unhandled, with the reason a fetch whose body is being
  // read is aborted by; at 2026-08-15 it does not. That rejection, the adapter's give-up reason (`NoReply`, an error
  // with no message), is the one unhandled error vitest.workers.config.ts lets pass, and only from this case.
  it(
    STALL_CASE,
    async () => {
      const name = 'p2';
      await scenario(name, { downloadStalls: true });
      const adapter = createFalMedia();
      const job = { endpoint: ENDPOINT, providerJobId: `${name}-1` };
      // The script sends the file's first four bytes, then holds the body open (fal-script.ts).
      const file = { url: `https://files.example/${name}/out.png`, type: 'image/png' };
      const at = Date.now();
      const error = await rejection(adapter.fetchFile({ apiKey: name }, job, { file }));
      const waited = Date.now() - at;
      expect(error).toBeInstanceOf(AgentError);
      expect(error).toMatchObject({
        kind: 'transient',
        message: `the file's host sent no byte in ${String(defaults.mediaFailMs / 1000)} s`,
      });
      expect(waited).toBeGreaterThanOrEqual(defaults.mediaFailMs - 1000);
      expect(waited).toBeLessThan(defaults.mediaFailMs + 15_000);
      const [download] = await requests(name);
      expect(download).toMatchObject({ step: 'download', method: 'GET', url: file.url });
      expect(download!.headers).not.toHaveProperty('authorization');
    },
    defaults.mediaFailMs + 60_000,
  );
});

describe('P4 in workerd: sent where workerd states no cause', () => {
  it('a submit whose connection fails carries no sent: workerd names no cause that proves nothing left', async () => {
    const name = 'p4-submit';
    await scenario(name, { failAt: ['submit'] });
    const error = await rejection(createFalMedia().submit({ apiKey: name }, edit(reference(3))));
    expect(error).toBeInstanceOf(SubmitUnanswered);
    expect(error).toMatchObject({
      kind: 'transient',
      message: 'the submit to fal failed at the connection',
    });
    expect((error as AgentError).sent).toBeUndefined();
    // What `workerd`'s `fetch` rejected with: its message alone, no `code` and no `cause`, so nothing on the
    // never-sent list. Node's `fetch` names ECONNREFUSED where `workerd` names nothing.
    const cause = (error as AgentError).cause as Error & { code?: unknown };
    expect(cause).toBeInstanceOf(Error);
    expect(cause.message).toBe('Network connection lost.');
    expect(cause.code).toBeUndefined();
    expect(cause.cause).toBeUndefined();
    expect((await requests(name)).map((request) => request.step)).toEqual([
      'initiate',
      'upload',
      'sign',
      'submit',
    ]);
  });

  it('an upload whose connection fails sends no submit: sent is false', async () => {
    const name = 'p4-upload';
    await scenario(name, { failAt: ['upload'] });
    const error = await rejection(createFalMedia().submit({ apiKey: name }, edit(reference(4))));
    expect(error).toMatchObject({
      kind: 'transient',
      message: 'the upload to fal failed at the connection',
      sent: false,
    });
    expect((await requests(name)).map((request) => request.step)).toEqual(['initiate', 'upload']);
  });
});
