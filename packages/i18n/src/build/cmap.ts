/**
 * Which characters a font face draws, read from its `cmap` table, and which of
 * a text's characters it does not.
 *
 * A character the declared face lacks is drawn by the platform's fallback face,
 * with that face's advance and metrics: French's U+202F NARROW NO-BREAK SPACE,
 * which `Intl` prints in every French number and a French catalog puts before
 * `?`, `!`, `:` and `;`, comes out as a wide gap on iOS when the app's Latin
 * face has no glyph for it. So a face is checked against every character a
 * locale prints, not only against the script it is said to cover.
 *
 * The reader takes an uncompressed OpenType or TrueType face (`.ttf`, `.otf`)
 * and the Unicode subtables of formats 4 and 12, the two every current face
 * carries. Anything else, a collection or a WOFF among them, throws: a face it
 * cannot read is never reported as covering nothing, or everything.
 */
import { I18nError } from '../shared/errors.js';

/** A face's file did not hold a `cmap` this reader can read. */
export class FontCmapError extends I18nError {
  constructor(message: string) {
    super(`Cannot read the face's character map: ${message}`);
    this.name = 'FontCmapError';
  }
}

const TRUETYPE = 0x00010000;
const OPENTYPE_CFF = 0x4f54544f; // 'OTTO'
const APPLE_TRUE = 0x74727565; // 'true'
const SIGNATURES: Readonly<Record<number, string>> = {
  0x74746366: 'a font collection (ttcf); pass one face',
  0x774f4646: 'a WOFF file; pass the uncompressed face',
  0x774f4632: 'a WOFF2 file; pass the uncompressed face',
};
const MAX_CODE_POINT = 0x10ffff;

/**
 * Whether an encoding record names a Unicode subtable: platform 0 (Unicode)
 * other than encoding 5, the variation sequences of format 14; platform 3
 * (Windows) encoding 1 (BMP) or 10 (full repertoire).
 */
function isUnicode(platform: number, encoding: number): boolean {
  return (platform === 0 && encoding !== 5) || (platform === 3 && (encoding === 1 || encoding === 10));
}

function format4(view: DataView, at: number, into: Set<number>): void {
  const segments = view.getUint16(at + 6) / 2;
  const ends = at + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const rangeOffsets = deltas + segments * 2;
  for (let i = 0; i < segments; i++) {
    const end = view.getUint16(ends + i * 2);
    const start = view.getUint16(starts + i * 2);
    const delta = view.getInt16(deltas + i * 2);
    const offsetAt = rangeOffsets + i * 2;
    const rangeOffset = view.getUint16(offsetAt);
    for (let code = start; code <= end && code !== 0xffff; code++) {
      let glyph: number;
      if (rangeOffset === 0) {
        glyph = (code + delta) & 0xffff;
      } else {
        const glyphAt = offsetAt + rangeOffset + (code - start) * 2;
        if (glyphAt + 2 > view.byteLength) throw new FontCmapError(`format 4 glyph index past the end of the file`);
        const raw = view.getUint16(glyphAt);
        glyph = raw === 0 ? 0 : (raw + delta) & 0xffff;
      }
      if (glyph !== 0) into.add(code);
    }
  }
}

function format12(view: DataView, at: number, into: Set<number>): void {
  const groups = view.getUint32(at + 12);
  for (let i = 0; i < groups; i++) {
    const group = at + 16 + i * 12;
    const start = view.getUint32(group);
    const end = view.getUint32(group + 4);
    const firstGlyph = view.getUint32(group + 8);
    if (end > MAX_CODE_POINT || start > end) {
      throw new FontCmapError(`format 12 group ${String(i)} spans ${String(start)}..${String(end)}`);
    }
    for (let code = start; code <= end; code++) {
      if (firstGlyph + (code - start) !== 0) into.add(code);
    }
  }
}

/**
 * The code points `face` maps to a glyph other than `.notdef`, the union of its
 * Unicode subtables of formats 4 and 12. Throws {@link FontCmapError} for a file
 * that is not an uncompressed single face, has no `cmap`, or has no Unicode
 * subtable of either format.
 */
export function readCmap(face: Uint8Array | ArrayBuffer): ReadonlySet<number> {
  const bytes = face instanceof Uint8Array ? face : new Uint8Array(face);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    const signature = view.getUint32(0);
    const refused = SIGNATURES[signature];
    if (refused !== undefined) throw new FontCmapError(`it is ${refused}`);
    if (signature !== TRUETYPE && signature !== OPENTYPE_CFF && signature !== APPLE_TRUE) {
      throw new FontCmapError(`no OpenType signature (0x${signature.toString(16).padStart(8, '0')})`);
    }
    const tables = view.getUint16(4);
    let cmap: number | undefined;
    for (let i = 0; i < tables; i++) {
      const record = 12 + i * 16;
      if (view.getUint32(record) === 0x636d6170 /* 'cmap' */) cmap = view.getUint32(record + 8);
    }
    if (cmap === undefined) throw new FontCmapError('the face has no cmap table');
    const covered = new Set<number>();
    let read = 0;
    const subtables = view.getUint16(cmap + 2);
    for (let i = 0; i < subtables; i++) {
      const record = cmap + 4 + i * 8;
      if (!isUnicode(view.getUint16(record), view.getUint16(record + 2))) continue;
      const at = cmap + view.getUint32(record + 4);
      const format = view.getUint16(at);
      if (format === 4) format4(view, at, covered);
      else if (format === 12) format12(view, at, covered);
      else continue;
      read += 1;
    }
    if (read === 0) throw new FontCmapError('no Unicode subtable of format 4 or 12');
    return covered;
  } catch (error) {
    if (error instanceof RangeError) throw new FontCmapError('the file ends inside a table');
    throw error;
  }
}

