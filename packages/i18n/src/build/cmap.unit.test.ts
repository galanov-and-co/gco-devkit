import { describe, expect, it } from 'vitest';

import * as build from './index.js';
import { FontCmapError, codePointLabel, faceCoveringOnly, readCmap, uncoveredCharacters } from './cmap.js';

/** ASCII printable and Latin-1 letters: a Latin face that has no U+202F. */
const LATIN = [...Array.from({ length: 0x7f - 0x20 }, (_, i) => 0x20 + i), ...Array.from({ length: 0x100 - 0xa0 }, (_, i) => 0xa0 + i)];

/**
 * One face with a single Unicode subtable, written by hand: `cmap` header, one
 * encoding record (platform, encoding), and `subtable`.
 */
function faceWith(platform: number, encoding: number, subtable: number[]): Uint8Array {
  const cmapAt = 28;
  const bytes = new Uint8Array(cmapAt + 12 + subtable.length * 2);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x4f54544f);
  view.setUint16(4, 1);
  view.setUint32(12, 0x636d6170);
  view.setUint32(20, cmapAt);
  view.setUint16(cmapAt + 2, 1);
  view.setUint16(cmapAt + 4, platform);
  view.setUint16(cmapAt + 6, encoding);
  view.setUint32(cmapAt + 8, 12);
  subtable.forEach((word, i) => view.setUint16(cmapAt + 12 + i * 2, word & 0xffff));
  return bytes;
}

describe('readCmap', () => {
  it('reads a face’s format 4 and format 12 subtables, a supplementary-plane character included', () => {
    const codes = [...LATIN, 0x1f600];
    const covered = readCmap(faceCoveringOnly(codes));
    expect([...covered].sort((a, b) => a - b)).toEqual([...codes].sort((a, b) => a - b));
  });

  it('reads a format 4 segment that maps through glyphIdArray (idRangeOffset), skipping glyph 0', () => {
    // Two segments: 0x41..0x43 through glyphIdArray [5, 0, 7]; the 0xFFFF terminator.
    // Layout (words): format, length, language, segCountX2, searchRange, entrySelector, rangeShift,
    // endCode[2], pad, startCode[2], idDelta[2], idRangeOffset[2], glyphIdArray[3].
    const subtable = [4, 0, 0, 4, 4, 1, 0, 0x43, 0xffff, 0, 0x41, 0xffff, 0, 1, 4, 0, 5, 0, 7];
    subtable[1] = subtable.length * 2;
    expect([...readCmap(faceWith(3, 1, subtable))]).toEqual([0x41, 0x43]);
  });

  it('reads a format 12 group whose first glyph is .notdef as covering the rest of it', () => {
    const subtable = [12, 0, 0, 28, 0, 0, 0, 1, 0, 0x100, 0, 0x102, 0, 0];
    expect([...readCmap(faceWith(0, 4, subtable))]).toEqual([0x101, 0x102]);
  });

  it('ignores a subtable that is not Unicode, and refuses a face with no Unicode one', () => {
    const subtable = [12, 0, 0, 28, 0, 0, 0, 1, 0, 0x41, 0, 0x41, 0, 1];
    expect(() => readCmap(faceWith(1, 0, subtable))).toThrow('no Unicode subtable of format 4 or 12');
    expect(() => readCmap(faceWith(0, 5, subtable))).toThrow(FontCmapError);
  });

  it('refuses what is not one uncompressed face, never reading it as empty', () => {
    const of = (signature: string): Uint8Array => new TextEncoder().encode(`${signature}${'\0'.repeat(28)}`);
    expect(() => readCmap(of('ttcf'))).toThrow('a font collection');
    expect(() => readCmap(of('wOFF'))).toThrow('a WOFF file');
    expect(() => readCmap(of('wOF2'))).toThrow('a WOFF2 file');
    expect(() => readCmap(of('GIF8'))).toThrow('no OpenType signature');
    expect(() => readCmap(new Uint8Array([0, 1, 0, 0, 0, 0]))).toThrow('the face has no cmap table');
    expect(() => readCmap(faceCoveringOnly(LATIN).slice(0, 60))).toThrow('the file ends inside a table');
  });

  it('reads an ArrayBuffer and a view into a larger buffer alike', () => {
    const face = faceCoveringOnly([0x41, 0x42]);
    const padded = new Uint8Array(face.length + 8);
    padded.set(face, 8);
    expect([...readCmap(face.slice().buffer)]).toEqual([0x41, 0x42]);
    expect([...readCmap(padded.subarray(8))]).toEqual([0x41, 0x42]);
  });
});

describe('uncoveredCharacters', () => {
  const latin = readCmap(faceCoveringOnly(LATIN));

  it('finds French’s U+202F, from a catalog and from Intl, in a Latin face without it', () => {
    const french = ['Prêt ?', new Intl.NumberFormat('fr').format(1234567.891)];
    expect(french[1]).toContain(' ');
    expect(uncoveredCharacters(latin, french)).toEqual([0x202f]);
    expect(uncoveredCharacters(readCmap(faceCoveringOnly([...LATIN, 0x202f])), french)).toEqual([]);
  });

  it('reports each missing character once, in code point order, a supplementary one whole', () => {
    expect(uncoveredCharacters(latin, 'Ωmega 😀 Ω and Σ')).toEqual([0x3a3, 0x3a9, 0x1f600]);
  });

  it('never reports controls or default-ignorable characters: isolates, joiners, the pseudo sentinel', () => {
    expect(uncoveredCharacters(latin, '⁨x⁩\n\t‍⁣⁣️')).toEqual([]);
  });

  it('is exported from the build entry point, with a label for each code point', () => {
    expect(build.readCmap).toBe(readCmap);
    expect(build.uncoveredCharacters).toBe(uncoveredCharacters);
    expect(build.faceCoveringOnly).toBe(faceCoveringOnly);
    expect(codePointLabel(0x202f)).toBe('U+202F');
    expect(codePointLabel(0x41)).toBe('U+0041');
    expect(codePointLabel(0x1f600)).toBe('U+1F600');
  });
});

describe('faceCoveringOnly', () => {
  it('refuses what is not a code point', () => {
    expect(() => faceCoveringOnly([0x110000])).toThrow('is not a code point');
    expect(() => faceCoveringOnly([1.5])).toThrow('is not a code point');
  });

  it('writes a face with nothing mapped as readable and empty', () => {
    expect(readCmap(faceCoveringOnly([])).size).toBe(0);
  });
});
