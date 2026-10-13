// A picture's width and height from its first bytes, for the token counter (tokens.ts): PNG, JPEG, GIF and WebP,
// the formats a model reads. No picture is decoded.

export interface PictureSize {
  readonly width: number;
  readonly height: number;
}

const ascii = (data: Uint8Array, at: number, text: string): boolean =>
  [...text].every((char, index) => data[at + index] === char.charCodeAt(0));

const sized = (width: number, height: number): PictureSize | undefined =>
  width > 0 && height > 0 ? { width, height } : undefined;

/** A JPEG's frame header: the first SOF segment, past the segments before it. */
function jpegSize(data: Uint8Array, view: DataView): PictureSize | undefined {
  let at = 2;
  while (at + 9 <= data.length && data[at] === 0xff) {
    const marker = data[at + 1]!;
    // SOF0 to SOF15, but for the three that are tables and not frames (DHT, JPG, DAC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return sized(view.getUint16(at + 7), view.getUint16(at + 5));
    at += 2 + view.getUint16(at + 2);
  }
  return undefined;
}

/** A WebP's size, by the form its first chunk names: extended, lossy or lossless. */
function webpSize(data: Uint8Array, view: DataView): PictureSize | undefined {
  if (data.length >= 30 && ascii(data, 12, 'VP8X')) {
    const width = 1 + (data[24]! | (data[25]! << 8) | (data[26]! << 16));
    const height = 1 + (data[27]! | (data[28]! << 8) | (data[29]! << 16));
    return sized(width, height);
  }
  if (data.length >= 30 && ascii(data, 12, 'VP8 '))
    return sized(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
  if (data.length >= 25 && ascii(data, 12, 'VP8L')) {
    const packed = view.getUint32(21, true);
    return sized(1 + (packed & 0x3fff), 1 + ((packed >>> 14) & 0x3fff));
  }
  return undefined;
}

/** The size the picture's own header states, or undefined for bytes that are none of the four formats. */
export function pictureSize(data: Uint8Array): PictureSize | undefined {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length >= 24 && data[0] === 0x89 && ascii(data, 1, 'PNG') && ascii(data, 12, 'IHDR'))
    return sized(view.getUint32(16), view.getUint32(20));
  if (data.length >= 10 && (ascii(data, 0, 'GIF87a') || ascii(data, 0, 'GIF89a')))
    return sized(view.getUint16(6, true), view.getUint16(8, true));
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) return jpegSize(data, view);
  if (ascii(data, 0, 'RIFF') && ascii(data, 8, 'WEBP')) return webpSize(data, view);
  return undefined;
}
