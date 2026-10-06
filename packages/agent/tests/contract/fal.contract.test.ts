// The contract suite on fal's media recordings: the replay double plays each case's recorded queue exchanges to the
// real provider, in place of the network and of nothing else. `media-refusal`, on `by-design/fal.ts`, replays its
// docs frame. Beside the suite: what every replayed request carried, and what no recording holds.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { byDesign } from './by-design/fal.js';
import { RECORDINGS_DIR } from './record.js';
import {
  KEYED_HOSTS,
  RECORDED_KEY,
  falFrames,
  replayFetch,
  type FalFrame,
  type FalReplay,
} from './replay/fal.js';
import { contractSuite, type MediaContractAdapter } from './suite.js';
import { routingTable } from '../../src/declarations/routing.js';
import { createFalMedia } from '../../src/providers/fal/media.js';
import { fal } from '../../src/providers/fal/provider.js';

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

const replays: { name: string; replay: FalReplay }[] = [];
/** The input a recorded submit carried: the replay compares each request's body to the recorded one. */
const recordedInput = (name: string): MediaContractAdapter['input'] => {
  const frames = falFrames(name);
  if ('missing' in frames) return { prompt: '' };
  const body = (frames[0]?.request.body ?? {}) as {
    prompt?: string;
    image_urls?: string[];
    image_size?: NonNullable<MediaContractAdapter['input']['size']>;
  };
  const bytes = (uri: string): Uint8Array =>
    new Uint8Array(Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64'));
  return {
    prompt: body.prompt ?? '',
    ...(body.image_urls === undefined ? {} : { images: body.image_urls.map(bytes) }),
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

describe('the fal replay’s requests', () => {
  it('every media case replayed, and each played its whole recording', () => {
    expect(replays.map(({ name }) => name).sort()).toEqual(CASES);
    expect(replays.filter(({ replay }) => replay.unplayed() > 0).map(({ name }) => name)).toEqual(
      [],
    );
  });

  it('a request to fal’s API carries the passed key, Accept, and Content-Type with a body; a download carries no header', () => {
    const requests = replays.flatMap(({ name, replay }) =>
      replay.requests.map((request) => ({ name, ...request })),
    );
    expect(requests.length).toBeGreaterThan(CASES.length);
    for (const { name, url, headers } of requests) {
      if (!KEYED_HOSTS.includes(new URL(url).hostname)) {
        expect(headers, url).toEqual({});
        continue;
      }
      const key = name === 'media-error-auth' ? WRONG_KEY : RECORDED_KEY;
      const posted = replays
        .find((entry) => entry.name === name)
        ?.replay.sent()
        .some((request) => request.url === url && request.method === 'POST');
      expect(headers, url).toEqual({
        accept: 'application/json',
        authorization: `Key ${key}`,
        ...(posted === true ? { 'content-type': 'application/json' } : {}),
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

  it('none holds an Authorization value, an output’s bytes, or a URL outside fal’s API but a placeholder', () => {
    for (const { name, text, frames } of recordings()) {
      expect(text.toLowerCase(), name).not.toContain('authorization');
      expect(text, name).not.toMatch(/"Key |Bearer /);
      expect(text, name).toContain('"keyed": true');
      const urls = JSON.stringify(frames).match(/https:\/\/[^"\\\s]+/g) ?? [];
      const foreign = urls.filter((url) => {
        const { hostname, pathname } = new URL(url);
        if (KEYED_HOSTS.includes(hostname) || hostname === 'docs.fal.ai') return false;
        return !(hostname === 'v3.fal.media' && pathname.startsWith('/files/recorded/'));
      });
      expect(foreign, name).toEqual([]);
      for (const frame of frames) {
        if ('response' in frame && frame.response.bytes !== undefined)
          expect(frame.response.body, name).toBeUndefined();
      }
    }
  });

  it('every keyed request went to fal’s API, and every other request is a download', () => {
    for (const { name, frames } of recordings()) {
      for (const { request } of frames) {
        expect(request.keyed, `${name} ${request.url}`).toBe(
          KEYED_HOSTS.includes(new URL(request.url).hostname),
        );
        if (!request.keyed) expect(request.method).toBe('GET');
      }
    }
  });
});
