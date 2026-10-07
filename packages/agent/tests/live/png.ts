// A PNG encoder for the live tier's reference images: 8-bit RGB, one IDAT, no dependency beyond `node:zlib`. The fal
// cases need a reference image of a known size in bytes, which a committed fixture cannot give for the size check.
import { crc32, deflateSync } from 'node:zlib';

export const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body) >>> 0, 8 + data.length);
  return out;
}

/** An RGB PNG of `width` × `height`; `pixel(x, y)` gives each pixel's three bytes. `level` is zlib's. */
export function encodePng(
  size: { readonly width: number; readonly height: number },
  pixel: (x: number, y: number) => readonly [number, number, number],
  level = 9,
): Uint8Array {
  const { width, height } = size;
  const row = 1 + width * 3;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      const at = y * row + 1 + x * 3;
      raw[at] = r;
      raw[at + 1] = g;
      raw[at + 2] = b;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(
    Buffer.concat([
      PNG_SIGNATURE,
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(raw, { level })),
      chunk('IEND', new Uint8Array(0)),
    ]),
  );
}

/** A small generator with a fixed seed (mulberry32): the same bytes on every run. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Whether `data` starts with the PNG signature. */
export const isPng = (data: Uint8Array): boolean =>
  PNG_SIGNATURE.every((byte, index) => data[index] === byte);
