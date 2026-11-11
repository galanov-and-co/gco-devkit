// The contract suite on fal's media recordings: the replay double plays each case's recorded exchanges (the upload,
// its sign request, the queue and the downloads) to the real adapter, in place of the network and of nothing else.
// `media-refusal`, on `by-design/fal.ts`, replays its docs frame. Beside the suite: what every replayed request
// carried, and what no recording holds.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { defaults } from '../../src/declarations/defaults.js';
import { routingTable } from '../../src/declarations/routing.js';
import { createFalMedia } from '../../src/providers/fal/media.js';
import { fal } from '../../src/providers/fal/provider.js';
import { byDesign } from './by-design/fal.js';
import { RECORDINGS_DIR } from './record.js';
import {
  KEYED_HOSTS,
  PLACEHOLDER_PREFIX,
  RECORDED_KEY,
  falFrames,
  replayFetch,
  type FalFrame,
  type FalReplay,
} from './replay/fal.js';
import { contractSuite, type MediaContractAdapter } from './suite.js';

const DECOYS = ['FAL_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL'];
const CASES = [
  'media-cancel',
  'media-error-auth',
  'media-error-invalid',
  'media-refusal',
  'media-result',
  'media-status',
  'media-submit',
];
/** The key the auth case passes (tests/contract/suite.ts), which its replayed request must carry. */
const WRONG_KEY = 'wrong-key-0';
/** The live cases' reference image (tests/live/contract.fal.live.test.ts): its upload is compared by SHA-256. */
const REFERENCE = new Uint8Array(
  readFileSync(join(import.meta.dirname, '../fixtures/reference.png')),
);
const INITIATE = 'https://rest.fal.ai/storage/upload/initiate';
const SIGN = 'https://api.fal.ai/v1/storage/files/sign';
/** The upload's lifetime and ACL, D16 (b), as the initiate's header carries them. */
const LIFECYCLE = JSON.stringify({
  expiration_duration_seconds: defaults.mediaUploadLifetimeS,
  initial_acl: { default: 'forbid' },
});

const replays: { name: string; replay: FalReplay }[] = [];

/** The recorded submit: the `POST` to the queue. */
const submitOf = (frames: readonly FalFrame[]): FalFrame | undefined =>
  frames.find(
    ({ request }) => request.method === 'POST' && new URL(request.url).hostname === 'queue.fal.run',
  );

/** The input a recorded submit carried: the replay compares each request's body to the recorded one. */
const recordedInput = (name: string): MediaContractAdapter['input'] => {
  const frames = falFrames(name);
  if ('missing' in frames) return { prompt: '' };
  const body = (submitOf(frames)?.request.body ?? {}) as {
    prompt?: string;
    image_urls?: string[];
    image_size?: NonNullable<MediaContractAdapter['input']['size']>;
  };
  return {
    prompt: body.prompt ?? '',
    // Each reference went as the link signed for the reference image's upload.
    ...(body.image_urls === undefined ? {} : { images: body.image_urls.map(() => REFERENCE) }),
    ...(body.image_size === undefined ? {} : { size: body.image_size }),
  };
};

const adapter: MediaContractAdapter = {
  declaration: fal,
  endpoint: routingTable['image-high'].cells[0].model,
  effort: 'low',
  auth: { provider: 'fal', apiKey: RECORDED_KEY },
  input: recordedInput('media-submit'),
  refusedInput: recordedInput('media-error-invalid'),
  media: (caseName) => {
    const frames = falFrames(caseName);
    if ('missing' in frames) return frames;
    const replay = replayFetch(frames, caseName === 'media-error-auth' ? WRONG_KEY : RECORDED_KEY);
    replays.push({ name: caseName, replay });
    return { provider: createFalMedia({ fetch: replay.fetch }), ...replay };
  },
};

for (const name of DECOYS) vi.stubEnv(name, `decoy-${name}`);
afterAll(() => {
  vi.unstubAllEnvs();
});

contractSuite(adapter, 'replay', { byDesign });

const recordings = (): { name: string; text: string; frames: FalFrame[] }[] =>
  readdirSync(join(RECORDINGS_DIR, 'fal'))
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => {
      const text = readFileSync(join(RECORDINGS_DIR, 'fal', file), 'utf8');
      return {
        name: file.replace(/\.json$/, ''),
        text,
        frames: (JSON.parse(text) as { frames: FalFrame[] }).frames,
      };
    });

const isPlaceholder = (url: string): boolean => url.startsWith(PLACEHOLDER_PREFIX);

