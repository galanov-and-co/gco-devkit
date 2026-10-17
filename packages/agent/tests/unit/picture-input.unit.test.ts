// A picture part of `run()`'s input, checked before any harness sees it (P6): bytes carry a plain `image/*` media
// type, with no parameter, so nothing a host writes there can be read by an adapter as anything but a type.
import { describe, expect, it } from 'vitest';

import { isImageType } from '../../src/picture-type.js';
import { exact, fakeSetup } from '../fake/agent.js';

const BYTES = new Uint8Array([1, 2, 3]);

describe('the media type of a picture given as bytes', () => {
  it.each(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml', 'IMAGE/PNG'])(
    'takes %s',
    (mediaType) => {
      expect(isImageType(mediaType)).toBe(true);
    },
  );

  it.each([
    ['a link’s type', 'text/uri-list'],
    ['a type with a detail parameter', 'image/png;detail=high'],
    ['a type with any parameter', 'image/png; charset=utf-8'],
    ['a type that is no picture', 'application/octet-stream'],
    ['a type that carries data', 'image/png,AAAA'],
    ['a type with a space', 'image/png '],
    ['a type with a line break', 'image/png\nx'],
    ['a type with no subtype', 'image/'],
    ['an empty type', ''],
    ['no string', 7],
    ['nothing', undefined],
  ])('refuses %s', (_name, mediaType) => {
    expect(isImageType(mediaType)).toBe(false);
  });

  it.each([
    ['text/uri-list'],
    ['image/png;detail=high'],
    ['text/html,<p>'],
    ['application/octet-stream'],
  ])('run() refuses bytes typed %s as invalid, and no harness is started', (mediaType) => {
    const { agent, fake, logged } = fakeSetup();
    const run = () =>
      agent.run({
        input: [
          { type: 'text', text: 'look' },
          { type: 'image', mediaType, data: BYTES },
        ],
        model: exact(),
      });
    expect(run).toThrow(
      expect.objectContaining({
        kind: 'invalid',
        message:
          'input: image part 1 is bytes whose mediaType is not an image type with no parameter',
      }),
    );
    expect(fake.callsOf('start')).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('run() refuses bytes with no media type as before', () => {
    const { agent } = fakeSetup();
    const run = () =>
      agent.run({ input: [{ type: 'image', data: BYTES } as never], model: exact() });
    expect(run).toThrow(
      expect.objectContaining({
        kind: 'invalid',
        message: 'input: image part 0 is bytes with no mediaType',
      }),
    );
  });
});