/** Characters no face is asked to draw: controls, and the default-ignorable ones (isolates, joiners, U+2063). */
const NOT_DRAWN = /^[\p{Cc}\p{Default_Ignorable_Code_Point}]$/u;

/**
 * The characters of `texts` that `face` does not cover, as code points in
 * ascending order, each once. Controls and default-ignorable characters (the
 * bidi isolates `t` wraps values in, joiners, the pseudo-locale sentinel) are
 * never reported: no face draws them.
 */
export function uncoveredCharacters(face: ReadonlySet<number>, texts: string | Iterable<string>): number[] {
  const missing = new Set<number>();
  for (const text of typeof texts === 'string' ? [texts] : texts) {
    for (const char of text) {
      const code = char.codePointAt(0) ?? 0;
      if (!face.has(code) && !NOT_DRAWN.test(char)) missing.add(code);
    }
  }
  return [...missing].sort((a, b) => a - b);
}

/** Sorted, distinct code points as runs `[first, last]`. */
function runsOf(codes: Iterable<number>): [number, number][] {
  const sorted = [...new Set(codes)].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (const code of sorted) {
    if (!Number.isInteger(code) || code < 0 || code > MAX_CODE_POINT) {
      throw new RangeError(`${String(code)} is not a code point`);
    }
    const last = runs.at(-1);
    if (last !== undefined && last[1] === code - 1) last[1] = code;
    else runs.push([code, code]);
  }
  return runs;
}

/**
 * A minimal face whose `cmap` maps exactly `codes`, each to a glyph of its own,
 * in a format 4 subtable (Windows BMP; the BMP code points) and a format 12 one
 * (Windows full repertoire). It holds no outlines: it is for tests of a
 * coverage check, a planted face that lacks a character, not for drawing.
 */
export function faceCoveringOnly(codes: Iterable<number>): Uint8Array {
  const runs = runsOf(codes);
  const firstGlyphs: number[] = [];
  let glyph = 1;
  for (const [first, last] of runs) {
    firstGlyphs.push(glyph);
    glyph += last - first + 1;
  }
  const bmp = runs.flatMap(([first, last], i) =>
    first > 0xfffe ? [] : [{ first, last: Math.min(last, 0xfffe), glyph: firstGlyphs[i] ?? 0 }],
  );
  const segments = bmp.length + 1;
  const power = 2 ** Math.floor(Math.log2(segments));
  const f4Length = 16 + segments * 8;
  const f12Length = 16 + runs.length * 12;
  const cmapAt = 12 + 16;
  const f4At = 4 + 2 * 8;
  const f12At = f4At + f4Length;
  const bytes = new Uint8Array(cmapAt + f12At + f12Length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, TRUETYPE);
  view.setUint16(4, 1);
  view.setUint32(12, 0x636d6170);
  view.setUint32(12 + 8, cmapAt);
  view.setUint32(12 + 12, f12At + f12Length);
  view.setUint16(cmapAt + 2, 2);
  view.setUint16(cmapAt + 4, 3);
  view.setUint16(cmapAt + 6, 1);
  view.setUint32(cmapAt + 8, f4At);
  view.setUint16(cmapAt + 12, 3);
  view.setUint16(cmapAt + 14, 10);
  view.setUint32(cmapAt + 16, f12At);
  const f4 = cmapAt + f4At;
  view.setUint16(f4, 4);
  view.setUint16(f4 + 2, f4Length);
  view.setUint16(f4 + 6, segments * 2);
  view.setUint16(f4 + 8, power * 2);
  view.setUint16(f4 + 10, Math.log2(power));
  view.setUint16(f4 + 12, segments * 2 - power * 2);
  const segment = (i: number, first: number, last: number, delta: number): void => {
    view.setUint16(f4 + 14 + i * 2, last);
    view.setUint16(f4 + 16 + segments * 2 + i * 2, first);
    view.setUint16(f4 + 16 + segments * 4 + i * 2, delta & 0xffff);
  };
  bmp.forEach(({ first, last, glyph: firstGlyph }, i) => segment(i, first, last, firstGlyph - first));
  segment(bmp.length, 0xffff, 0xffff, 1);
  const f12 = cmapAt + f12At;
  view.setUint16(f12, 12);
  view.setUint32(f12 + 4, f12Length);
  view.setUint32(f12 + 12, runs.length);
  runs.forEach(([first, last], i) => {
    view.setUint32(f12 + 16 + i * 12, first);
    view.setUint32(f12 + 20 + i * 12, last);
    view.setUint32(f12 + 24 + i * 12, firstGlyphs[i] ?? 0);
  });
  return bytes;
}

/** A code point as Unicode writes it: `U+202F`, `U+1F600`. */
export function codePointLabel(code: number): string {
  return `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
}
