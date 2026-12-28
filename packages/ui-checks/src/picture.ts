import { hash } from 'node:crypto';
import { diff } from 'node:util';
import { PNG } from 'pngjs';

/** A changed part of a picture. */
export interface Place {
  /** How many pixels changed. */
  pixels: number;
  /** `main`, then the branch, then the changed pixels in red. */
  picture: Buffer;
  /** The same three, each on its own. */
  parts: Buffer[];
  /** The same for the same change on another page, such as one in the header. */
  key: string;
}

/** Rows of a picture, on `main` and on the branch. */
interface Rows {
  before: [from: number, to: number];
  after: [from: number, to: number];
}

/** What is drawn around a changed part, in px. */
const MARGIN = 24;
/** Space between the three pictures of a place. */
const SPACE = 8;
/** Changes closer than this are one place. */
const NEAR = 64;
/** With more new rows than this, the page as a whole changed, such as its background. */
const WHOLE_PAGE = 1500;
const GREY = 0x888888ff;
const RED = 0xff0000ff;

const rowsOf = (png: PNG, [from, to]: [number, number]) =>
  png.data.subarray(from * png.width * 4, to * png.width * 4);
const pixel = (png: PNG, x: number, y: number) =>
  x < png.width && y >= 0 && y < png.height
    ? png.data.readUInt32BE((y * png.width + x) * 4)
    : undefined;

/** Finds every pixel that differs between two pictures, biggest place first. No tolerance: the same browser drew both. */
export function difference(main: Buffer, branch: Buffer): Place[] {
  const [before, after] = [PNG.sync.read(main), PNG.sync.read(branch)];
  return findRows(before, after)
    .map((rows) => draw(before, after, rows))
    .sort((a, b) => b.pixels - a.pixels);
}

/** Compares rows of pixels as `git diff` compares lines, so what only moved down isn't reported. */
function findRows(before: PNG, after: PNG): Rows[] {
  const hashes = (png: PNG) =>
    Array.from({ length: png.height }, (_, y) => hash('sha1', rowsOf(png, [y, y + 1])));
  const [old, now] = [hashes(before), hashes(after)];
  const known = new Set(old);
  if (now.filter((row) => !known.has(row)).length > WHOLE_PAGE)
    return [{ before: [0, before.height], after: [0, after.height] }];

  const places: Rows[] = [];
  let [a, b] = [0, 0];
  // 0 is a row both have, 1 one that only `main` has, -1 one that only the branch has.
  for (const [side] of diff(old, now)) {
    if (side !== 0) {
      let place = places.at(-1);
      if (!place || b - place.after[1] >= NEAR)
        places.push((place = { before: [a, a], after: [b, b] }));
      place.before[1] = side === 1 ? a + 1 : a;
      place.after[1] = side === -1 ? b + 1 : b;
    }
    if (side !== -1) a++;
    if (side !== 1) b++;
  }
  return places;
}

/** Cuts a place out of both pictures. Wide places are stacked, tall ones stand side by side. */
function draw(before: PNG, after: PNG, rows: Rows): Place {
  const [a, b] = [rows.before[0], rows.after[0]];
  const [rowsBefore, rowsAfter] = [rows.before[1] - a, rows.after[1] - b];
  const height = Math.max(rowsBefore, rowsAfter);
  const width = Math.max(before.width, after.width);
  const changed: [x: number, y: number][] = [];
  let [left, right] = [width, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const same =
        y < rowsBefore && y < rowsAfter && pixel(before, x, a + y) === pixel(after, x, b + y);
      if (same) continue;
      changed.push([x, y]);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
  }
  left = Math.max(0, left - MARGIN);
  const above = Math.min(MARGIN, a, b);
  const w = Math.min(width, right + 1 + MARGIN) - left;
  const h = above + height + MARGIN;
  const empty = (width: number, height: number) => {
    const png = new PNG({ width, height });
    for (let i = 0; i < png.data.length; i += 4) png.data.writeUInt32BE(GREY, i);
    return png;
  };
  const [main, branch, red] = [empty(w, h), empty(w, h), empty(w, h)];
  const paint = (png: PNG, [x, y]: [x: number, y: number], colour: number) =>
    png.data.writeUInt32BE(colour, (y * w + x) * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      paint(main, [x, y], pixel(before, left + x, a - above + y) ?? GREY);
      paint(branch, [x, y], pixel(after, left + x, b - above + y) ?? GREY);
    }
  }
  for (const [x, y] of changed) paint(red, [x - left, y + above], RED);
  const parts = [main, branch, red];
  const [dx, dy] = w > h ? [0, h + SPACE] : [w + SPACE, 0];
  const picture = empty(w + 2 * dx, h + 2 * dy);
  for (const [i, part] of parts.entries()) PNG.bitblt(part, picture, 0, 0, w, h, i * dx, i * dy);
  const key = hash('sha1', Buffer.concat([rowsOf(before, rows.before), rowsOf(after, rows.after)]));
  return {
    pixels: changed.length,
    picture: PNG.sync.write(picture),
    parts: parts.map((part) => PNG.sync.write(part)),
    key,
  };
}
