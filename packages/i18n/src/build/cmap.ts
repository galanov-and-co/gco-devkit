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
