// A media request as fal's endpoint takes it (src/providers/fal/input.ts): the prompt, the reference images as
// data URIs in `image_urls`, the size as `image_size` and the effort as `quality`; and what is refused with
// `invalid` before any request is sent.
import { describe, expect, it } from 'vitest';

import type { MediaRequest } from '../../src/contracts.js';
import { AgentError } from '../../src/errors.js';
import { falInput } from '../../src/providers/fal/input.js';
import { createFalMedia } from '../../src/providers/fal/media.js';
import { ENDPOINT, PIXEL, falDouble } from '../fake/fal-queue.js';

const ACCESS = { apiKey: 'a-key' };
const request = (input: MediaRequest['input'], rest: Partial<MediaRequest> = {}): MediaRequest => ({
  endpoint: ENDPOINT,
  input,
  ...rest,
});

/** Submits on a double, and answers the error's kind and message with the requests sent. */
async function refused(
  made: MediaRequest,
): Promise<{ kind: string; message: string; sent: number }> {
  const double = falDouble();
  const error: unknown = await createFalMedia({ fetch: double.fetch })
    .submit(ACCESS, made)
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  if (!(error instanceof AgentError)) throw new Error('the submit was not refused');
  return { kind: error.kind, message: error.message, sent: double.sent.length };
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const WEBP = new Uint8Array(
  [...'RIFF', 0, 0, 0, 0, ...'WEBP'].map((c) => (typeof c === 'string' ? c.charCodeAt(0) : c)),
);
const GIF = new Uint8Array([...'GIF89a'].map((c) => c.charCodeAt(0)));

describe('fal’s input mapping', () => {
  it('maps the prompt, the images, the size and the effort, and adds nothing', () => {
    const body = falInput(
      request({ prompt: 'Redraw it.', images: [PIXEL], size: 'square' }, { effort: 'low' }),
    );
    expect(body).toEqual({
      prompt: 'Redraw it.',
      image_urls: [`data:image/png;base64,${Buffer.from(PIXEL).toString('base64')}`],
      image_size: 'square',
      quality: 'low',
    });
  });

  it('a PNG reference becomes a `data:image/png;base64,` entry that decodes to the same bytes', () => {
    const [uri] = falInput(request({ prompt: 'p', images: [PIXEL] }))['image_urls'] as string[];
    expect(uri?.startsWith('data:image/png;base64,')).toBe(true);
    expect(new Uint8Array(Buffer.from(uri?.split(',')[1] ?? '', 'base64'))).toEqual(PIXEL);
  });

  it('a reference of megabytes keeps every byte', () => {
    const big = new Uint8Array(3_000_001);
    big.set(PIXEL);
    for (let at = PIXEL.length; at < big.length; at++) big[at] = (at * 31) % 251;
    const [uri] = falInput(request({ prompt: 'p', images: [big] }))['image_urls'] as string[];
    expect(Buffer.from(uri?.split(',')[1] ?? '', 'base64').equals(Buffer.from(big))).toBe(true);
  });

  it.each([
    ['image/jpeg', JPEG],
    ['image/webp', WEBP],
    ['image/gif', GIF],
  ])('names a reference’s type from its bytes: %s', (type, bytes) => {
    const [uri] = falInput(request({ prompt: 'p', images: [bytes] }))['image_urls'] as string[];
    expect(uri?.startsWith(`data:${type};base64,`)).toBe(true);
  });

  it('a size given as a width and a height goes as the object', () => {
    const body = falInput(
      request({ prompt: 'p', images: [PIXEL], size: { width: 1086, height: 1448 } }),
    );
    expect(body['image_size']).toEqual({ width: 1086, height: 1448 });
  });

  it('leaves out the size and the quality the caller did not give', () => {
    expect(Object.keys(falInput(request({ prompt: 'p', images: [PIXEL] }))).sort()).toEqual([
      'image_urls',
      'prompt',
    ]);
  });

  it.each(['low', 'medium', 'high', 'xhigh', 'max'] as const)(
    'the effort %s is the quality',
    (effort) => {
      expect(falInput(request({ prompt: 'p', images: [PIXEL] }, { effort }))['quality']).toBe(
        effort,
      );
    },
  );

  it('sixteen images go; seventeen are refused with `invalid` and zero requests', async () => {
    const images = (count: number): Uint8Array[] => Array.from({ length: count }, () => PIXEL);
    expect(falInput(request({ prompt: 'p', images: images(16) }))['image_urls']).toHaveLength(16);
    expect(await refused(request({ prompt: 'p', images: images(17) }))).toEqual({
      kind: 'invalid',
      message: `${ENDPOINT} takes at most 16 images; 17 were given`,
      sent: 0,
    });
  });

  it.each([
    ['without `images`', { prompt: 'p' }, 'images'],
    ['with no image in `images`', { prompt: 'p', images: [] }, 'images'],
    ['without `prompt`', { images: [PIXEL] }, 'prompt'],
    ['with an empty `prompt`', { prompt: '', images: [PIXEL] }, 'prompt'],
  ] as [string, MediaRequest['input'], string][])(
    'a sunburst/edit call %s is refused with `invalid` and zero requests',
    async (_, input, field) => {
      expect(await refused(request(input))).toEqual({
        kind: 'invalid',
        message: `${ENDPOINT} needs ${field}`,
        sent: 0,
      });
    },
  );

  it('a reference that is no PNG, JPEG, WebP or GIF is refused with `invalid` and zero requests', async () => {
    const made = request({ prompt: 'p', images: [new Uint8Array([1, 2, 3, 4])] });
    expect(await refused(made)).toMatchObject({ kind: 'invalid', sent: 0 });
  });

  it('a RIFF file that is not WebP is refused: the sniff reads the WEBP mark too', async () => {
    const riff = (mark: string): Uint8Array =>
      new Uint8Array([...Buffer.from('RIFF'), 36, 0, 0, 0, ...Buffer.from(mark), 1, 2, 3, 4]);
    expect(await refused(request({ prompt: 'p', images: [riff('WAVE')] }))).toMatchObject({
      kind: 'invalid',
      sent: 0,
    });
    const sent = falInput(request({ prompt: 'p', images: [riff('WEBP')] }))['image_urls'];
    expect((sent as string[])[0]).toMatch(/^data:image\/webp;base64,/);
  });

  it('an endpoint with no required fields listed takes what it is given', () => {
    expect(falInput(request({ prompt: 'p' }, { endpoint: 'some/other-model' }))).toEqual({
      prompt: 'p',
    });
  });
});
