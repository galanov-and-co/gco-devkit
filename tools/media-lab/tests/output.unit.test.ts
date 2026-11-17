import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type * as NodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isMediaLabError } from '../src/errors.js';
import {
  MANIFEST_ALWAYS_WRITTEN_FIELDS,
  MANIFEST_FIELDS,
  MANIFEST_FILE_NAME,
  MANIFEST_REDUCIBLE_FIELDS,
  MANIFEST_VERSION,
  MANIFEST_WARNING,
  MAX_MANIFEST_RECORD_BYTES,
  ManifestRecordTooLargeError,
  MetadataStripError,
  appendManifestRecord,
  foldManifest,
  manifestPath,
  readManifest,
  reduceManifestRecord,
  runIdsInStudy,
  stripMetadata,
  summariseCost,
} from '../src/output.js';
import type { ManifestRecord } from '../src/output.js';
import type { OutputExt } from '../src/types.js';

/**
 * Steps 3.7 and 3.8 — byte-wise metadata stripping (contract §10) and the
 * manifest writer, `readManifest()` and its folds (contract §6).
 *
 * **No test here reads a real media file.** CI checks out LFS pointers rather
 * than content (phase-3-runner.md's QA note), so every PNG and JPEG below is
 * assembled byte by byte in this file. That is not a compromise: §10's rules
 * are container rules, so a hand-built container with a known chunk list is a
 * *stronger* fixture than a photograph — it can carry a `tEXt` chunk naming a
 * model, an `eXIf` block and an APNG control chunk at once, and the assertion
 * can name exactly which bytes must survive.
 *
 * "A stripped JPEG round-trips to identical pixels" is asserted without an
 * image library, as the phase requires: the entropy-coded scan from `SOS` to
 * the last byte is compared byte for byte against the input, which is a
 * stricter statement than pixel equality — identical scan bytes under identical
 * quantisation and Huffman tables decode to identical pixels by construction,
 * and it also catches a walker that re-emitted the scan rather than copying it.
 */

// ---------------------------------------------------------------------------
// PNG fixture construction
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The PNG CRC-32, built here so fixtures carry **real** CRCs. Contract §10's
 * whole argument for byte-wise removal is that "each PNG chunk carries its own
 * CRC, so removal needs no recomputation" — a fixture with fake CRCs could not
 * tell a copying implementation from a recomputing one.
 */
const CRC_TABLE = ((): Uint32Array => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function uint32be(value: number): Uint8Array {
  return Uint8Array.from([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

function ascii(text: string): Uint8Array {
  return Uint8Array.from([...text].map((character) => character.charCodeAt(0)));
}

/** One PNG chunk: length, type, data, CRC over type+data. */
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typed = concat([ascii(type), data]);
  return concat([uint32be(data.byteLength), typed, uint32be(crc32(typed))]);
}

function buildPng(chunks: readonly Uint8Array[]): Uint8Array {
  return concat([PNG_SIGNATURE, ...chunks]);
}

/** The chunk types a PNG carries, in file order. */
function pngChunkTypes(bytes: Uint8Array): string[] {
  const types: string[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = PNG_SIGNATURE.byteLength;
  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset);
    types.push(new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8)));
    offset += 12 + length;
  }
  return types;
}

/** Filler that is not itself a valid container, so a pass-through shows up. */
function filler(length: number, salt: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) bytes[i] = (i * 7 + salt) % 251;
  return bytes;
}

const IHDR = pngChunk('IHDR', concat([uint32be(8), uint32be(8), Uint8Array.from([8, 6, 0, 0, 0])]));

/**
 * Three `IDAT`s with distinguishable payloads, because real encoders split the
 * image data across several and **their order is the image**. A single-`IDAT`
 * fixture cannot tell a list-preserving implementation from one keyed by chunk
 * type, which would silently keep one of the three and reorder nothing visibly.
 */
const IDAT_PARTS = [
  pngChunk('IDAT', filler(512, 3)),
  pngChunk('IDAT', filler(384, 61)),
  pngChunk('IDAT', filler(256, 67)),
] as const;
const IDAT = IDAT_PARTS[0];
const IEND = pngChunk('IEND', new Uint8Array(0));

/**
 * A PNG carrying every kept chunk type and a representative of everything §10
 * removes — the two text forms, `eXIf`, `tIME`, the APNG control chunks and an
 * unknown future type the allowlist must drop without enumerating it.
 */
function pngWithMetadata(): Uint8Array {
  return buildPng([
    IHDR,
    pngChunk('gAMA', uint32be(45455)),
    pngChunk('cHRM', filler(32, 1)),
    pngChunk('sRGB', Uint8Array.from([0])),
    pngChunk('iCCP', concat([ascii('ICC profile\0'), Uint8Array.from([0]), filler(64, 5)])),
    pngChunk('cICP', Uint8Array.from([9, 16, 0, 1])),
    pngChunk('PLTE', filler(9, 2)),
    pngChunk('tRNS', Uint8Array.from([0, 128, 255])),
    pngChunk('tEXt', ascii('Software\0openai gpt-image-2')),
    pngChunk('iTXt', ascii('Comment\0\0\0\0generated by nano-banana-pro')),
    pngChunk('zTXt', concat([ascii('Source\0'), Uint8Array.from([0]), filler(16, 9)])),
    pngChunk('eXIf', filler(48, 11)),
    pngChunk('tIME', Uint8Array.from([0x07, 0xea, 8, 16, 12, 0, 0])),
    pngChunk('acTL', concat([uint32be(2), uint32be(0)])),
    pngChunk('fcTL', filler(26, 13)),
    ...IDAT_PARTS,
    pngChunk('fdAT', filler(64, 17)),
    pngChunk('zzZz', ascii('a chunk type invented after this tool was written')),
    IEND,
  ]);
}

// ---------------------------------------------------------------------------
// JPEG fixture construction
// ---------------------------------------------------------------------------

const SOI = Uint8Array.from([0xff, 0xd8]);
const EOI = Uint8Array.from([0xff, 0xd9]);

/** One marker segment: `FF <marker> <length includes these two bytes> <payload>`. */
function jpegSegment(marker: number, payload: Uint8Array): Uint8Array {
  const length = payload.byteLength + 2;
  return concat([Uint8Array.from([0xff, marker, (length >> 8) & 0xff, length & 0xff]), payload]);
}

/**
 * Entropy-coded scan data deliberately full of bytes a marker walk misreads:
 * a stuffed `FF 00`, a restart marker `FF D0`, and byte pairs that spell `FF
 * D8` (SOI) and `FF E1` (APP1/EXIF). Contract §10: "continuing past `SOS` is
 * the single most common way this task corrupts an image" — this is the fixture
 * that makes that failure visible instead of theoretical.
 */
function scanData(): Uint8Array {
  return concat([
    filler(64, 19),
    Uint8Array.from([0xff, 0x00, 0x3c, 0xff, 0xd0, 0x11, 0xff, 0x00]),
    Uint8Array.from([0xff, 0xd8, 0x55, 0xff, 0xe1, 0x00, 0x10, 0x45, 0x78, 0x69, 0x66]),
    filler(96, 23),
  ]);
}

const APP0 = jpegSegment(0xe0, concat([ascii('JFIF\0'), Uint8Array.from([1, 2, 0, 0, 72, 0, 72, 0, 0])]));
const APP2 = jpegSegment(0xe2, concat([ascii('ICC_PROFILE\0'), Uint8Array.from([1, 1]), filler(120, 29)]));
const APP14 = jpegSegment(0xee, concat([ascii('Adobe'), Uint8Array.from([0, 100, 0, 0, 0, 0, 1])]));
const APP1_EXIF = jpegSegment(0xe1, concat([ascii('Exif\0\0'), filler(96, 31)]));
const APP13 = jpegSegment(0xed, concat([ascii('Photoshop 3.0\0'), filler(48, 37)]));
const COM = jpegSegment(0xfe, ascii('created with bytedance seedream v5 pro'));
const DQT = jpegSegment(0xdb, concat([Uint8Array.from([0]), filler(64, 41)]));
const DHT = jpegSegment(0xc4, concat([Uint8Array.from([0]), filler(28, 43)]));
const SOF0 = jpegSegment(0xc0, Uint8Array.from([8, 0, 64, 0, 64, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]));
const SOS_HEADER = jpegSegment(0xda, Uint8Array.from([3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]));

/** A JPEG carrying the three kept `APPn` segments and everything §10 removes. */
function jpegWithMetadata(): Uint8Array {
  return concat([SOI, APP0, APP1_EXIF, APP2, APP13, APP14, COM, DQT, DHT, SOF0, SOS_HEADER, scanData(), EOI]);
}

