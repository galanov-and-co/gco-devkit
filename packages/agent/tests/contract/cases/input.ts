// Text and image input (RFC §10): the harness gets the run's input as given.
import { crc32, deflateSync } from 'node:zlib';
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { expectDone, runOn } from './common.js';

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A PNG of one colour, `size` pixels square. */
export function solidPng(size: number, [r, g, b]: readonly [number, number, number]): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.from(Array.from({ length: size }, () => [r, g, b]).flat()),
  ]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: size }, () => row)));
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', header),
      chunk('IDAT', pixels),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

export const inputCases: readonly ContractCase[] = [
  {
    name: 'input-text',
    kind: 'text',
    async run(ctx) {
      const input = 'Reply with exactly the word PONG and nothing else.';
      const done = expectDone(await runOn(ctx, { input, tooling: 'none' }));
      expect(done.text).toMatch(/PONG/);
      expect(ctx.seen.starts.map((start) => start.input)).toEqual([input]);
    },
  },
  {
    name: 'input-image',
    kind: 'text',
    async run(ctx) {
      const data = solidPng(16, [255, 0, 0]);
      const input = [
        {
          type: 'text',
          text: 'What single colour fills this image? Reply with one lowercase word.',
        },
        { type: 'image', mediaType: 'image/png', data },
      ] as const;
      const done = expectDone(await runOn(ctx, { input, tooling: 'none' }));
      expect(done.text.toLowerCase()).toMatch(/red/);
      expect(ctx.seen.starts[0]?.input).toEqual(input);
    },
  },
];