describe('the fal replay’s requests', () => {
  it('every media case replayed, and each played its whole recording', () => {
    expect(replays.map(({ name }) => name).sort()).toEqual(CASES);
    expect(replays.filter(({ replay }) => replay.unplayed() > 0).map(({ name }) => name)).toEqual(
      [],
    );
  });

  it('a request to fal’s API carries the passed key, Accept, the no-fallback header, and Content-Type with a body; the upload and a download carry no key', () => {
    const requests = replays.flatMap(({ name, replay }) =>
      replay.requests.map((request, at) => ({ name, at, ...request })),
    );
    expect(requests.length).toBeGreaterThan(CASES.length);
    for (const { name, at, url, headers } of requests) {
      const method = replays.find((entry) => entry.name === name)!.replay.sent()[at]!.method;
      if (!KEYED_HOSTS.includes(new URL(url).hostname)) {
        // The upload's PUT names its bytes' type; a download names nothing but the no-fallback header.
        expect(headers, url).toEqual({
          'x-app-fal-disable-fallback': '1',
          ...(method === 'PUT' ? { 'content-type': 'image/png' } : {}),
        });
        continue;
      }
      const key = name === 'media-error-auth' ? WRONG_KEY : RECORDED_KEY;
      expect(headers, url).toEqual({
        accept: 'application/json',
        authorization: `Key ${key}`,
        'x-app-fal-disable-fallback': '1',
        ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
        ...(url === INITIATE ? { 'x-fal-object-lifecycle-preference': LIFECYCLE } : {}),
      });
    }
    const sent = JSON.stringify(requests);
    for (const name of DECOYS) expect(sent).not.toContain(`decoy-${name}`);
  });
});

describe('fal’s recordings', () => {
  it('there is one per media case, and no other', () => {
    expect(recordings().map(({ name }) => name)).toEqual(CASES);
  });

  it('none holds an Authorization value, any bytes, or a link fal handed out but as a placeholder', () => {
    for (const { name, text, frames } of recordings()) {
      // No header of that name; fal's 401 body may name it in words.
      expect(text, name).not.toMatch(/"authorization"\s*:/i);
      expect(text, name).not.toMatch(/"Key |Bearer /);
      expect(text, name).toContain('"keyed": true');
      // No signed link's token, no upload's address: a query names nothing but the sign request's placeholder.
      expect(text, name).not.toMatch(/token|X-Goog-|Signature=|data:image/i);
      const urls = JSON.stringify(frames).match(/https:\/\/[^"\\\s]+/g) ?? [];
      const foreign = urls.filter((url) => {
        const { hostname } = new URL(url);
        if (KEYED_HOSTS.includes(hostname) || hostname === 'docs.fal.ai') return false;
        return !isPlaceholder(url) || url.includes('?');
      });
      expect(foreign, name).toEqual([]);
      for (const frame of frames) {
        if ('response' in frame && frame.response.bytes !== undefined)
          expect(frame.response.body, name).toBeUndefined();
        if (frame.request.url.startsWith(`${SIGN}?`))
          expect(
            isPlaceholder(new URL(frame.request.url).searchParams.get('url') ?? ''),
            name,
          ).toBe(true);
      }
    }
  });

  it('every keyed request went to fal’s API; every other is the upload’s PUT or a download', () => {
    for (const { name, frames } of recordings()) {
      for (const { request } of frames) {
        expect(request.keyed, `${name} ${request.url}`).toBe(
          KEYED_HOSTS.includes(new URL(request.url).hostname),
        );
        if (!request.keyed) expect(['GET', 'PUT']).toContain(request.method);
      }
    }
  });

  it('a reference reached fal as the link signed for its private upload, and no submit names num_images (D16)', () => {
    for (const { name, frames } of recordings()) {
      const submit = submitOf(frames);
      if (submit === undefined) continue;
      const initiate = frames.find(({ request }) => request.url === INITIATE);
      const isUpload = ({ request }: FalFrame): boolean =>
        request.method === 'PUT' && !request.keyed;
      const put = frames.find(isUpload);
      const sign = frames.find(({ request }) => request.url.startsWith(`${SIGN}?`));
      expect(initiate?.request.headers['x-fal-object-lifecycle-preference'], name).toBe(LIFECYCLE);
      // The reference's own bytes went up, once.
      expect(put?.request, name).toMatchObject({
        bytes: REFERENCE.length,
        sha256: createHash('sha256').update(REFERENCE).digest('hex'),
      });
      expect(frames.filter(isUpload), name).toHaveLength(1);
      // The sign request named the upload's file, for mediaUploadReuseS.
      const file = (
        initiate !== undefined && 'response' in initiate ? initiate.response.body : undefined
      ) as { file_url?: string } | undefined;
      expect(new URL(sign!.request.url).searchParams.get('url'), name).toBe(file?.file_url);
      expect(sign!.request.body, name).toEqual({ expiration_seconds: defaults.mediaUploadReuseS });
      // The submit carried the signed link, never the bare file, and no num_images.
      const signed = ('response' in sign! ? sign.response.body : undefined) as
        { signed_url?: string } | undefined;
      const body = submit.request.body as Record<string, unknown>;
      expect(body['image_urls'], name).toEqual([signed?.signed_url]);
      expect(signed?.signed_url, name).not.toBe(file?.file_url);
      expect(Object.keys(body), name).not.toContain('num_images');
    }
  });
});