/** The marker bytes of every segment before `SOS`, plus `SOS` itself. */
function jpegMarkersBeforeScan(bytes: Uint8Array): number[] {
  const markers: number[] = [];
  let offset = 2;
  while (offset + 4 <= bytes.byteLength) {
    const marker = bytes[offset + 1] ?? 0;
    markers.push(marker);
    if (marker === 0xda) return markers;
    offset += 2 + (((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0));
  }
  return markers;
}

function indexOfSequence(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.byteLength <= haystack.byteLength; i += 1) {
    for (let j = 0; j < needle.byteLength; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

/**
 * Contract §5's cache predicate, reimplemented here rather than imported: the
 * point of every husk fixture is that §5 **cannot** tell an image from a
 * header-only file, so the tests state §5's three checks in full — exists, size
 * over 1024, magic bytes match — and show the husk clearing all three. An
 * imported helper would hide the very thing being demonstrated.
 */
function clearsCachePredicate(bytes: Uint8Array, ext: 'png' | 'jpg'): boolean {
  const magic = ext === 'png' ? PNG_SIGNATURE : Uint8Array.from([0xff, 0xd8, 0xff]);

  return (
    bytes.byteLength > 1024 && magic.every((byte, index) => bytes[index] === byte)
  );
}

/**
 * Does a JPEG carry an actual **scan** — a well-formed `SOS` header with at
 * least one byte of entropy-coded data behind it — rather than merely an `SOS`
 * marker? Written independently of `src/output.ts`'s own check so the property
 * test below is a second opinion rather than a restatement.
 */
function carriesScan(bytes: Uint8Array): boolean {
  const at = indexOfSequence(bytes, Uint8Array.from([0xff, 0xda]));
  if (at < 0 || at + 4 > bytes.byteLength) return false;
  const length = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);

  return length >= 8 && bytes.byteLength > at + 2 + length;
}

/** Where the `SOS` marker starts — the point past which §10 copies verbatim. */
function scanStart(bytes: Uint8Array): number {
  const index = indexOfSequence(bytes, Uint8Array.from([0xff, 0xda]));
  expect(index).toBeGreaterThan(0);
  return index;
}

// ---------------------------------------------------------------------------
// Manifest fixtures
// ---------------------------------------------------------------------------

const RUN_A = '20260816-090000-a91f3c';
const RUN_B = '20260816-101500-b02e4d';
const KEY_1 = '1'.repeat(64);
const KEY_2 = '2'.repeat(64);

/**
 * A current-format record. `v` is **2** — contract §6, 2026-08-16: "`v` is 2 as
 * of 2026-08-16, raised from 1 when `accepted` and `error` were added; a field
 * addition raises it, so the version answers 'which fields should this record
 * have' rather than being decorative." The factory reads it from the module so
 * a future bump cannot leave these fixtures describing a version nobody writes.
 */
function record(overrides: Partial<ManifestRecord> = {}): ManifestRecord {
  return {
    v: MANIFEST_VERSION,
    tool: 'media-lab@0f1e2d3c4b5a69788796a5b4c3d2e1f001234567',
    gitSha: '89abcdef0123456789abcdef0123456789abcdef',
    runId: RUN_A,
    requestKey: KEY_1,
    endpoint: 'openai/gpt-image-2/edit',
    armId: 'gpt-image-2',
    subjectId: 'S1',
    replicate: 0,
    prompt: 'a portrait of Ada in gouache',
    params: { quality: 'high', name: 'Ada' },
    referenceHashes: ['a'.repeat(64), 'b'.repeat(64)],
    seed: 1234567,
    file: `out/objects/${KEY_1}.png`,
    billableUnits: 2,
    costUsd: 0.219,
    ms: 8123,
    attempts: 1,
    refusalExhausted: false,
    accepted: true,
    error: null,
    outcome: 'ok',
    at: '2026-08-16T09:00:12.000Z',
    ...overrides,
  };
}

let studyDir = '';

beforeEach(() => {
  studyDir = mkdtempSync(path.join(tmpdir(), 'media-lab-output-'));
});

afterEach(() => {
  if (studyDir !== '') rmSync(studyDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Collects the warnings a lenient read emits, in order. */
function warnings(): { sink: (message: string) => void; seen: string[] } {
  const seen: string[] = [];
  return { sink: (message: string): void => void seen.push(message), seen };
}

function writeManifest(runId: string, lines: readonly string[]): string {
  const file = manifestPath({ studyDir, runId });
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, lines.length === 0 ? '' : `${lines.join('\n')}\n`, 'utf8');
  return file;
}

// ---------------------------------------------------------------------------
// Contract §10 — metadata stripping
// ---------------------------------------------------------------------------

describe('stripMetadata over PNG (contract §10)', () => {
  it('keeps the structural and colour chunks and drops everything else', () => {
    const stripped = stripMetadata({ bytes: pngWithMetadata(), ext: 'png' });

    expect(pngChunkTypes(stripped)).toStrictEqual([
      'IHDR',
      'gAMA',
      'cHRM',
      'sRGB',
      'iCCP',
      'cICP',
      'PLTE',
      'tRNS',
      'IDAT',
      'IDAT',
      'IDAT',
      'IEND',
    ]);
  });

  it('keeps every IDAT, in source order', () => {
    // Real encoders split the image data across several IDATs and their order
    // *is* the image. An implementation keyed by chunk type would keep one and
    // lose the rest, producing a file that still parses and still renders —
    // wrongly.
    const stripped = stripMetadata({ bytes: pngWithMetadata(), ext: 'png' });
    const offsets = IDAT_PARTS.map((part) => indexOfSequence(stripped, part));

    expect(offsets.every((offset) => offset > 0)).toBe(true);
    expect([...offsets].sort((a, b) => a - b)).toStrictEqual(offsets);
  });

  it('carries no text chunk, no eXIf and no chunk naming a model', () => {
    const stripped = stripMetadata({ bytes: pngWithMetadata(), ext: 'png' });
    const asText = new TextDecoder('latin1').decode(stripped);

    for (const type of ['tEXt', 'iTXt', 'zTXt', 'eXIf', 'tIME', 'acTL', 'fcTL', 'fdAT']) {
      expect(pngChunkTypes(stripped)).not.toContain(type);
    }
    // The blind-grading constraint asserted on **bytes**, not on chunk names: a
    // path-only or type-only assertion passes green while the identity sits in
    // the file (phase-3-runner.md, "Metadata stripping").
    expect(asText).not.toContain('gpt-image-2');
    expect(asText).not.toContain('nano-banana-pro');
  });

  it('drops an unknown future chunk type without enumerating it', () => {
    // The allowlist's whole point (contract §10): a chunk type invented after
    // this tool was written goes, with no code change.
    expect(pngChunkTypes(pngWithMetadata())).toContain('zzZz');
    expect(pngChunkTypes(stripMetadata({ bytes: pngWithMetadata(), ext: 'png' }))).not.toContain('zzZz');
  });

  it('copies kept chunks byte for byte, CRCs included — never re-encoding', () => {
    const stripped = stripMetadata({ bytes: pngWithMetadata(), ext: 'png' });

    // Each kept chunk, including its original CRC, appears verbatim. That is
    // what "removal needs no recomputation" means, asserted rather than assumed.
    for (const chunk of [IHDR, IDAT, IEND]) {
      expect(indexOfSequence(stripped, chunk)).toBeGreaterThanOrEqual(0);
    }
    expect(stripped.subarray(0, 8)).toStrictEqual(PNG_SIGNATURE);
  });

  it('keeps a PNG that already carries nothing removable byte-identical', () => {
    const clean = buildPng([IHDR, pngChunk('sRGB', Uint8Array.from([0])), IDAT, IEND]);

    expect(stripMetadata({ bytes: clean, ext: 'png' })).toStrictEqual(clean);
  });

  it('stops at IEND and drops anything appended after it', () => {
    // A trailer past IEND is an unenumerated place to carry metadata, and it is
    // also where a walker that kept going would fail loudly on a file that is
    // otherwise strippable — discarding a cell that was already paid for.
    const trailered = concat([
      buildPng([IHDR, IDAT, IEND]),
      ascii('Generated by openai gpt-image-2'),
    ]);
    const stripped = stripMetadata({ bytes: trailered, ext: 'png' });

    expect(new TextDecoder('latin1').decode(stripped)).not.toContain('gpt-image-2');
    expect(stripped).toStrictEqual(buildPng([IHDR, IDAT, IEND]));
  });

  it('refuses the IHDR + IEND husk contract §10 names, which clears §5 on every axis', () => {
    // §10, amended: "a PNG of `IHDR + IEND` … clears every gate and is stored,
    // served and graded forever as an unrenderable paid object. The stripper
    // therefore asserts its output carries image data: `IDAT` for PNG."
    //
    // The assertion is written the way §10's JPEG side is: the husk is first
    // shown to satisfy contract §5's predicate on *every* axis — it exists, it
    // is over the 1024-byte floor, and its first eight bytes are the PNG magic
    // — so nothing downstream could catch it. `writeObject` would store it and
    // `isCached` would serve it forever, to the sheet and to a blind grader.
    const husk = buildPng([
      IHDR,
      pngChunk('iCCP', concat([ascii('ICC profile\0'), Uint8Array.from([0]), filler(4000, 89)])),
      IEND,
    ]);
    expect(husk.byteLength).toBeGreaterThan(1024);
    expect(husk.subarray(0, 8)).toStrictEqual(PNG_SIGNATURE);

    expect(() => stripMetadata({ bytes: husk, ext: 'png' })).toThrow(MetadataStripError);
    expect(() => stripMetadata({ bytes: husk, ext: 'png' })).toThrow(/IDAT/);
  });

  it('refuses a PNG whose only IDAT is empty — an empty zlib stream is no image', () => {
    // The husk one step subtler than §10's: an `IDAT` is present, so an
    // assertion asked only "is there an IDAT chunk" passes, and the emitted
    // file still decodes to nothing. Requiring image *data* is what closes it.
    const empty = buildPng([IHDR, pngChunk('IDAT', new Uint8Array(0)), IEND]);

    expect(() => stripMetadata({ bytes: empty, ext: 'png' })).toThrow(/IDAT/);
  });

  it('refuses a PNG whose IDATs sit after IEND, where the walk cannot emit them', () => {
    // The regression shape that matters, and the reason the assertion is made
    // on the **emitted** bytes rather than on the input: the input carries a
    // perfectly good 512-byte IDAT, so an input-shaped check ("this file has
    // image data") passes — while the walk stops at IEND and emits a husk.
    const misordered = concat([buildPng([IHDR, IEND]), IDAT]);

    expect(indexOfSequence(misordered, IDAT)).toBeGreaterThan(0);
    expect(() => stripMetadata({ bytes: misordered, ext: 'png' })).toThrow(/IDAT/);
  });

  it('emits image data whenever it emits anything at all', () => {
    // The property behind the three refusals above, asserted over every PNG
    // this file strips successfully: what comes out always carries a non-empty
    // IDAT. It is the positive half of §10's assertion — a walk that quietly
    // stopped keeping IDATs would keep every refusal green and fail here.
    for (const source of [
      pngWithMetadata(),
      buildPng([IHDR, pngChunk('sRGB', Uint8Array.from([0])), IDAT, IEND]),
      concat([buildPng([IHDR, IDAT, IEND]), ascii('trailing bytes')]),
    ]) {
      const types = pngChunkTypes(stripMetadata({ bytes: source, ext: 'png' }));
      expect(types).toContain('IDAT');
    }
  });

  it('fails loudly on a PNG that has no IEND at all', () => {
    expect(() => stripMetadata({ bytes: buildPng([IHDR, IDAT]), ext: 'png' })).toThrow(MetadataStripError);
  });

  it('fails loudly on a truncated chunk rather than emitting a half file', () => {
    const truncated = pngWithMetadata().subarray(0, 40);

    expect(() => stripMetadata({ bytes: truncated, ext: 'png' })).toThrow(MetadataStripError);
  });

  it('fails loudly when the bytes are not a PNG at all', () => {
    expect(() => stripMetadata({ bytes: jpegWithMetadata(), ext: 'png' })).toThrow(/PNG/);
  });

  it('fails loudly on a chunk length that overflows the file', () => {
    // The header guard sees eight readable bytes and passes; only the length
    // guard catches a chunk claiming 4 GB of data inside a 600-byte file.
    const absurd = concat([
      PNG_SIGNATURE,
      IHDR,
      uint32be(0xffffffff),
      ascii('IDAT'),
      filler(16, 71),
    ]);

    expect(() => stripMetadata({ bytes: absurd, ext: 'png' })).toThrow(/runs past the end/);
  });
});

describe('stripMetadata over JPEG (contract §10)', () => {
  it('keeps APP0, APP2 and APP14 and drops every other APPn and COM', () => {
    const stripped = stripMetadata({ bytes: jpegWithMetadata(), ext: 'jpg' });

    expect(jpegMarkersBeforeScan(stripped)).toStrictEqual([
      0xe0, // APP0 — JFIF density
      0xe2, // APP2 — ICC profile
      0xee, // APP14 — Adobe colour transform
      0xdb, // DQT
      0xc4, // DHT
      0xc0, // SOF0
      0xda, // SOS
    ]);
  });

  it('carries no EXIF and no COM generator string', () => {
    const stripped = stripMetadata({ bytes: jpegWithMetadata(), ext: 'jpg' });
    const header = new TextDecoder('latin1').decode(stripped.subarray(0, scanStart(stripped)));

    expect(header).not.toContain('Exif');
    expect(header).not.toContain('Photoshop');
    expect(header).not.toContain('seedream');
    expect(indexOfSequence(stripped, COM)).toBe(-1);
    expect(indexOfSequence(stripped, APP1_EXIF)).toBe(-1);
  });

  it('keeps the ICC profile — dropping it would change what the grader sees', () => {
    const stripped = stripMetadata({ bytes: jpegWithMetadata(), ext: 'jpg' });

    expect(indexOfSequence(stripped, APP2)).toBeGreaterThan(0);
    expect(indexOfSequence(stripped, APP14)).toBeGreaterThan(0);
    expect(indexOfSequence(stripped, APP0)).toBeGreaterThan(0);
  });

  it('stops the walk at SOS and copies the scan to EOI verbatim', () => {
    const source = jpegWithMetadata();
    const stripped = stripMetadata({ bytes: source, ext: 'jpg' });

    // The round-trip assertion, made without an image library: the
    // entropy-coded scan is byte-identical, and the quantisation and Huffman
    // tables that decode it are intact above — so the pixels are identical by
    // construction. The scan deliberately contains FF D8 and FF E1 pairs; a
    // walker that continued past SOS would have eaten them as segments.
    expect(stripped.subarray(scanStart(stripped))).toStrictEqual(source.subarray(scanStart(source)));
    expect(indexOfSequence(stripped, DQT)).toBeGreaterThan(0);
    expect(indexOfSequence(stripped, DHT)).toBeGreaterThan(0);
    expect(indexOfSequence(stripped, SOF0)).toBeGreaterThan(0);
  });

  it('preserves the scan even when it ends without an EOI marker', () => {
    const source = concat([SOI, APP0, COM, DQT, SOS_HEADER, scanData()]);
    const stripped = stripMetadata({ bytes: source, ext: 'jpg' });

    expect(stripped.subarray(scanStart(stripped))).toStrictEqual(source.subarray(scanStart(source)));
    expect(indexOfSequence(stripped, COM)).toBe(-1);
  });

  it('tolerates 0xFF fill bytes between segments', () => {
    const source = concat([SOI, Uint8Array.from([0xff, 0xff]), APP0, COM, DQT, SOS_HEADER, scanData(), EOI]);
    const stripped = stripMetadata({ bytes: source, ext: 'jpg' });

    expect(indexOfSequence(stripped, COM)).toBe(-1);
    expect(indexOfSequence(stripped, APP0)).toBeGreaterThan(0);
  });

  it('fails loudly on a segment whose length runs past the end of the file', () => {
    const source = concat([SOI, APP0, jpegSegment(0xed, filler(16, 47)).subarray(0, 6)]);

    expect(() => stripMetadata({ bytes: source, ext: 'jpg' })).toThrow(MetadataStripError);
  });

  it('fails loudly when the bytes are not a JPEG at all', () => {
    expect(() => stripMetadata({ bytes: pngWithMetadata(), ext: 'jpg' })).toThrow(/JPEG/);
  });

  it('refuses a JPEG that reaches EOI without ever carrying a scan', () => {
    // The defect this test exists for: returning `SOI …segments… EOI` here
    // emits a file that opens FF D8 FF and — with a 4 KB ICC profile aboard —
    // clears contract §5's predicate on *every* axis: it exists, it is over the
    // 1024-byte floor, and its magic bytes match. `writeObject` would store it
    // and `isCached` would serve that unrenderable object forever, for a cell
    // that was paid for. There is no scan, so there is no image.
    const noScan = concat([SOI, jpegSegment(0xe2, filler(4000, 59)), COM, EOI]);
    expect(noScan.byteLength).toBeGreaterThan(1024);
    expect([noScan[0], noScan[1], noScan[2]]).toStrictEqual([0xff, 0xd8, 0xff]);

    expect(() => stripMetadata({ bytes: noScan, ext: 'jpg' })).toThrow(/start-of-scan/);
    // §10 names this container as `SOI + segments + EOI`, and classifies the
    // refusal as the container being unwalkable rather than unhandled — an
    // `unhandled-container` reason here would tell the operator to add a
    // descriptor format that already exists.
    let thrown: unknown;
    try {
      stripMetadata({ bytes: noScan, ext: 'jpg' });
    } catch (error) {
      thrown = error;
    }
    expect((thrown as MetadataStripError).reason).toBe('malformed-container');
  });

  it('refuses a scanless JPEG even when a stray FF DA follows the EOI', () => {
    // The longer route to the same defect, and the reason `EOI` is refused on
    // the marker rather than walked past: with `EOI` treated as a standalone
    // marker the walk continued into the trailing bytes, a stray `FF DA` fired
    // the SOS branch, and `SOI …segments… EOI …trailer` was emitted — a
    // scanless file that clears §5's predicate on every axis, stored by
    // `writeObject` and served by `isCached` forever.
    const trailing = concat([
      SOI,
      jpegSegment(0xe2, filler(4000, 59)),
      EOI,
      Uint8Array.from([0xff, 0xda, 0x00, 0x08, 1, 1, 0x00, 0, 63, 0]),
      filler(160, 73),
    ]);
    expect(trailing.byteLength).toBeGreaterThan(1024);
    expect([trailing[0], trailing[1], trailing[2]]).toStrictEqual([0xff, 0xd8, 0xff]);

    expect(() => stripMetadata({ bytes: trailing, ext: 'jpg' })).toThrow(/EOI marker/);
  });

  it('never inspects an EOI that sits after SOS', () => {
    // `EOI` is only a refusal *before* the scan. Inside the entropy-coded data
    // an `FF D9` is just two bytes, and the verbatim copy must carry it — along
    // with everything after it — untouched.
    const scanWithEoiInside = concat([
      filler(32, 79),
      Uint8Array.from([0xff, 0x00, 0xff, 0xd9, 0x42]),
      filler(48, 83),
    ]);
    const source = concat([SOI, APP0, COM, DQT, SOS_HEADER, scanWithEoiInside, EOI]);
    const stripped = stripMetadata({ bytes: source, ext: 'jpg' });

    expect(stripped.subarray(scanStart(stripped))).toStrictEqual(source.subarray(scanStart(source)));
    expect(indexOfSequence(stripped, COM)).toBe(-1);
  });

  it('keeps standalone TEM and RSTn markers, which carry no length', () => {
    // Read as length-carrying, the two bytes after one of these are consumed as
    // a segment length — a mis-walk that silently swallows the segment behind
    // it, which on this fixture would be the DQT the scan needs to decode.
    const source = concat([
      SOI,
      Uint8Array.from([0xff, 0x01]),
      COM,
      Uint8Array.from([0xff, 0xd3]),
      DQT,
      SOS_HEADER,
      scanData(),
      EOI,
    ]);
    const stripped = stripMetadata({ bytes: source, ext: 'jpg' });

    expect(indexOfSequence(stripped, Uint8Array.from([0xff, 0x01]))).toBeGreaterThan(0);
    expect(indexOfSequence(stripped, DQT)).toBeGreaterThan(0);
    expect(indexOfSequence(stripped, COM)).toBe(-1);
    expect(stripped.subarray(scanStart(stripped))).toStrictEqual(source.subarray(scanStart(source)));
  });

  it('refuses a bare SOS marker at end of file — the truncated-download husk', () => {
    // The third form of §10's husk, and the most reachable of the three: a CDN
    // download cut short mid-transfer ends exactly here. There is an `SOS`
    // *marker* and no `SOS` *scan*, and §10 asks for the scan.
    const bare = concat([SOI, jpegSegment(0xe2, filler(2000, 101)), Uint8Array.from([0xff, 0xda])]);

    expect(clearsCachePredicate(bare, 'jpg')).toBe(true);
    expect(carriesScan(bare)).toBe(false);
    expect(() => stripMetadata({ bytes: bare, ext: 'jpg' })).toThrow(MetadataStripError);
  });

  it('refuses a complete SOS header with no entropy-coded data behind it', () => {
    // One byte subtler: the scan header is present and well-formed, so a check
    // that parsed the header and stopped would pass it. There is no scan data,
    // so there is no image — the JPEG counterpart of the empty-`IDAT` PNG the
    // PNG side already refuses.
    const headerOnly = concat([SOI, jpegSegment(0xe2, filler(2000, 103)), SOS_HEADER]);

    expect(clearsCachePredicate(headerOnly, 'jpg')).toBe(true);
    expect(carriesScan(headerOnly)).toBe(false);
    expect(() => stripMetadata({ bytes: headerOnly, ext: 'jpg' })).toThrow(/entropy-coded/);
  });

  it('refuses an SOS header whose declared length runs past the end of the file', () => {
    const overlong = concat([
      SOI,
      jpegSegment(0xe2, filler(2000, 107)),
      Uint8Array.from([0xff, 0xda, 0x40, 0x00]),
      filler(8, 109),
    ]);

    expect(clearsCachePredicate(overlong, 'jpg')).toBe(true);
    expect(() => stripMetadata({ bytes: overlong, ext: 'jpg' })).toThrow(MetadataStripError);
  });

  it('accepts a scan of exactly one entropy byte — the boundary, not one past it', () => {
    // The refusals above must not become a licence to discard a paid cell whose
    // scan is merely tiny. One byte behind a well-formed header is a scan.
    const minimal = concat([SOI, APP0, DQT, SOS_HEADER, Uint8Array.from([0x42])]);

    expect(carriesScan(minimal)).toBe(true);
    expect(() => stripMetadata({ bytes: minimal, ext: 'jpg' })).not.toThrow();
  });

  it('fails loudly on a segment declaring a length under 2', () => {
    // A declared length of 0 or 1 cannot even cover its own length bytes, and
    // walking it would advance backwards or not at all.
    const source = concat([SOI, Uint8Array.from([0xff, 0xed, 0x00, 0x01]), DQT, SOS_HEADER, scanData()]);

    expect(() => stripMetadata({ bytes: source, ext: 'jpg' })).toThrow(/length of 1/);
  });
});

describe('what stripMetadata emits, over every input (contract §5, §10)', () => {
  /**
   * The property behind every husk refusal, stated once and checked against
   * inputs nobody chose by hand: **stripping either refuses, or emits bytes
   * that carry image data.** Never a third thing.
   *
   * The inputs are every prefix of a real container. That is deliberate: a
   * truncated download is the failure mode §10's husk rule exists for, and a
   * prefix sweep reaches the exact byte boundaries a hand-written fixture is
   * chosen to miss — including the one that ends immediately after `FF DA`,
   * which is the defect three hand-written husk tests and 82 green assertions
   * did not catch. A test written this way does not need to be told which husk
   * to look for.
   */
  it('either refuses or emits a JPEG carrying a real scan — for every prefix of one', () => {
    const source = jpegWithMetadata();
    let emitted = 0;

    for (let length = 0; length <= source.byteLength; length += 1) {
      const prefix = source.subarray(0, length);
      let output: Uint8Array | null = null;
      try {
        output = stripMetadata({ bytes: prefix, ext: 'jpg' });
      } catch (error) {
        expect(error).toBeInstanceOf(MetadataStripError);
        continue;
      }

      emitted += 1;
      // What was emitted is a scan-carrying JPEG — checked with this file's own
      // independent reader, not with the module's.
      expect(carriesScan(output)).toBe(true);
      expect([output[0], output[1]]).toStrictEqual([0xff, 0xd8]);
    }

    // The property is worthless if nothing ever succeeds: the tail prefixes do.
    expect(emitted).toBeGreaterThan(0);
  });

  it('either refuses or emits a PNG carrying image data — for every prefix of one', () => {
    const source = pngWithMetadata();
    let emitted = 0;

    for (let length = 0; length <= source.byteLength; length += 1) {
      let output: Uint8Array | null = null;
      try {
        output = stripMetadata({ bytes: source.subarray(0, length), ext: 'png' });
      } catch (error) {
        expect(error).toBeInstanceOf(MetadataStripError);
        continue;
      }

      emitted += 1;
      expect(pngChunkTypes(output)).toContain('IDAT');
      expect(output.subarray(0, 8)).toStrictEqual(PNG_SIGNATURE);
    }

    expect(emitted).toBeGreaterThan(0);
  });

  it('emits nothing at all for a husk that would clear §5’s predicate', () => {
    // The negative direction, over every husk this file knows: each input is
    // first shown to satisfy §5 on every axis — so no gate downstream could
    // catch it — and then shown to produce no bytes whatsoever. A refusal is
    // the only outcome that keeps an unrenderable paid object out of the store.
    const husks: readonly { name: string; bytes: Uint8Array; ext: 'png' | 'jpg' }[] = [
      {
        name: 'PNG IHDR + IEND',
        ext: 'png',
        bytes: buildPng([
          IHDR,
          pngChunk('iCCP', concat([ascii('ICC profile\0'), Uint8Array.from([0]), filler(4000, 89)])),
          IEND,
        ]),
      },
      {
        name: 'PNG with an empty IDAT',
        ext: 'png',
        bytes: buildPng([
          IHDR,
          pngChunk('iCCP', concat([ascii('ICC profile\0'), Uint8Array.from([0]), filler(4000, 91)])),
          pngChunk('IDAT', new Uint8Array(0)),
          IEND,
        ]),
      },
      { name: 'JPEG SOI + segments + EOI', ext: 'jpg', bytes: concat([SOI, jpegSegment(0xe2, filler(4000, 59)), COM, EOI]) },
      { name: 'JPEG bare SOS at EOF', ext: 'jpg', bytes: concat([SOI, jpegSegment(0xe2, filler(2000, 101)), Uint8Array.from([0xff, 0xda])]) },
      { name: 'JPEG SOS header with no scan data', ext: 'jpg', bytes: concat([SOI, jpegSegment(0xe2, filler(2000, 103)), SOS_HEADER]) },
    ];

    for (const husk of husks) {
      expect(clearsCachePredicate(husk.bytes, husk.ext), husk.name).toBe(true);
      expect(() => stripMetadata({ bytes: husk.bytes, ext: husk.ext }), husk.name).toThrow(MetadataStripError);
    }
  });
});

describe('stripMetadata over an unhandled container (contract §5, §10)', () => {
  it('refuses webp, which §5 reserves until §10 handles the container', () => {
    const webp = concat([ascii('RIFF'), uint32be(64), ascii('WEBPVP8 '), filler(48, 53)]);

    // `webp` is not an `OutputExt` today, so this is the shape of a descriptor
    // that declared one anyway. It must fail loudly rather than pass bytes
    // through — otherwise "carries no provider metadata" passes green on an
    // unstripped file.
    expect(() => stripMetadata({ bytes: webp, ext: 'webp' as OutputExt })).toThrow(MetadataStripError);
  });

  it('refuses empty bytes', () => {
    expect(() => stripMetadata({ bytes: new Uint8Array(0), ext: 'png' })).toThrow(MetadataStripError);
  });

  it('throws a plain Error, not a MediaLabError at exit 3', () => {
    // Contract §1's exit-3 table is closed at thirteen codes and none covers a
    // container this tool cannot strip. It is a descriptor/vendor defect
    // surfacing mid-run, so it takes the same posture as cache.ts's short
    // write: a plain throw the runner records as that cell's `error` outcome.
    let thrown: unknown;
    try {
      stripMetadata({ bytes: new Uint8Array(0), ext: 'png' });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(isMediaLabError(thrown)).toBe(false);
  });

  it('retains none of the unstripped bytes when it refuses', () => {
    // Contract §6: "Stripping failure discards the bytes… the unstripped
    // provider bytes are **not** retained for diagnosis: retaining them
    // anywhere under `out/` would put an unstripped object inside the tree §4
    // hands to a blind grader… The manifest record and the container's own
    // error are the diagnosis."
    //
    // This module never writes on the failure path, so the only way bytes could
    // escape is by riding the error up the stack to whatever the runner logs or
    // dumps. The refusal is given a container whose metadata names a model, and
    // the assertion is that neither the error's own properties nor its message
    // carry either the identity or the bytes.
    const named = concat([
      SOI,
      jpegSegment(0xe1, concat([ascii('Exif\0\0'), ascii('Model: openai gpt-image-2'), filler(4000, 97)])),
      EOI,
    ]);

    let thrown: unknown;
    try {
      stripMetadata({ bytes: named, ext: 'jpg' });
    } catch (error) {
      thrown = error;
    }

    const error = thrown as MetadataStripError;
    expect(error).toBeInstanceOf(MetadataStripError);
    expect(error.message).not.toContain('gpt-image-2');
    // No property anywhere on the error holds the provider's bytes — not a
    // `bytes` field, not a `cause`, not a stashed copy under another name.
    for (const key of [...Object.keys(error), ...Object.getOwnPropertyNames(error)]) {
      const value = (error as unknown as Record<string, unknown>)[key];
      expect(value).not.toBeInstanceOf(Uint8Array);
      expect(value).not.toBeInstanceOf(ArrayBuffer);
      expect(value).not.toBe(named);
    }
    expect(error.cause).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Contract §6 — the manifest writer
// ---------------------------------------------------------------------------

describe('appendManifestRecord (contract §6)', () => {
  it('writes one JSONL line per record under out/<runId>/manifest.jsonl', () => {
    appendManifestRecord({ studyDir, runId: RUN_A, record: record() });
    appendManifestRecord({ studyDir, runId: RUN_A, record: record({ requestKey: KEY_2, outcome: 'cached' }) });

    const file = path.join(studyDir, 'out', RUN_A, MANIFEST_FILE_NAME);
    expect(manifestPath({ studyDir, runId: RUN_A })).toBe(file);
    const lines = readFileSync(file, 'utf8').split('\n').filter((line) => line !== '');
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(() => {
        JSON.parse(line);
      }).not.toThrow();
    }
  });

  it('stamps v: 2 — the version the added accepted and error fields raised it to', () => {
    // Contract §6, 2026-08-16: "`v` is **2** as of 2026-08-16, raised from 1
    // when `accepted` and `error` were added; a field addition raises it, so
    // the version answers 'which fields should this record have' rather than
    // being decorative." Asserted against the literal 2 rather than against the
    // constant, so a bump that forgets the fields cannot pass by moving both.
    expect(MANIFEST_VERSION).toBe(2);

    appendManifestRecord({ studyDir, runId: RUN_A, record: record() });

    const [written] = readManifest(studyDir, RUN_A);
    expect(written?.v).toBe(2);
    // What "which fields should this record have" means at v: 2 — the two
    // fields whose addition raised it are on the record and warned about when
    // absent, so the version and MANIFEST_FIELDS answer the same question.
    expect(MANIFEST_FIELDS).toContain('accepted');
    expect(MANIFEST_FIELDS).toContain('error');
  });

  it('appends rather than rewriting, so an earlier run is never lost', () => {
    appendManifestRecord({ studyDir, runId: RUN_A, record: record({ attempts: 1 }) });
    appendManifestRecord({ studyDir, runId: RUN_A, record: record({ attempts: 2 }) });

    expect(readManifest(studyDir, RUN_A).map((r) => r.attempts)).toStrictEqual([1, 2]);
  });

  it('reduces a record over 64 KB rather than eliding it, naming what went', () => {
    // Contract §6: a record over the ceiling is "**reduced, never elided and
    // never silently truncated**". Eliding is the one unacceptable outcome —
    // "a paid cell with no row is invisible to `sheet`, to the fold, to the
    // exit status and to `show`" — so the row must exist, and it must still
    // carry the money.
    const huge = record({ prompt: 'x'.repeat(MAX_MANIFEST_RECORD_BYTES), costUsd: 0.219, billableUnits: 2 });

    expect(() => appendManifestRecord({ studyDir, runId: RUN_A, record: huge })).not.toThrow();

    const { sink, seen } = warnings();
    const written = readManifest(studyDir, RUN_A, { warn: sink });
    expect(written).toHaveLength(1);
    const [row] = written;
    // The loss is still warned about — that cell's prompt is gone from this
    // run's record — but the warning names the ceiling, not the version, so the
    // operator is not sent looking for a format break that never happened.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(MANIFEST_WARNING.missingField);
    expect(seen[0]).toContain('reducedFields');
    expect(seen[0]).not.toContain(MANIFEST_WARNING.unknownVersion);
    expect(row?.reducedFields).toStrictEqual(['prompt']);
    expect(row).not.toHaveProperty('prompt');
    // The money and the identity survive — that is what makes a reduced row
    // worth more than no row at all.
    expect(row?.requestKey).toBe(KEY_1);
    expect(row?.costUsd).toBe(0.219);
    expect(row?.billableUnits).toBe(2);
    expect(row?.params).toStrictEqual({ quality: 'high', name: 'Ada' });
    expect(row?.referenceHashes).toStrictEqual(huge.referenceHashes);
    // **Never elided and never truncated**, the two outcomes §6 forbids by
    // name. Elided: the row is on disk and the read returns it. Truncated: a
    // dropped field is *absent*, never a shortened stand-in — a `prompt` cut to
    // fit would read as the prompt that was sent, which is a worse lie than an
    // absent one — and every field that survived is byte-identical to what was
    // handed in rather than trimmed toward the ceiling.
    expect(row).not.toHaveProperty('prompt');
    expect(row?.reducedFields).toStrictEqual(['prompt']);
    for (const field of MANIFEST_ALWAYS_WRITTEN_FIELDS) {
      expect(row?.[field], field).toStrictEqual(huge[field]);
    }
  });

  it('keeps every identity and accounting field §6 names, on a fully reduced record', () => {
    // §6 fixes the survivors by name, and its always-written list now names
    // `accepted` and `error` among them. Asserted against the module's own
    // list rather than a hand-copied one, so the two cannot drift — and against
    // §6's literal twenty names below, so the module's list cannot drift from
    // the contract either.
    const message = 'the result fetch failed after the submit was accepted';
    const huge = record({
      prompt: 'x'.repeat(40_000),
      params: { blob: 'y'.repeat(40_000) },
      referenceHashes: Array.from({ length: 1200 }, (_unused, i) => String(i).padEnd(64, 'a')),
      seed: 42,
      outcome: 'error',
      accepted: true,
      error: message,
    });

    appendManifestRecord({ studyDir, runId: RUN_A, record: huge });
    const [row] = readManifest(studyDir, RUN_A);

    expect(row?.reducedFields).toStrictEqual([...MANIFEST_REDUCIBLE_FIELDS]);
    expect(MANIFEST_ALWAYS_WRITTEN_FIELDS).toStrictEqual([
      'v', 'tool', 'gitSha', 'runId', 'requestKey', 'endpoint', 'armId', 'subjectId', 'replicate',
      'seed', 'file', 'billableUnits', 'costUsd', 'ms', 'attempts', 'refusalExhausted', 'accepted',
      'error', 'outcome', 'at',
    ]);
    for (const field of MANIFEST_ALWAYS_WRITTEN_FIELDS) expect(row).toHaveProperty(field);
    // **Never truncated**, which is a different claim from "present": every
    // survivor is byte-identical to what was handed in, so nothing was cut down
    // to make the line fit.
    expect(row?.accepted).toBe(true);
    expect(row?.error).toBe(message);
    expect(row?.requestKey).toBe(KEY_1);
    expect(row?.subjectId).toBe('S1');
    expect(row?.at).toBe('2026-08-16T09:00:12.000Z');
  });

  it('partitions the record: the two lists cover it exactly, and neither overlaps', () => {
    // **Contract §6's ratified claim, asserted structurally.** "The droppable
    // list is exhaustive, so the two lists partition the record and no future
    // field becomes silently droppable by omission." A partition is two
    // statements — total coverage and disjointness — and a test that checked
    // only the droppable list would miss a field added to neither.
    //
    // The compile-time half lives in `output.ts`: the lists derive from a
    // `Record<keyof ManifestRecordFields, 'always' | 'reducible'>`, so a new
    // field must be classified before the module builds. This is the runtime
    // half, which also pins the classification against the contract's own text.
    const union = [...MANIFEST_ALWAYS_WRITTEN_FIELDS, ...MANIFEST_REDUCIBLE_FIELDS];

    expect([...union].sort()).toStrictEqual([...MANIFEST_FIELDS].sort());
    expect(new Set(union).size).toBe(union.length);
    expect(
      MANIFEST_ALWAYS_WRITTEN_FIELDS.filter((field) => MANIFEST_REDUCIBLE_FIELDS.includes(field)),
    ).toStrictEqual([]);
    expect(MANIFEST_REDUCIBLE_FIELDS).toStrictEqual(['prompt', 'params', 'referenceHashes']);
    // Every field of a written record is accounted for by the pair, so nothing
    // reaches disk that the partition does not classify.
    expect(Object.keys(record()).filter((field) => !union.includes(field))).toStrictEqual([]);
  });

  it('can never drop error, whatever the reduction is asked to fit', () => {
    // `error` is un-droppable (§6's always-written list), because it is the
    // **diagnostic string**: a reduction able to drop it would lose the only
    // record of what the vendor said, on exactly the records an oversized vendor
    // error body produces. Not because it carries the failure classification —
    // §6 rules that "`outcome` is the failure predicate, not `error`", and
    // `outcome` is on the same always-written list. Asserted on the field the
    // reduction is *driven* by — the
    // oversize is the error message itself, so a reduction with any appetite
    // for it would take it here.
    const vendorMessage = `provider error: ${'!'.repeat(40_000)}`;
    const huge = record({
      outcome: 'error',
      accepted: true,
      error: vendorMessage,
      costUsd: null,
      prompt: 'x'.repeat(30_000),
    });

    appendManifestRecord({ studyDir, runId: RUN_A, record: huge });
    const [row] = readManifest(studyDir, RUN_A);

    expect(MANIFEST_REDUCIBLE_FIELDS).not.toContain('error');
    expect(row?.reducedFields).not.toContain('error');
    expect(row?.error).toBe(vendorMessage);
    // And the diagnostic is still there to read on the reduced row.
    expect(row?.error !== null).toBe(true);
  });

  it('drops as few fields as the ceiling needs, in §6’s fixed order', () => {
    // A record that fits once `prompt` is gone keeps `params` and
    // `referenceHashes`: reduction is not a licence to strip everything
    // droppable. `referenceHashes` is last on purpose — it is "the only record
    // of what it was made from".
    const overByPromptAlone = record({ prompt: 'x'.repeat(MAX_MANIFEST_RECORD_BYTES) });
    appendManifestRecord({ studyDir, runId: RUN_A, record: overByPromptAlone });

    const [row] = readManifest(studyDir, RUN_A);
    expect(row?.reducedFields).toStrictEqual(['prompt']);
    expect(row).toHaveProperty('params');
    expect(row).toHaveProperty('referenceHashes');
  });

  it('writes no reducedFields on an ordinary record, and never warns about it', () => {
    appendManifestRecord({ studyDir, runId: RUN_A, record: record() });
    const { sink, seen } = warnings();

    const [row] = readManifest(studyDir, RUN_A, { warn: sink });

    expect(row).not.toHaveProperty('reducedFields');
    expect(MANIFEST_FIELDS).not.toContain('reducedFields');
    // A `reducedFields` in MANIFEST_FIELDS would fire a missing-field warning
    // on every ordinary row, training the operator to ignore the warning that
    // actually means a cell lost provenance.
    expect(seen).toStrictEqual([]);
  });

  it('reduceManifestRecord returns the record untouched when it already fits', () => {
    const fits = record();

    expect(reduceManifestRecord(fits)).toBe(fits);
  });

  it('refuses only when the always-written fields alone still exceed the ceiling', () => {
    // **The residual §6 says should never fire.** §2 now caps `arm.id`,
    // `subject.id` and `endpoint` at 64 UTF-8 bytes at config load, so the
    // 70 KB subject id below is refused with `E_CONFIG_INVALID` long before a
    // record is built — §6: a record irreducibly over the ceiling "cannot
    // arise… A loud refusal reaching exit 1 through the per-cell catch remains
    // the residual, and should never fire."
    //
    // It is asserted anyway because the alternative to firing is silent
    // corruption: eliding and truncating are both forbidden outright, and
    // writing past the ceiling would tear the next concurrent append too. The
    // guard has to be correct on the day something reaches it.
    const unreducible = record({ subjectId: 'S'.repeat(70_000) });

    let thrown: unknown;
    try {
      appendManifestRecord({ studyDir, runId: RUN_A, record: unreducible });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ManifestRecordTooLargeError);
    expect((thrown as Error).message).toContain(String(MAX_MANIFEST_RECORD_BYTES));
    expect(isMediaLabError(thrown)).toBe(false);
    // Nothing was written: the refusal happens before the file is opened, so a
    // half-written 70 KB line can never tear a neighbouring cell's record.
    expect(existsSync(manifestPath({ studyDir, runId: RUN_A }))).toBe(false);
  });

  it('still refuses an oversize vendor error message — the residual §2’s caps do not reach', () => {
    // **Why the residual above still matters.** §6 argues irreducibility
    // "cannot arise" from §2's three 64-character caps — but the same amendment
    // made `error` un-droppable, and `error` is a **vendor** string that §2 does
    // not bound. A 70 KB provider message therefore produces exactly the record
    // §6 says cannot exist: every droppable field gone and the line still over
    // the ceiling.
    //
    // `run.ts` is being told to bound the message at construction, which is the
    // right place for it. This asserts what happens if that bound is ever
    // missed: a loud, named refusal with nothing written, rather than a torn
    // line that also eats the next cell's provenance.
    const unbounded = record({
      outcome: 'error',
      accepted: true,
      costUsd: null,
      error: `provider error: ${'z'.repeat(70_000)}`,
    });

    expect(() => appendManifestRecord({ studyDir, runId: RUN_A, record: unbounded })).toThrow(
      ManifestRecordTooLargeError,
    );
    expect(existsSync(manifestPath({ studyDir, runId: RUN_A }))).toBe(false);
    // The reduction did everything it could first — it is the un-droppable
    // field that is over, not a reduction that gave up early.
    const reduced = reduceManifestRecord(unbounded);
    expect(reduced.reducedFields).toStrictEqual([...MANIFEST_REDUCIBLE_FIELDS]);
    expect(reduced.error).toBe(unbounded.error);
  });

  it('accepts a record that sits just under the ceiling', () => {
    const line = `${JSON.stringify(record())}\n`;
    const headroom = MAX_MANIFEST_RECORD_BYTES - Buffer.byteLength(line, 'utf8');
    const atLimit = record({ prompt: `${record().prompt}${'x'.repeat(headroom)}` });

    expect(() => appendManifestRecord({ studyDir, runId: RUN_A, record: atLimit })).not.toThrow();
    expect(readManifest(studyDir, RUN_A)).toHaveLength(1);
  });

  it('throws on a short write rather than leaving a torn line behind silently', async () => {
    // POSIX permits `write(2)` to store fewer bytes than it was handed. §6
    // fixes the discipline — "the write asserts the returned byte count equals
    // the buffer length and throws on a short write" — and the throw is what
    // turns a torn manifest line into that cell's recorded `error` outcome
    // instead of silent data loss.
    vi.resetModules();
    vi.doMock('node:fs', async () => {
      const actual = await vi.importActual<typeof NodeFs>('node:fs');
      return {
        ...actual,
        default: actual,
        writeSync: (fd: number, data: Uint8Array): number => actual.writeSync(fd, data.subarray(0, 32)),
      };
    });

    try {
      const shortWriting = await import('../src/output.js');
      expect(() =>
        shortWriting.appendManifestRecord({ studyDir, runId: RUN_A, record: record() }),
      ).toThrow(/short write/);
    } finally {
      vi.doUnmock('node:fs');
      vi.resetModules();
    }
  });

  it('re-seats the file on a line boundary so the tear costs one record, not two', async () => {
    // A short write stops mid-record, so the torn tail carries no newline — and
    // the next successful append concatenates onto it. Without the re-seat,
    // records 2 *and* 3 below are lost and only one warning is raised: §6
    // tolerates a torn line, but not a tear that eats the next paid cell's
    // cost, seed and reference hashes.
    appendManifestRecord({ studyDir, runId: RUN_A, record: record({ attempts: 1 }) });

    vi.resetModules();
    vi.doMock('node:fs', async () => {
      const actual = await vi.importActual<typeof NodeFs>('node:fs');
      let short = true;
      return {
        ...actual,
        default: actual,
        writeSync: (fd: number, data: Uint8Array | string): number => {
          // Truncate the record, then let the module's own re-seating newline
          // through — exactly what a real short write followed by a healthy
          // one looks like.
          if (typeof data !== 'string' && short) {
            short = false;
            return actual.writeSync(fd, data.subarray(0, 32));
          }
          return actual.writeSync(fd, data as never);
        },
      };
    });

    try {
      const shortWriting = await import('../src/output.js');
      expect(() =>
        shortWriting.appendManifestRecord({ studyDir, runId: RUN_A, record: record({ attempts: 2 }) }),
      ).toThrow(/short write/);
    } finally {
      vi.doUnmock('node:fs');
      vi.resetModules();
    }

    appendManifestRecord({ studyDir, runId: RUN_A, record: record({ attempts: 3 }) });

    const { sink, seen } = warnings();
    const records = readManifest(studyDir, RUN_A, { warn: sink });

    expect(records.map((r) => r.attempts)).toStrictEqual([1, 3]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(MANIFEST_WARNING.tornLine);
  });
});

describe('a concurrent append (contract §6)', () => {
  const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
  const SOURCE = path.join(PACKAGE_ROOT, 'src', 'output.ts');

  /**
   * The race can be invited but not compelled: a loaded runner may legitimately
   * hand four short-lived processes the file in turn, and four contiguous blocks
   * of 30 are then a true account of a real run, not a defect (gco-devkit#415).
   * So the scenario runs up to this many times, each in a fresh study dir, and
   * the test fails only when NONE of them interleaved. Parseability is asserted
   * on every attempt; only the anti-vacuity control is retried.
   */
  const MAX_ATTEMPTS = 3;

  /**
   * Four **real** processes appending to one manifest at once. Not four
   * sequential calls dressed up: a single-threaded interleaving would pass
   * against any implementation, including one that read-modify-writes the whole
   * file. Separate processes are what exercise `O_APPEND`'s one-write-per-record
   * discipline, which is the property that keeps every line individually
   * parseable when a run has concurrency 4 (contract §1).
   *
   * The children load `src/output.ts` through `tsx` — a runtime dependency per
   * contract §2 — rather than `dist/`. Running against the build would let this
   * pass on a **stale** `dist/output.js`, and compiling one from inside a unit
   * test couples it to type errors elsewhere in `src/` and races the other
   * executors' `prebuild`, which is `rm -rf dist`.
   *
   * One run of the scenario in `dir`, its hard assertions applied; returns the
   * records in file order.
   */
  async function appendConcurrently(dir: string): Promise<ManifestRecord[]> {
    const runId = RUN_A;
    mkdirSync(path.dirname(manifestPath({ studyDir: dir, runId })), { recursive: true });

    // Each child waits on a start file before writing, so the four are already
    // running when the first byte is appended — `spawn` plus a barrier, never
    // `execFileSync`, which would serialise the writers and make the assertion
    // pass against any implementation at all.
    const barrier = path.join(dir, 'go');
    const script = `
import { existsSync, writeFileSync } from 'node:fs';
const { appendManifestRecord } = await import(${JSON.stringify(pathToFileURL(SOURCE).href)});
const [studyDir, runId, writer, barrier] = process.argv.slice(2);
const base = ${JSON.stringify(record())};
writeFileSync(barrier + '.' + writer, '', 'utf8');
while (!existsSync(barrier)) { /* spin until the parent releases every writer at once */ }
for (let i = 0; i < 30; i += 1) {
  appendManifestRecord({
    studyDir, runId,
    // The key's FIRST character is the writer id, so file order shows which
    // process wrote each line; the rest keeps every key distinct.
    record: { ...base, runId, requestKey: (writer + String(i).padStart(2, '0')).padEnd(64, 'f'), prompt: 'p'.repeat(600), attempts: i },
  });
}
`;
    const scriptFile = path.join(dir, 'append.mjs');
    writeFileSync(scriptFile, script, 'utf8');

    const children = [0, 1, 2, 3].map(
      (writer) =>
        new Promise<number>((resolve, reject) => {
          const child = spawn(
            process.execPath,
            ['--import', 'tsx', scriptFile, dir, runId, String(writer), barrier],
            { cwd: PACKAGE_ROOT, stdio: 'pipe' },
          );
          child.on('error', reject);
          child.on('exit', (code) => {
            resolve(code ?? -1);
          });
        }),
    );

    // Release only once all four are up and spinning.
    while (![0, 1, 2, 3].every((writer) => existsSync(`${barrier}.${String(writer)}`))) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    writeFileSync(barrier, '', 'utf8');
    expect(await Promise.all(children)).toStrictEqual([0, 0, 0, 0]);

    const lines = readFileSync(manifestPath({ studyDir: dir, runId }), 'utf8')
      .split('\n')
      .filter((line) => line !== '');
    expect(lines).toHaveLength(120);
    for (const line of lines) {
      expect(() => {
        JSON.parse(line);
      }).not.toThrow();
    }

    const { sink, seen } = warnings();
    const records = readManifest(dir, runId, { warn: sink });
    expect(records).toHaveLength(120);
    expect(seen).toStrictEqual([]);
    return records;
  }

  it('leaves every line individually parseable', async () => {
    // The writes actually overlapped, rather than the OS having handed each
    // child the file in turn: four contiguous blocks of 30 would mean the
    // barrier released them but nothing ever raced, and the property under test
    // would be untested. The first character of each key is the writer id.
    const blocksPerAttempt: number[] = [];
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const dir = path.join(studyDir, `attempt-${String(attempt)}`);
      const writers = (await appendConcurrently(dir)).map((r) => String(r.requestKey).charAt(0));
      const blocks = writers.filter((writer, index) => writer !== writers[index - 1]).length;
      blocksPerAttempt.push(blocks);
      if (blocks > 4) break;
    }
    expect(
      blocksPerAttempt.some((blocks) => blocks > 4),
      `blocks per attempt: ${blocksPerAttempt.join(', ')}`,
    ).toBe(true);
  }, 180_000);
});

// ---------------------------------------------------------------------------
// Contract §6 — readManifest, the only parser
// ---------------------------------------------------------------------------

describe('readManifest leniency (contract §6)', () => {
  it('preserves an unknown field verbatim', () => {
    // §6: "There is no reserved `metrics` field. Reads preserve unknown fields,
    // so attaching scores later is provably not a format break."
    writeManifest(RUN_A, [JSON.stringify({ ...record(), metrics: { sharpness: 0.82 }, note: 'later' })]);

    const [read] = readManifest(studyDir, RUN_A);
    expect(read?.['metrics']).toStrictEqual({ sharpness: 0.82 });
    expect(read?.['note']).toBe('later');
    expect(read?.costUsd).toBe(0.219);
  });

  it('degrades with a named message when an older v is missing a field', () => {
    const older = { ...record(), v: 1 } as Record<string, unknown>;
    delete older['refusalExhausted'];
    delete older['billableUnits'];
    writeManifest(RUN_A, [JSON.stringify(older)]);
    const { sink, seen } = warnings();

    const records = readManifest(studyDir, RUN_A, { warn: sink });

    // Degrades — the record is still returned, because dropping it would lose
    // the cost and the reference hashes of a cell that really ran.
    expect(records).toHaveLength(1);
    expect(records[0]?.requestKey).toBe(KEY_1);
    // One warning per absent field, and **no version warning**: §6 makes an
    // older `v` the field pass's business, not the version warning's.
    expect(seen).toHaveLength(2);
    for (const message of seen) expect(message).toContain(MANIFEST_WARNING.missingField);
    expect(seen.join('\n')).not.toContain(MANIFEST_WARNING.unknownVersion);
    expect(seen.join('\n')).toContain('refusalExhausted');
    expect(seen.join('\n')).toContain('billableUnits');
  });

  it('reads a real v: 1 record as missing accepted and error, never as an unknown version', () => {
    // **Contract §6's trigger, the older direction.** "`W_UNKNOWN_VERSION`
    // fires when `v` exceeds the reader's own version, not when it differs — a
    // lower `v` is an older record the lenient read degrades field-by-field,
    // which is `W_MISSING_FIELD`'s job."
    //
    // This is not a hypothetical shape: `v: 1` is what Phase 3 wrote during
    // development, before `accepted` and `error` raised the version to 2, so
    // such rows exist in real study directories. The record is exactly two
    // fields short, and both warnings must name which — a version warning here
    // would send the operator looking for a format break that never happened
    // and say nothing about what was actually lost.
    const v1 = { ...record(), v: 1 } as Record<string, unknown>;
    delete v1['accepted'];
    delete v1['error'];
    writeManifest(RUN_A, [JSON.stringify(v1)]);
    const { sink, seen } = warnings();

    const records = readManifest(studyDir, RUN_A, { warn: sink });

    expect(records).toHaveLength(1);
    expect(records[0]?.requestKey).toBe(KEY_1);
    expect(seen.filter((message) => message.includes(MANIFEST_WARNING.unknownVersion))).toHaveLength(0);
    expect(seen.filter((message) => message.includes(MANIFEST_WARNING.missingField))).toHaveLength(2);
    expect(seen.join('\n')).toContain('"accepted"');
    expect(seen.join('\n')).toContain('"error"');
  });

  it('warns W_UNKNOWN_VERSION only on a v beyond the reader’s own', () => {
    // **The trigger, both directions, in one table.** §6 fixes it as *exceeds*,
    // never *differs*: v=3 is a newer writer whose fields this reader cannot
    // vouch for, while v=1 and v=0 are older shapes the field pass degrades.
    // The `v` this writer stamps is 2, and a record carrying it is unremarkable.
    const cases = [
      { v: 3, warns: true, why: 'a newer writer’s format' },
      { v: MANIFEST_VERSION + 9, warns: true, why: 'further ahead still' },
      { v: MANIFEST_VERSION, warns: false, why: 'this reader’s own version' },
      { v: 1, warns: false, why: 'the pre-amendment shape, degraded field by field' },
      { v: 0, warns: false, why: 'older still' },
    ];

    for (const { v, warns, why } of cases) {
      writeManifest(RUN_A, [JSON.stringify({ ...record(), v })]);
      const { sink, seen } = warnings();

      // Kept, never dropped, whichever side it falls on: a record from a newer
      // writer still carries what a cell cost, and §6 preserves unknown fields
      // precisely so it can.
      expect(readManifest(studyDir, RUN_A, { warn: sink }), why).toHaveLength(1);
      expect(
        seen.filter((message) => message.includes(MANIFEST_WARNING.unknownVersion)),
        why,
      ).toHaveLength(warns ? 1 : 0);
    }
  });

  it('warns W_UNKNOWN_VERSION on a v that is present but not a usable number', () => {
    // §6 closes the warning set at three. Such a line parses (not
    // `W_TORN_LINE`) and carries the field (not `W_MISSING_FIELD`), so this is
    // the only warning left — and reading an uncomparable `v` as *older* is the
    // unsafe half of the guess, since it would apply the degrading read to what
    // may be a newer record.
    for (const v of ['one', null, Number.NaN]) {
      writeManifest(RUN_A, [JSON.stringify({ ...record(), v })]);
      const { sink, seen } = warnings();

      expect(readManifest(studyDir, RUN_A, { warn: sink }), String(v)).toHaveLength(1);
      expect(
        seen.filter((message) => message.includes(MANIFEST_WARNING.unknownVersion)),
        String(v),
      ).toHaveLength(1);
    }
  });

  it('treats an absent v as the field pass’s business, not the version warning’s', () => {
    // `v` is itself one of §6's fields, so its absence is named there — once,
    // by the warning that says which field went missing. Firing both would
    // report one defect twice.
    const noVersion = { ...record() } as Record<string, unknown>;
    delete noVersion['v'];
    writeManifest(RUN_A, [JSON.stringify(noVersion)]);
    const { sink, seen } = warnings();

    expect(readManifest(studyDir, RUN_A, { warn: sink })).toHaveLength(1);
    expect(seen.filter((message) => message.includes(MANIFEST_WARNING.unknownVersion))).toHaveLength(0);
    expect(seen.filter((message) => message.includes(MANIFEST_WARNING.missingField))).toHaveLength(1);
    expect(seen.join('\n')).toContain('"v"');
  });

  it('carries exactly contract §6’s three W_ warning names', () => {
    // §6 names them: "`W_TORN_LINE` · `W_UNKNOWN_VERSION` · `W_MISSING_FIELD`.
    // They name a skipped line, never a process exit." A `W_` prefix is what
    // keeps them off §1's exit-code table, which is closed at thirteen `E_`
    // codes — a warning that ends a run is not lenient.
    expect(Object.values(MANIFEST_WARNING)).toStrictEqual([
      'W_TORN_LINE',
      'W_UNKNOWN_VERSION',
      'W_MISSING_FIELD',
    ]);
    for (const name of Object.values(MANIFEST_WARNING)) expect(name.startsWith('W_')).toBe(true);
  });

  it('checks exactly the fields §6 declares, including accepted and error', () => {
    // The one definition of "the fields §6 fixes", diffable against the
    // contract by eye. `accepted` is what the cost summary classifies a failed
    // row by, and `error` is the field §6 added for an attempt's message — a
    // read that did not notice either was absent would leave both silently
    // undefined on every consumer.
    expect(MANIFEST_FIELDS).toStrictEqual([
      'v', 'tool', 'gitSha', 'runId', 'requestKey', 'endpoint', 'armId', 'subjectId', 'replicate',
      'prompt', 'params', 'referenceHashes', 'seed', 'file', 'billableUnits', 'costUsd', 'ms',
      'attempts', 'refusalExhausted', 'accepted', 'error', 'outcome', 'at',
    ]);

    const missing = { ...record() } as Record<string, unknown>;
    delete missing['accepted'];
    delete missing['error'];
    writeManifest(RUN_A, [JSON.stringify(missing)]);
    const { sink, seen } = warnings();

    expect(readManifest(studyDir, RUN_A, { warn: sink })).toHaveLength(1);
    expect(seen.filter((message) => message.includes(MANIFEST_WARNING.missingField))).toHaveLength(2);
    expect(seen.join('\n')).toContain('"accepted"');
    expect(seen.join('\n')).toContain('"error"');
  });

  it('skips a torn line in the MIDDLE of the file with a named warning', () => {
    // A short write throws mid-file (§6), so the torn line is wherever the run
    // died — not conveniently at the end. Tolerating only a truncated final
    // line would drop every record after the tear.
    const torn = JSON.stringify(record({ requestKey: KEY_2 })).slice(0, 120);
    writeManifest(RUN_A, [
      JSON.stringify(record({ attempts: 1 })),
      torn,
      JSON.stringify(record({ attempts: 2 })),
    ]);
    const { sink, seen } = warnings();

    const records = readManifest(studyDir, RUN_A, { warn: sink });

    expect(records.map((r) => r.attempts)).toStrictEqual([1, 2]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(MANIFEST_WARNING.tornLine);
    expect(seen[0]).toContain(':2');
  });

  it('skips a line that parses to something other than a record', () => {
    writeManifest(RUN_A, [JSON.stringify(record()), '[1,2,3]', '"a string"', 'null']);
    const { sink, seen } = warnings();

    expect(readManifest(studyDir, RUN_A, { warn: sink })).toHaveLength(1);
    expect(seen).toHaveLength(3);
  });

  it('warns through console.warn by default', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    writeManifest(RUN_A, ['{not json']);

    expect(readManifest(studyDir, RUN_A)).toStrictEqual([]);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('returns nothing for a study with no runs, and for a missing manifest', () => {
    expect(readManifest(studyDir)).toStrictEqual([]);
    expect(readManifest(studyDir, RUN_A)).toStrictEqual([]);
  });

  it('re-throws a read fault that is not ENOENT instead of reading as an empty run', () => {
    // A bare catch turns EACCES/EISDIR/EIO into "this run had no records", and
    // a whole study then reports as empty with nothing said anywhere.
    mkdirSync(manifestPath({ studyDir, runId: RUN_A }), { recursive: true });

    expect(() => readManifest(studyDir, RUN_A)).toThrow();
  });

  it('re-throws a directory-listing fault that is not ENOENT', () => {
    writeFileSync(path.join(studyDir, 'out'), 'not a directory', 'utf8');

    expect(() => runIdsInStudy(studyDir)).toThrow();
  });

  it('fails loudly when the manifest is an LFS pointer', () => {
    // Contract §4 excludes manifests from the study's LFS patterns by
    // construction, so a pointer here means the study is mis-tracked — and the
    // quiet failure is the dangerous one: ~130 bytes of pointer text parses as
    // no records, so every command reports an empty study.
    writeManifest(RUN_A, [
      'version https://git-lfs.github.com/spec/v1',
      'oid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393',
      'size 12345',
    ]);

    expect(() => readManifest(studyDir, RUN_A)).toThrow(/git-lfs pointer/);
  });

  it('reads the first record through a leading BOM', () => {
    const file = writeManifest(RUN_A, [JSON.stringify(record({ attempts: 7 }))]);
    writeFileSync(file, `﻿${readFileSync(file, 'utf8')}`, 'utf8');
    const { sink, seen } = warnings();

    expect(readManifest(studyDir, RUN_A, { warn: sink }).map((r) => r.attempts)).toStrictEqual([7]);
    expect(seen).toStrictEqual([]);
  });
});

describe('readManifest across runs (contract §6)', () => {
  it('reads every run in runId order when no runId is given', () => {
    writeManifest(RUN_B, [JSON.stringify(record({ runId: RUN_B, attempts: 3 }))]);
    writeManifest(RUN_A, [JSON.stringify(record({ runId: RUN_A, attempts: 1 }))]);

    expect(readManifest(studyDir).map((r) => r.runId)).toStrictEqual([RUN_A, RUN_B]);
    expect(runIdsInStudy(studyDir)).toStrictEqual([RUN_A, RUN_B]);
  });

  it('ignores out/objects, out/.tmp and anything that is not a runId', () => {
    mkdirSync(path.join(studyDir, 'out', 'objects'), { recursive: true });
    mkdirSync(path.join(studyDir, 'out', '.tmp'), { recursive: true });
    mkdirSync(path.join(studyDir, 'out', 'scratch'), { recursive: true });
    writeFileSync(path.join(studyDir, 'out', 'grades.jsonl'), '', 'utf8');
    writeManifest(RUN_A, [JSON.stringify(record())]);

    expect(runIdsInStudy(studyDir)).toStrictEqual([RUN_A]);
    expect(readManifest(studyDir)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Contract §6 — the fold and its two exceptions
// ---------------------------------------------------------------------------

describe('foldManifest (contract §6)', () => {
  it('is last-wins per requestKey', () => {
    const folded = foldManifest([
      record({ outcome: 'error', attempts: 1 }),
      record({ outcome: 'ok', attempts: 2 }),
    ]);

    expect(folded.get(KEY_1)?.outcome).toBe('ok');
    expect(folded.get(KEY_1)?.attempts).toBe(2);
  });

  it('never lets a later refused, rate-limited or error supersede an ok', () => {
    // §6's first exception: "a good image is not replaced by a broken row." The
    // image is on disk and was paid for; a later failing attempt on the same
    // key does not un-generate it, and letting it win would flip the run's exit
    // status to 1 for a cell that succeeded.
    for (const later of ['refused', 'rate-limited', 'error'] as const) {
      const folded = foldManifest([
        record({ outcome: 'ok', attempts: 1, costUsd: 0.219 }),
        record({ outcome: later, attempts: 2, costUsd: null }),
      ]);

      expect(folded.get(KEY_1)?.outcome).toBe('ok');
      expect(folded.get(KEY_1)?.costUsd).toBe(0.219);
      expect(folded.get(KEY_1)?.attempts).toBe(1);
    }
  });

  it('lets a later ok supersede an earlier failure — a retry that succeeded is a success', () => {
    const folded = foldManifest([
      record({ outcome: 'refused', attempts: 1 }),
      record({ outcome: 'ok', attempts: 2 }),
    ]);

    expect(folded.get(KEY_1)?.outcome).toBe('ok');
  });

  it('never lets a cached row supersede a real attempt record', () => {
    // §6's second exception, and the money path: "`show` … would report
    // `attempts: 0` and a null cost for an image that really cost money".
    const folded = foldManifest([
      record({ runId: RUN_A, outcome: 'ok', attempts: 3, costUsd: 0.219, billableUnits: 2 }),
      record({ runId: RUN_B, outcome: 'cached', attempts: 0, costUsd: null, billableUnits: null }),
    ]);

    expect(folded.get(KEY_1)?.outcome).toBe('ok');
    expect(folded.get(KEY_1)?.attempts).toBe(3);
    expect(folded.get(KEY_1)?.costUsd).toBe(0.219);
    expect(folded.get(KEY_1)?.runId).toBe(RUN_A);
  });

  it('does not let a cached row supersede a failed attempt either', () => {
    // "it folds in only when no attempt record exists for that key" — a
    // `refused` row is an attempt record, so the fold keeps the refusal.
    const folded = foldManifest([
      record({ outcome: 'refused', attempts: 3, refusalExhausted: true }),
      record({ outcome: 'cached', attempts: 0 }),
    ]);

    expect(folded.get(KEY_1)?.outcome).toBe('refused');
    expect(folded.get(KEY_1)?.refusalExhausted).toBe(true);
  });

  it('folds a cached row in when no attempt record exists for the key', () => {
    const folded = foldManifest([record({ outcome: 'cached', attempts: 0, costUsd: null })]);

    expect(folded.get(KEY_1)?.outcome).toBe('cached');
  });

  it('lets a later failure supersede an earlier cached row', () => {
    // A `cached` row is not an `ok` row: the first exception protects a
    // generated image, and a cache hit that a later run failed to reproduce is
    // ordinary last-wins.
    const folded = foldManifest([record({ outcome: 'cached' }), record({ outcome: 'error' })]);

    expect(folded.get(KEY_1)?.outcome).toBe('error');
  });

  it('keeps keys apart and preserves first-seen order', () => {
    const folded = foldManifest([
      record({ requestKey: KEY_2, outcome: 'ok' }),
      record({ requestKey: KEY_1, outcome: 'ok' }),
    ]);

    expect([...folded.keys()]).toStrictEqual([KEY_2, KEY_1]);
  });

  it('folds a refusalExhausted skip row as an attempt, never as a cache hit', () => {
    // §6: "A key skipped for `refusalExhausted` still gets a record — `outcome:
    // "refused"`, `attempts: 0`, `refusalExhausted: true`, `costUsd: null`…
    // It is not a `cached` row and must not fold as one." Its `attempts: 0` is
    // the only thing that makes it look like one, and a fold keyed on that
    // would let the skip row be superseded away — taking the run's exit-1 with
    // it, and rendering a study of permanently-refusing cells as a success.
    const skip = record({
      outcome: 'refused',
      attempts: 0,
      refusalExhausted: true,
      costUsd: null,
      billableUnits: null,
      accepted: false,
      error: 'skipped: the refusal ceiling was reached on an earlier run',
    });

    // Alone, it folds in — the empty-manifest failure §6 wrote it to prevent.
    expect(foldManifest([skip]).get(KEY_1)?.outcome).toBe('refused');
    expect(foldManifest([skip]).get(KEY_1)?.refusalExhausted).toBe(true);

    // After an earlier real refusal it wins on ordinary last-wins, because it
    // is an attempt record and exception 2 is about `cached` rows only.
    const afterRefusal = foldManifest([record({ outcome: 'refused', attempts: 3 }), skip]);
    expect(afterRefusal.get(KEY_1)?.refusalExhausted).toBe(true);

    // After a `cached` row it also wins — a cache hit is not an `ok`.
    expect(foldManifest([record({ outcome: 'cached', attempts: 0 }), skip]).get(KEY_1)?.outcome).toBe('refused');
  });

  it('never lets a refusalExhausted skip row supersede an earlier ok', () => {
    // Exception 1 covers the new row shape without knowing about it: a good
    // image is not replaced by a broken row, whatever produced the broken one.
    // Without this, a `--retry-refused` history would flip a paid, successful
    // cell to `refused` and cost the run its exit 0.
    const folded = foldManifest([
      record({ outcome: 'ok', attempts: 2, costUsd: 0.219 }),
      record({ outcome: 'refused', attempts: 0, refusalExhausted: true, costUsd: null, accepted: false }),
    ]);

    expect(folded.get(KEY_1)?.outcome).toBe('ok');
    expect(folded.get(KEY_1)?.costUsd).toBe(0.219);
  });

  it('skips a degraded record carrying no requestKey', () => {
    const degraded = { ...record() } as Record<string, unknown>;
    delete degraded['requestKey'];

    expect(foldManifest([degraded as unknown as ManifestRecord]).size).toBe(0);
  });
});

describe('the cross-run fold as show reads it (contract §6)', () => {
  it('keeps the original ok record when a later run recorded a cache hit', () => {
    writeManifest(RUN_A, [
      JSON.stringify(record({ runId: RUN_A, outcome: 'ok', attempts: 2, costUsd: 0.219, billableUnits: 2, ms: 8123 })),
    ]);
    writeManifest(RUN_B, [
      JSON.stringify(record({ runId: RUN_B, outcome: 'cached', attempts: 0, costUsd: null, billableUnits: null, ms: 0 })),
    ]);

    const folded = foldManifest(readManifest(studyDir));
    const shown = folded.get(KEY_1);

    // This is exactly what `show <requestKey>` prints. Without the exception it
    // would report a free, attempt-less row for an image that cost $0.219 —
    // destroying the provenance that is `show`'s whole purpose.
    expect(shown?.outcome).toBe('ok');
    expect(shown?.attempts).toBe(2);
    expect(shown?.costUsd).toBe(0.219);
    expect(shown?.billableUnits).toBe(2);
    expect(shown?.runId).toBe(RUN_A);
  });
});

// ---------------------------------------------------------------------------
// Contract §6 — cost, and the two different nulls
// ---------------------------------------------------------------------------

describe('error stays null on every ok and cached row (contract §6)', () => {
  /**
   * §6: "`error` is `null` on every `ok` and every `cached` row, without
   * exception. A row that needs to explain itself is not an `ok` row."
   *
   * **This block used to be named for a predicate §6 rejects.** §6 rules that
   * "`outcome` is the failure predicate, not `error`" — `error !== null` misses
   * the `refusalExhausted` skip row, a genuine failure carrying `error: null` by
   * the synthetic-row rule — so the old title claimed the suite pinned something
   * the contract forbids consumers to rely on. The assertions were always right
   * and are untouched: what they pin is the **null rule**, not a predicate.
   *
   * Phases 4 and 5 read the manifest through `readManifest` and nothing else, so
   * the rule has to survive every transformation this module applies. It never
   * *constructs* a record — that is `run.ts`'s job — so what is pinned here is
   * that nothing on the read side can produce an `ok` or `cached` row carrying a
   * message: not the reduction, not the fold, not the lenient read. The local
   * `failed()` below is deliberately the **rejected** predicate, kept so the last
   * test can show it disagreeing with `outcome` on the skip row.
   */
  function failed(row: ManifestRecord | undefined): boolean {
    return (row?.error ?? null) !== null;
  }

  it('classifies each outcome the way the predicate must, over a whole run', () => {
    const rows = [
      record({ requestKey: KEY_1, outcome: 'ok', error: null }),
      record({ requestKey: KEY_2, outcome: 'cached', attempts: 0, ms: 0, accepted: false, error: null }),
      record({ requestKey: '3'.repeat(64), outcome: 'refused', accepted: false, error: 'HTTP 422: refused' }),
      record({ requestKey: '4'.repeat(64), outcome: 'rate-limited', accepted: false, error: 'HTTP 429' }),
      record({ requestKey: '5'.repeat(64), outcome: 'error', accepted: true, error: 'socket hang up' }),
    ];

    expect(rows.map((row) => failed(row))).toStrictEqual([false, false, true, true, true]);
    // The two agree here **because no row above is a `refusalExhausted` skip**:
    // on real attempts the null rule and §6's `outcome` predicate coincide. That
    // is exactly why the tempting predicate survives casual testing — the row it
    // gets wrong is the synthetic one, asserted in the last test of this block.
    // The agreement is a property of these five rows, never a licence to use
    // `error !== null` downstream.
    for (const row of rows) expect(failed(row)).toBe(row.outcome !== 'ok' && row.outcome !== 'cached');
  });

  it('survives a round trip through the writer and the lenient read', () => {
    // A reduced `ok` row is the case worth pinning: the reduction is the one
    // thing in this module that rewrites a record, and `error` surviving it
    // un-dropped is what keeps the predicate answerable on a 64 KB cell.
    appendManifestRecord({
      studyDir, runId: RUN_A,
      record: record({ requestKey: KEY_1, prompt: 'x'.repeat(MAX_MANIFEST_RECORD_BYTES) }),
    });
    appendManifestRecord({
      studyDir, runId: RUN_A,
      record: record({ requestKey: KEY_2, outcome: 'cached', attempts: 0, ms: 0, accepted: false, error: null }),
    });

    const rows = readManifest(studyDir, RUN_A);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.error).toBeNull();
      expect(failed(row)).toBe(false);
    }
    expect(rows[0]?.reducedFields).toStrictEqual(['prompt']);
  });

  it('never lets the fold hand a failure’s message to the ok row it kept', () => {
    // The fold chooses whole records rather than merging fields, so an `ok`
    // that outlived a later `error` keeps its own null. A merging fold would
    // hand the surviving row the failure's message and make a paid, generated
    // image read as a failure to Phases 4 and 5.
    const folded = foldManifest([
      record({ requestKey: KEY_1, outcome: 'ok', error: null }),
      record({ requestKey: KEY_1, outcome: 'error', accepted: true, error: 'the result fetch failed' }),
    ]);

    const kept = folded.get(KEY_1);
    expect(kept?.outcome).toBe('ok');
    expect(kept?.error).toBeNull();
    expect(failed(kept)).toBe(false);
  });

  it('folds the synthetic rows with §6’s fixed values intact', () => {
    // §6: "A `cached` row and a `refusalExhausted` skip row each carry
    // `accepted: false`, `ms: 0` and `error: null`." The skip row is the one
    // that must read as a *failure* despite its null error — which it does,
    // through its `refused` outcome, and **not** through `error !== null`, which
    // reports it as fine. This is the row §6 points at when it rules "`outcome`
    // is the failure predicate, not `error`": `error` answers "did something go
    // wrong on the wire", the outcome answers "what is this row", and only the
    // second is the classification a consumer may branch on.
    const cached = record({ requestKey: KEY_1, outcome: 'cached', attempts: 0, ms: 0, accepted: false, error: null });
    const skipped = record({
      requestKey: KEY_2, outcome: 'refused', attempts: 0, ms: 0,
      refusalExhausted: true, accepted: false, costUsd: null, billableUnits: null, error: null,
    });

    const folded = foldManifest([cached, skipped]);

    for (const key of [KEY_1, KEY_2]) {
      const row = folded.get(key);
      expect(row?.accepted).toBe(false);
      expect(row?.ms).toBe(0);
      expect(row?.error).toBeNull();
      expect(failed(row)).toBe(false);
    }
    expect(folded.get(KEY_2)?.outcome).toBe('refused');
    expect(folded.get(KEY_2)?.refusalExhausted).toBe(true);
  });
});

describe('summariseCost (contract §6)', () => {
  it('sums an ok row at descriptor.price()’s value', () => {
    const summary = summariseCost([
      record({ requestKey: KEY_1, outcome: 'ok', costUsd: 0.219 }),
      record({ requestKey: KEY_2, outcome: 'ok', costUsd: 0.061 }),
    ]);

    expect(summary.totalUsd).toBeCloseTo(0.28, 10);
    expect(summary.unknownCostCount).toBe(0);
    expect(summary.cachedCount).toBe(0);
  });

  it('counts a cached row as 0 and never as unknown cost', () => {
    // §6: "A `cached` row is a different null. It contributes 0 to a run's cost
    // total and is never counted as unknown-cost — a re-run is genuinely free,
    // and must not read as missing data."
    const summary = summariseCost([
      record({ requestKey: KEY_1, outcome: 'ok', costUsd: 0.219 }),
      record({ requestKey: KEY_2, outcome: 'cached', costUsd: null, billableUnits: null, attempts: 0 }),
    ]);

    expect(summary.totalUsd).toBeCloseTo(0.219, 10);
    expect(summary.unknownCostCount).toBe(0);
    expect(summary.cachedCount).toBe(1);
  });

  it('counts a null cost on a real attempt as unknown, not as zero', () => {
    // The other null: the `x-fal-billable-units` header was absent, so the cost
    // is not known. Printing it as 0 would understate the bill.
    const summary = summariseCost([
      record({ requestKey: KEY_1, outcome: 'ok', costUsd: null, billableUnits: null }),
    ]);

    expect(summary.totalUsd).toBe(0);
    expect(summary.unknownCostCount).toBe(1);
  });

  it('sums the per-attempt costs of one cell that took three attempts', () => {
    // The invariant `run.ts` must not break: `costUsd` is per attempt, unlike
    // `ms` and `attempts` in the same field list. A cumulative writer would
    // make this cell read as 0.219 + 0.438 + 0.657 — three times the truth.
    const summary = summariseCost([
      record({ outcome: 'error', attempts: 1, costUsd: 0.219, billableUnits: 2 }),
      record({ outcome: 'error', attempts: 2, costUsd: 0.219, billableUnits: 2 }),
      record({ outcome: 'ok', attempts: 3, costUsd: 0.219, billableUnits: 2 }),
    ]);

    expect(summary.totalUsd).toBeCloseTo(0.657, 10);
    expect(summary.unknownCostCount).toBe(0);
  });

  it('sums a billed refusal and counts rate-limits as unbilled, not unknown', () => {
    // §9: a refusal arriving in a terminal status body is **billed** — "the
    // submit was accepted and billed" — and is recorded as `refused`, not
    // flattened to `error`. Its cost is real money and must be in the total.
    // The 429s beside it were never accepted into the queue, and folding them
    // into unknown-cost would make a throttled run report dozens of phantom
    // unknowns and leave the estimated-versus-billed table unusable.
    const summary = summariseCost([
      record({ outcome: 'rate-limited', attempts: 1, costUsd: null, billableUnits: null, accepted: false }),
      record({ outcome: 'rate-limited', attempts: 2, costUsd: null, billableUnits: null, accepted: false }),
      record({ outcome: 'refused', attempts: 3, costUsd: 0.061, billableUnits: 1, accepted: true }),
    ]);

    expect(summary.totalUsd).toBeCloseTo(0.061, 10);
    expect(summary.unknownCostCount).toBe(0);
    expect(summary.unbilledCount).toBe(2);
    expect(summary.cachedCount).toBe(0);
  });

  it('classifies an unpriced failure by accepted, not by billableUnits', () => {
    // §6's ratified definition: "Unknown cost counts only rows that were billed
    // and whose price is unknown — an `ok` or an `accepted: true` failure with
    // `costUsd: null`… an `accepted: false` refusal cost nothing and is
    // likewise not unknown."
    //
    // The two rows below are indistinguishable to the old `billableUnits`
    // inference — both null — and §6 puts them on opposite sides. The first is
    // a failure while collecting a generation fal had already accepted and
    // billed; the second is a submit-time 422 that cost nothing. Counting the
    // second as unknown is what "makes a run of cheap refusals read as a run of
    // unpriced spend", and a refusal is the common case.
    const summary = summariseCost([
      record({ outcome: 'error', attempts: 1, costUsd: null, billableUnits: null, accepted: true }),
      record({ outcome: 'refused', attempts: 2, costUsd: null, billableUnits: null, accepted: false }),
    ]);

    expect(summary.totalUsd).toBe(0);
    expect(summary.unknownCostCount).toBe(1);
    expect(summary.unbilledCount).toBe(1);
  });

  it('counts an accepted: false row as unbilled even where billableUnits is present', () => {
    // §6 decides this by `accepted`, full stop — "an `accepted: false` refusal
    // cost nothing and is likewise not unknown" — so a stray header on an
    // unaccepted request does not resurrect the old inference.
    const summary = summariseCost([
      record({ outcome: 'refused', attempts: 1, costUsd: null, billableUnits: 3, accepted: false }),
    ]);

    expect(summary.unknownCostCount).toBe(0);
    expect(summary.unbilledCount).toBe(1);
  });

  it('counts an ok row with no amount as unknown whatever accepted says', () => {
    // An `ok` produced an image, so it was paid for. §6 lists it first in the
    // definition for exactly that reason.
    const summary = summariseCost([record({ outcome: 'ok', costUsd: null, billableUnits: null })]);

    expect(summary.unknownCostCount).toBe(1);
    expect(summary.unbilledCount).toBe(0);
  });

  it('counts a refusalExhausted skip row as unbilled and contributes 0', () => {
    // The new row shape §6 requires for a key skipped on an earlier run's
    // refusal ceiling. No request was made, so nothing was accepted and nothing
    // was charged — but it is not a `cached` row either, and reading it as one
    // would report a permanently-refusing study as free *and* successful.
    const summary = summariseCost([
      record({
        outcome: 'refused', attempts: 0, refusalExhausted: true,
        costUsd: null, billableUnits: null, accepted: false,
      }),
    ]);

    expect(summary).toStrictEqual({
      totalUsd: 0,
      unknownCostCount: 0,
      unbilledCount: 1,
      cachedCount: 0,
    });
  });

  it('never infers billing from billableUnits on a v: 1 record missing accepted', () => {
    // The shape such a record really has on disk, not a manufactured one: a
    // `v: 1` row written by Phase 3 before `accepted` and `error` raised the
    // version to 2. §6's amended trigger says how it reads — **not** as an
    // unknown version, but through field-by-field degradation naming the two
    // absent fields. Asserted here so the premise cannot rot back into a
    // comment nobody checks.
    const preAmendment = { ...record({ v: 1, outcome: 'error', costUsd: null, billableUnits: 3 }) };
    delete (preAmendment as Record<string, unknown>)['accepted'];
    delete (preAmendment as Record<string, unknown>)['error'];

    writeManifest(RUN_A, [JSON.stringify(preAmendment)]);
    const { sink, seen } = warnings();
    const [readBack] = readManifest(studyDir, RUN_A, { warn: sink });
    expect(seen.filter((message) => message.includes(MANIFEST_WARNING.unknownVersion))).toHaveLength(0);
    expect(seen.filter((message) => message.includes(MANIFEST_WARNING.missingField))).toHaveLength(2);

    // No fallback: a missing `accepted` reads as not accepted, and the row is
    // unbilled. The legacy branch that inferred billing from `billableUnits`
    // here is deleted — §6 decides billing by `accepted` and by nothing else,
    // and the inference was wrong in both directions, reading an accepted,
    // billed submit whose header was absent as provably free.
    const summary = summariseCost([readBack!]);

    expect(summary.unknownCostCount).toBe(0);
    expect(summary.unbilledCount).toBe(1);
    expect(summary.totalUsd).toBe(0);
  });

  it('is 0 with nothing unknown for a run that was entirely cache hits', () => {
    const summary = summariseCost([
      record({ requestKey: KEY_1, outcome: 'cached', costUsd: null, attempts: 0 }),
      record({ requestKey: KEY_2, outcome: 'cached', costUsd: null, attempts: 0 }),
    ]);

    expect(summary).toStrictEqual({
      totalUsd: 0,
      unknownCostCount: 0,
      unbilledCount: 0,
      cachedCount: 2,
    });
  });
});
