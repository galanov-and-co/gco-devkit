// A media request as fal's endpoint takes it (src/providers/fal/input.ts): the prompt, the references' URLs in
// `image_urls`, the size as `image_size` and the effort as `quality`, with no `num_images`; a reference's type read
// from its bytes; and what is refused with `invalid` before any request is sent.
import { describe, expect, it } from 'vitest';

import type { MediaRequest } from '../../src/contracts.js';
import { AgentError } from '../../src/errors.js';
import { falInput, imageType } from '../../src/providers/fal/input.js';
import { createFalMedia } from '../../src/providers/fal/media.js';
import { ENDPOINT, PIXEL, falDouble } from '../fake/fal-queue.js';

const ACCESS = { apiKey: 'a-key' };
const LINK = 'https://files.example/ref.png';
const request = (input: MediaRequest['input'], rest: Partial<MediaRequest> = {}): MediaRequest => ({
  kind: 'image',
  endpoint: ENDPOINT,
  input,
  ...rest,
});

/** Submits on a double, and answers the error's kind, message and `sent` with the requests sent. */
async function refused(
  made: MediaRequest,
): Promise<{ kind: string; message: string; sent: number; unsent: boolean }> {
  const double = falDouble();
  const error: unknown = await createFalMedia({ fetch: double.fetch })
    .submit(ACCESS, made)
    .then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
  if (!(error instanceof AgentError)) throw new Error('the submit was not refused');
  return {
    kind: error.kind,
    message: error.message,
    sent: double.sent.length,
    unsent: error.sent === false,
  };
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const WEBP = new Uint8Array(
  [...'RIFF', 0, 0, 0, 0, ...'WEBP'].map((c) => (typeof c === 'string' ? c.charCodeAt(0) : c)),
);
const GIF = new Uint8Array([...'GIF89a'].map((c) => c.charCodeAt(0)));
const riff = (mark: string): Uint8Array =>
  new Uint8Array([...Buffer.from('RIFF'), 36, 0, 0, 0, ...Buffer.from(mark), 1, 2, 3, 4]);

describe('fal’s input mapping', () => {
  it('maps the prompt, the URLs, the size and the effort, and adds nothing: no num_images', () => {
    const body = falInput(
      request({ prompt: 'Redraw it.', images: [PIXEL], size: 'square' }, { effort: 'low' }),
      ['https://signed.example/a'],
    );
    expect(body).toEqual({
      prompt: 'Redraw it.',
      image_urls: ['https://signed.example/a'],
      image_size: 'square',
      quality: 'low',
    });
  });

  it('the URLs go in the order given', () => {
    const body = falInput(request({ prompt: 'p', images: [PIXEL, new URL(LINK)] }), [
      'https://a',
      LINK,
    ]);
    expect(body['image_urls']).toEqual(['https://a', LINK]);
  });

  it.each([
    ['image/png', PIXEL],
    ['image/jpeg', JPEG],
    ['image/webp', WEBP],
    ['image/gif', GIF],
  ])('names a reference’s type from its bytes: %s', (type, bytes) => {
    expect(imageType(bytes)).toBe(type);
  });

  it('a RIFF file that is not WebP has no type: the sniff reads the WEBP mark too', () => {
    expect(imageType(riff('WAVE'))).toBeUndefined();
    expect(imageType(riff('WEBP'))).toBe('image/webp');
  });

  it('a size given as a width and a height goes as the object', () => {
    const body = falInput(
      request({ prompt: 'p', images: [PIXEL], size: { width: 1086, height: 1448 } }),
      ['https://a'],
    );
    expect(body['image_size']).toEqual({ width: 1086, height: 1448 });
  });

  it('leaves out the size and the quality the caller did not give', () => {
    expect(
      Object.keys(falInput(request({ prompt: 'p', images: [PIXEL] }), ['https://a'])).sort(),
    ).toEqual(['image_urls', 'prompt']);
  });

  it.each(['low', 'medium', 'high', 'xhigh', 'max'] as const)(
    'the effort %s is the quality',
    (effort) => {
      expect(
        falInput(request({ prompt: 'p', images: [PIXEL] }, { effort }), ['https://a'])['quality'],
      ).toBe(effort);
    },
  );

  it('sixteen images go; seventeen are refused with `invalid`, sent: false and zero requests', async () => {
    const images = (count: number): URL[] => Array.from({ length: count }, () => new URL(LINK));
    const urls = (count: number): string[] => Array.from({ length: count }, () => LINK);
    expect(
      falInput(request({ prompt: 'p', images: images(16) }), urls(16))['image_urls'],
    ).toHaveLength(16);
    expect(await refused(request({ prompt: 'p', images: images(17) }))).toEqual({
      kind: 'invalid',
      message: `${ENDPOINT} takes at most 16 images; 17 were given`,
      sent: 0,
      unsent: true,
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
        unsent: true,
      });
    },
  );

  it('a reference that is no PNG, JPEG, WebP or GIF is refused with `invalid` and zero requests', async () => {
    for (const bytes of [new Uint8Array([1, 2, 3, 4]), riff('WAVE')])
      expect(await refused(request({ prompt: 'p', images: [bytes] }))).toMatchObject({
        kind: 'invalid',
        sent: 0,
        unsent: true,
      });
  });

  it('a link that is not https is refused, and never quoted', async () => {
    const secret = 'http://files.example/ref.png?token=s3cret';
    const answer = await refused(request({ prompt: 'p', images: [new URL(secret)] }));
    expect(answer).toMatchObject({ kind: 'invalid', sent: 0, unsent: true });
    expect(answer.message).not.toContain('s3cret');
    expect(answer.message).not.toContain('files.example');
  });

  it('falInput refuses what the check refuses', () => {
    expect(() => falInput(request({ prompt: 'p' }), [])).toThrow(AgentError);
  });

  it('an endpoint with no required fields listed takes what it is given', () => {
    expect(falInput(request({ prompt: 'p' }, { endpoint: 'some/other-model' }), [])).toEqual({
      prompt: 'p',
    });
  });
});
