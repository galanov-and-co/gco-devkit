/**
 * Metadata stripping (contract.md §10) and the manifest — the writer,
 * `readManifest()` and its folds (contract.md §6). Plan steps 3.7 and 3.8.
 *
 * Three ideas carry this module, and each one is a correction of a defect that
 * has real money or real provenance behind it:
 *
 * 1. **Stripping is byte-wise and never re-encodes, and it refuses to emit a
 *    husk.** Every kept PNG chunk and JPEG segment is copied verbatim, CRCs
 *    included, and the JPEG walk stops at `SOS` with everything from there to
 *    the end copied as-is. Re-encoding through an image library is lossy for
 *    JPEG and would degrade outputs *differently per arm*, reading as a
 *    model-quality difference — the exact failure the descriptor table exists to
 *    prevent. There is no dependency here, and there must not be one. And per
 *    contract §10 the stripper **asserts its output carries image data —
 *    `IDAT` for PNG, an `SOS` scan for JPEG** — because §5's predicate checks
 *    existence, size and magic bytes, none of which can tell an image from a
 *    header-only husk that would be stored, served and graded forever.
 * 2. **Writes are one `O_APPEND` write per record, asserted whole.** A short
 *    write leaves a torn line, and a torn line is a cell's entire provenance —
 *    its cost, its seed, its reference hashes — lost silently. So the write
 *    throws, and a record that would exceed 64 KB is **reduced, never elided
 *    and never silently truncated** (§6): the identity and accounting fields are
 *    always written and only `prompt`, `params` and `referenceHashes` may go,
 *    named in `reducedFields`.
 * 3. **Reads are lenient and folds have two exceptions.** Any unparseable line
 *    is skipped with a named warning, *anywhere* in the file, because point 2's
 *    throw lands mid-run. And the fold refuses to let a later failure supersede
 *    an `ok`, or a `cached` row supersede a real attempt — without those,
 *    `show` reports `attempts: 0` and a null cost for an image that really cost
 *    money.
 *
 * Like every library module here it never exits the process. Nothing in this
 * file is an exit-3 condition: contract §1's table is closed at thirteen named
 * codes and none covers a bad container or a failed write, and §1 rules
 * explicitly that "a mid-run I/O fault is not an exit-3 condition… recorded as
 * that cell's `error` outcome (§9)". So the throws here are plain `Error`
 * subclasses, exactly as `cache.ts`'s short write is — a `MediaLabError` would
 * report the whole run as having refused to start on one cell's bad byte.
 */
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, writeSync } from 'node:fs';
import path from 'node:path';

import { MAGIC_BYTES, isLfsPointer } from './cache.js';
import { assertFullWrite, isAbsent, isRecord } from './internal.js';
import { RUN_ID_PATTERN } from './types.js';
import type { Outcome, OutputExt } from './types.js';

// ---------------------------------------------------------------------------
// Contract §10 — metadata stripping
// ---------------------------------------------------------------------------

/**
 * Why stripping refused. Internal vocabulary, deliberately **not** one of
 * contract §1's named exit codes: that table is closed at thirteen, and neither
 * of these is a precondition an operator can satisfy before the run starts.
 */
export type StripFailure = 'unhandled-container' | 'malformed-container';

/**
 * An unhandled or malformed container. Contract §10: an unhandled container
 * "**fails loudly** rather than passing bytes through, or the 'carries no
 * provider metadata' criterion passes green on an unstripped file".
 *
 * **It carries a reason and a message, and deliberately never the bytes.**
 * Contract §6: "Stripping failure discards the bytes… the unstripped provider
 * bytes are **not** retained for diagnosis: retaining them anywhere under
 * `out/` would put an unstripped object inside the tree §4 hands to a blind
 * grader… The manifest record and the container's own error are the diagnosis."
 * A `bytes` field here would be a byte-perfect copy of the unstripped object
 * travelling up the stack to whatever the runner logs or writes, which is the
 * same leak by a longer route — so the failure path drops its input on the
 * floor and this class gives it nowhere to be kept.
 */
export class MetadataStripError extends Error {
  readonly reason: StripFailure;

  constructor(reason: StripFailure, message: string) {
    super(message);
    this.name = 'MetadataStripError';
    this.reason = reason;
  }
}

/**
 * The gate each walk opens with: contract §5's magic bytes, taken from
 * `cache.ts`'s {@link MAGIC_BYTES} rather than re-declared here. One
 * declaration, so a signature can never disagree with the predicate that
 * certifies the same file a moment later — `png` is the full 8-byte PNG
 * signature and `jpg` is §5's 3-byte `FF D8 FF` prefix, which is `SOI` plus the
 * leading `FF` of whatever marker follows it.
 */
const PNG_SIGNATURE = MAGIC_BYTES.png;
const JPEG_SIGNATURE = MAGIC_BYTES.jpg;

/**
 * `SOI` alone — two bytes, where {@link JPEG_SIGNATURE} is three. The walk
 * starts at byte 2 because that is where the first marker sits; §5's third byte
 * belongs to that marker and must not be consumed as part of the header.
 */
const JPEG_SOI_LENGTH = 2;

/**
 * Contract §10's PNG **allowlist**: the structural chunks plus the colour
 * chunks. Everything else goes — `tEXt`, `iTXt`, `zTXt`, `eXIf`, `tIME` and
 * "any future chunk type… without enumeration", which is the property an
 * allowlist has and a denylist does not.
 *
 * The colour chunks are kept **deliberately**, and this is not tidiness in
 * reverse: dropping `iCCP`/`cICP` (or JPEG's `APP2`) leaves a wide-gamut image
 * untagged and changes what the grader sees. Per the PNG spec `sRGB` and `iCCP`
 * are mutually exclusive, so a file carrying only `iCCP` would lose its colour
 * space entirely — and vendors differ in which they emit, so the loss would
 * read as a per-arm quality difference. None of them names a model.
 *
 * The list also drops `acTL`/`fcTL`/`fdAT`, silently reducing an APNG to its
 * first frame. §10 accepts that: no candidate emits APNG, and if one ever does
 * it is an unhandled container that must fail loudly instead.
 */
export const PNG_KEPT_CHUNKS: readonly string[] = [
  'IHDR',
  'PLTE',
  'tRNS',
  'IDAT',
  'IEND',
  'gAMA',
  'cHRM',
  'sRGB',
  'iCCP',
  'cICP',
];

/**
 * Contract §10's JPEG keep-list: `APP0` (JFIF density), `APP2` (ICC profile),
 * `APP14` (Adobe colour transform). Every other `APPn` goes, and so does `COM`
 * — which is **not** an `APPn`, and which encoders routinely fill with a
 * generator string naming the model.
 */
export const JPEG_KEPT_APP_MARKERS: readonly number[] = [0xe0, 0xe2, 0xee];

/** `COM`, contract §10's one explicitly named non-`APPn` removal. */
const JPEG_COMMENT_MARKER = 0xfe;

/** Where the walk stops: `SOS`, and everything after it is copied verbatim. */
const JPEG_START_OF_SCAN = 0xda;

/**
 * `EOI`. Meeting it **before** `SOS` is a refusal, not a terminator: a file
 * that closes without a scan carries no image. After `SOS` it is inside the
 * verbatim copy and is never inspected.
 */
const JPEG_END_OF_IMAGE = 0xd9;

/** What {@link stripMetadata} is handed: the provider's bytes and the container they are in. */
export interface StripMetadataOptions {
  /**
   * The response bytes, **before** the §5 write. Stripping after the write
   * would let the size-and-magic predicate certify, and the cache serve, an
   * unstripped object.
   */
  bytes: Uint8Array;
  /** The descriptor's `outputExt`, which names the container. */
  ext: OutputExt;
}

/**
 * Removes provider metadata byte-wise (contract §10), returning fresh bytes.
 * Never re-encodes, and never returns the input unstripped: an extension
 * outside the two handled containers — `webp`, which §5 reserves — throws.
 *
 * The blind-grading constraint is what makes this load-bearing rather than
 * tidy: PNG text chunks and JPEG EXIF routinely name the model, and the sheet's
 * blind mode is worthless if the identity travels inside the image file.
 */
export function stripMetadata(options: StripMetadataOptions): Uint8Array {
  switch (options.ext) {
    case 'png':
      return stripPng(options.bytes);
    case 'jpg':
      return stripJpeg(options.bytes);
    default:
      throw new MetadataStripError(
        'unhandled-container',
        `cannot strip metadata from a "${String(options.ext)}" object: contract §10 handles PNG and JPEG only, ` +
          'and §5 reserves webp until §10 handles the container. Passing the bytes through unstripped would let ' +
          'the "carries no provider metadata" criterion pass green on a file that still names the model.',
      );
  }
}

/**
 * The PNG walk: signature, then `length | type | data | crc` repeatedly. Each
 * chunk carries its own CRC over its own type and data, so a kept chunk is
 * copied whole and an unkept one is dropped whole — no CRC is ever recomputed,
 * which is precisely why §10 can call this byte-wise.
 */
function stripPng(bytes: Uint8Array): Uint8Array {
  assertSignature(bytes, PNG_SIGNATURE, 'PNG');

  const kept: Uint8Array[] = [bytes.subarray(0, PNG_SIGNATURE.byteLength)];
  let offset = PNG_SIGNATURE.byteLength;

  while (offset < bytes.byteLength) {
    if (offset + 8 > bytes.byteLength) {
      throw malformed(`a PNG chunk header runs past the end of the file at byte ${String(offset)}`);
    }

    const length = readUint32(bytes, offset);
    const end = offset + 12 + length;
    if (end > bytes.byteLength) {
      throw malformed(
        `a PNG chunk at byte ${String(offset)} declares ${String(length)} data bytes, which runs past the ` +
          `end of the ${String(bytes.byteLength)}-byte file`,
      );
    }

    const type = decodeChunkType(bytes.subarray(offset + 4, offset + 8));
    if (PNG_KEPT_CHUNKS.includes(type)) kept.push(bytes.subarray(offset, end));

    // **Contract §10 rules the trailer dropped**: "Bytes after PNG's `IEND` are
    // dropped. `IEND` terminates the datastream, so anything following it is
    // outside the format and is exactly where a tool that wants to hide a
    // payload puts one." So the walk stops here and emits nothing past it. That
    // is also the allowlist's own logic reaching the one place a chunk type
    // cannot: a trailer is an unenumerated place to carry metadata, and an
    // allowlist is what removes those without enumerating them.
    if (type === 'IEND') {
      // **Contract §10's husk assertion, PNG side.** "A strip that cannot
      // produce a renderable container must fail, not emit… The stripper
      // therefore asserts its output carries image data: `IDAT` for PNG, an
      // `SOS` scan for JPEG." A PNG of `IHDR + IEND` is the husk §10 names by
      // hand: it opens with the 8-byte signature, so §5's magic-byte check
      // passes; add a `cICP` or an `iCCP` profile and it clears the 1024-byte
      // floor too — and it exists. Every axis of §5's predicate is green, so
      // `writeObject` stores it and `isCached` serves that unrenderable paid
      // object forever, to the sheet and to a grader.
      //
      // The assertion is on the **emitted** bytes rather than on the input, and
      // that is the whole difference: an input-shaped check ("this file has no
      // IDAT") passes an allowlist that dropped the IDATs it was handed, which
      // is precisely the class of regression the JPEG side's own fix
      // introduced. Asked of `kept`, it cannot be satisfied by anything but a
      // container that really carries image data.
      if (!carriesPngImageData(kept)) {
        throw malformed('a PNG carried no non-empty IDAT chunk, so it holds no image data');
      }
      return concatBytes(kept);
    }
    offset = end;
  }

  // **The principle both PNG edges obey, and the JPEG walk with them: refuse
  // where the emitted bytes could be incomplete, drop where they provably are
  // not.** A post-`IEND` trailer sits outside the container, so dropping it
  // yields a complete PNG and refusing there would discard a paid cell over
  // bytes no decoder reads. A *missing* `IEND` means the walk never saw the
  // container close, so the `IDAT` stream may itself be truncated — and a
  // truncated PNG still carries its magic bytes and clears §5's size floor, so
  // passing it on would have it certified and served forever. It is the same
  // rule that makes `EOI`-before-`SOS` a refusal below, and §10 states the
  // general form of it outright: "a strip that cannot produce a renderable
  // container must fail, not emit". §10 rules both sides of this principle now
  // — the trailer above is dropped, a missing `IEND` is refused.
  throw malformed('a PNG ended without its IEND chunk');
}

/**
 * The JPEG walk: `SOI`, then marker segments, **stopping at `SOS`**.
 *
 * Contract §10: "Everything from the `SOS` marker to `EOI` is copied verbatim:
 * entropy-coded scan data contains `0xFF` bytes that a marker walk will misread
 * as segments, and continuing past `SOS` is the single most common way this
 * task corrupts an image." The scan is emitted here by one `subarray` from the
 * `SOS` marker to the last byte — there is deliberately no loop that could
 * mistake a stuffed `FF 00`, a restart marker or a coincidental `FF D8` inside
 * the compressed data for a segment to be inspected.
 */
function stripJpeg(bytes: Uint8Array): Uint8Array {
  assertSignature(bytes, JPEG_SIGNATURE, 'JPEG');

  const kept: Uint8Array[] = [bytes.subarray(0, JPEG_SOI_LENGTH)];
  let offset = JPEG_SOI_LENGTH;

  while (offset < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      throw malformed(
        `expected a JPEG marker at byte ${String(offset)}, found 0x${(bytes[offset] ?? 0).toString(16)}`,
      );
    }

    // 0xFF is a legal fill byte before a marker; skip runs of them.
    let markerAt = offset;
    while (bytes[markerAt] === 0xff && markerAt + 1 < bytes.byteLength) markerAt += 1;
    const marker = bytes[markerAt];
    if (marker === undefined) throw malformed('a JPEG marker runs past the end of the file');

    // The scan, and everything after it, is copied without inspection — but
    // **only once the bytes about to be emitted are shown to be a scan.**
    //
    // Contract §10 asks for "an `SOS` scan", not an `SOS` marker, and the
    // difference is a third husk this file leaked: `SOI + APP2(2000) + FF DA`
    // (a bare marker at EOF) and `SOI + APP2(2000) + <SOS header, no entropy
    // data>` were both emitted, both opened `FF D8 FF`, both cleared §5's
    // 1024-byte floor on the ICC profile alone, and neither renders. It is the
    // *most* reachable form of the three, not the least: a truncated CDN
    // download of a real JPEG ends exactly here, where the `EOI` cases need a
    // malformed file to arrive at all.
    //
    // So the assertion is made symmetric with the PNG side, which already
    // required a **non-empty** `IDAT` rather than an `IDAT` chunk: what is
    // emitted must carry a well-formed scan header and at least one byte of
    // entropy-coded data behind it.
    if (marker === JPEG_START_OF_SCAN) {
      const scan = bytes.subarray(markerAt - 1);
      if (!carriesJpegScan(scan)) {
        throw malformed(
          `a JPEG's start-of-scan marker at byte ${String(markerAt - 1)} is not followed by a complete scan ` +
            'header and at least one byte of entropy-coded data, so the file carries no image',
        );
      }
      kept.push(scan);
      return concatBytes(kept);
    }

    // **`EOI` before `SOS` is refused outright**, and the refusal is absolute
    // rather than a fall-through. This is contract §10's husk rule, JPEG side,
    // and §10 now names this exact file: "a PNG of `IHDR + IEND` or a JPEG of
    // `SOI + segments + EOI` clears every gate and is stored, served and graded
    // forever as an unrenderable paid object. The stripper therefore asserts its
    // output carries image data: `IDAT` for PNG, an `SOS` scan for JPEG."
    // Reaching `EOI` here means the file carries no
    // entropy-coded scan, and any emission for it would open `FF D8 FF` and —
    // with an ICC profile aboard — clear contract §5's 1024-byte floor, so the
    // predicate would certify it on every axis, `writeObject` would store it
    // and `isCached` would serve that unrenderable object forever. That is
    // decisions.md §3's "served forever" failure arriving through the one door
    // §5 cannot see.
    //
    // Two earlier shapes of this branch both leaked. Returning on `EOI` emitted
    // the file directly. Treating `EOI` as a standalone marker and walking past
    // it was worse than useless: the walk continued into the trailing bytes, so
    // a stray `FF DA` after the `EOI` fired the `SOS` branch and emitted
    // `SOI …segments… EOI …trailer` — a scanless file again, by a longer route.
    // Refusing on the marker removes the question of what follows it entirely.
    if (marker === JPEG_END_OF_IMAGE) {
      throw malformed('a JPEG reached its EOI marker without a start-of-scan marker');
    }

    // Standalone markers carry no length: TEM (0x01) and RST0–RST7. These stay
    // on their own merits — read as length-carrying, the two bytes behind one
    // are consumed as a segment length and the segment after it is swallowed.
    // An `EOI` *after* `SOS` never reaches here: it is inside the verbatim copy
    // the `SOS` branch above returns, and is never inspected.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      kept.push(bytes.subarray(markerAt - 1, markerAt + 1));
      offset = markerAt + 1;
      continue;
    }

    const start = markerAt - 1;
    if (start + 4 > bytes.byteLength) {
      throw malformed(`a JPEG segment header at byte ${String(start)} runs past the end of the file`);
    }
    const length = readUint16(bytes, markerAt + 1);
    if (length < 2) throw malformed(`a JPEG segment at byte ${String(start)} declares a length of ${String(length)}`);

    const end = markerAt + 1 + length;
    if (end > bytes.byteLength) {
      throw malformed(
        `a JPEG segment at byte ${String(start)} declares ${String(length)} bytes, which runs past the ` +
          `end of the ${String(bytes.byteLength)}-byte file`,
      );
    }

    if (isKeptJpegSegment(marker)) kept.push(bytes.subarray(start, end));
    offset = end;
  }

  // No SOS and no EOI: the file ended inside the header. Nothing here can be a
  // valid image, and returning a header-only file would put an object in the
  // store that no viewer can render.
  throw malformed('a JPEG ended before its start-of-scan marker');
}

/**
 * Do the chunks about to be **emitted** carry image data (contract §10)?
 *
 * Asked of the kept list rather than of the input, so it can only be satisfied
 * by a container the stripper is actually producing — an input-shaped check
 * would pass a walk that dropped every `IDAT` it was handed. A zero-length
 * `IDAT` does not count: an empty zlib stream decodes to no image, and a husk
 * assembled from empty `IDAT`s would clear an emptier assertion while being
 * exactly the unrenderable object §10 refuses.
 */
function carriesPngImageData(kept: readonly Uint8Array[]): boolean {
  return kept.some(
    (chunk) =>
      chunk.byteLength >= 12 &&
      decodeChunkType(chunk.subarray(4, 8)) === 'IDAT' &&
      readUint32(chunk, 0) > 0,
  );
}

/**
 * The smallest length a `SOS` segment header can legally declare.
 *
 * The scan header is `length(2) + componentCount(1) + 2 bytes per component +
 * Ss/Se/AhAl(3)`, so its length field is `6 + 2 × components`, and a JPEG has at
 * least one component: **8**. Anything shorter cannot describe even a
 * single-component scan, so no decoder renders it — which is exactly the husk
 * §10 refuses rather than a strictness this module invented.
 */
const JPEG_MIN_SCAN_HEADER_LENGTH = 8;

/**
 * Do the bytes about to be **emitted** from the `SOS` marker onward carry an
 * actual scan (contract §10)?
 *
 * Asked of the emitted slice for the same reason {@link carriesPngImageData} is
 * asked of the kept chunks: the input's shape is not the question, what leaves
 * this function is. Three ways it can fail, and all three produce a file that
 * opens `FF D8 FF`, clears §5's size floor on a colour profile alone, and
 * renders nowhere:
 *
 * - the marker sits at EOF with no length bytes behind it (a truncated
 *   download, the commonest case of all);
 * - the declared header length is impossible, or runs past the end of the file;
 * - the header is complete but nothing follows it — a scan with no scan data.
 */
function carriesJpegScan(scan: Uint8Array): boolean {
  // `FF DA` plus the two length bytes.
  if (scan.byteLength < 4) return false;

  const length = readUint16(scan, 2);
  if (length < JPEG_MIN_SCAN_HEADER_LENGTH) return false;

  // The header occupies `scan[2 … 2 + length)`, so entropy-coded data starts at
  // `2 + length` and there must be at least one byte of it.
  return scan.byteLength > 2 + length;
}

/** §10's JPEG rule: drop every `APPn` outside the keep-list, and drop `COM`. */
function isKeptJpegSegment(marker: number): boolean {
  if (marker === JPEG_COMMENT_MARKER) return false;
  if (marker >= 0xe0 && marker <= 0xef) return JPEG_KEPT_APP_MARKERS.includes(marker);
  return true;
}

function assertSignature(bytes: Uint8Array, signature: Uint8Array, container: string): void {
  const matches =
    bytes.byteLength >= signature.byteLength &&
    signature.every((byte, index) => bytes[index] === byte);

  if (!matches) {
    throw new MetadataStripError(
      'unhandled-container',
      `these ${String(bytes.byteLength)} bytes do not open with the ${container} signature the descriptor's ` +
        'outputExt claims, so contract §10 cannot strip them. An unhandled container fails loudly rather than ' +
        'passing bytes through unstripped.',
    );
  }
}

function malformed(detail: string): MetadataStripError {
  return new MetadataStripError(
    'malformed-container',
    `${detail}. Contract §10 strips byte-wise, so a container it cannot walk is refused rather than ` +
      'half-copied — a truncated object would still carry its magic bytes and could be served forever.',
  );
}

function decodeChunkType(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes);
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) * 0x1000000 +
      ((bytes[offset + 1] ?? 0) << 16) +
      ((bytes[offset + 2] ?? 0) << 8) +
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function readUint16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Contract §6 — the manifest
// ---------------------------------------------------------------------------

/** The manifest's filename, one per run under `out/<runId>/` (contract §4). */
export const MANIFEST_FILE_NAME = 'manifest.jsonl';

/**
 * Contract §6's ceiling: "One `O_APPEND` write per record, max 64 KB." The
 * limit is measured over the **line as written**, newline included, because
 * that is what the single write stores.
 */
export const MAX_MANIFEST_RECORD_BYTES = 65_536;

/** The run directory holding one run's manifest and sheet (contract §4). */
const OUT_DIR = 'out';

/**
 * The fields contract §6 fixes, field for field and in its order — **and
 * nothing else**. It is declared apart from {@link ManifestRecord} so the
 * partition below can be proved at compile time: `ManifestRecord` carries an
 * index signature (§6 requires unknown fields to survive a read), and an index
 * signature makes `keyof` useless as a list of the fields §6 actually declares.
 * `reducedFields` is likewise **not** here — §6 makes it "present only on a
 * record reduced under the 64 KB ceiling", so it is a marker *about* a record
 * rather than one of the fields the two lists partition.
 *
 * **A record read from an older `v` may be missing one of these.** §6's
 * leniency rule is that a missing field "degrades with a named message" rather
 * than dropping the record — dropping it would lose the cost and reference
 * hashes of a cell that really ran. So a consumer of {@link readManifest} that
 * indexes a fixed field on a `v: 1` record can still see `undefined`; the
 * warning names the field. Everything this tool *writes* carries all of them.
 */
export interface ManifestRecordFields {
  /** The record format version. */
  v: number;
  /** `media-lab@<gitSha of the tool checkout>`. */
  tool: string;
  /** The sha of the study repo at run time. */
  gitSha: string;
  runId: string;
  requestKey: string;
  endpoint: string;
  armId: string;
  subjectId: string;
  replicate: number;
  /** As sent. */
  prompt: string;
  /** The resolved composition — every setting recorded. */
  params: Record<string, unknown>;
  /** Ordered as sent — the only record of what the image was made from. */
  referenceHashes: string[];
  /** `null` when the descriptor has `supportsSeed: false`. */
  seed: number | null;
  /** `out/objects/<requestKey>.<ext>`, relative to the study root. */
  file: string;
  /**
   * **THIS ATTEMPT's** `x-fal-billable-units` header value — UNITS, not
   * currency.
   *
   * **Per attempt, never cumulative — unlike `ms` and `attempts` below**, and
   * contract §6 now labels all four fields explicitly for exactly this reason:
   * "an earlier draft left `costUsd` and `billableUnits` unqualified while `ms`
   * and `attempts` beside them were explicitly cumulative, which pulls an
   * implementer toward summing a cost twice". A writer that accumulated it
   * instead would make every cost total over-report by the triangular sum of the
   * cell's attempts.
   */
  billableUnits: number | null;
  /**
   * **THIS ATTEMPT's** `descriptor.price(request, billableUnits)`.
   *
   * **Per attempt, never cumulative**, because `billableUnits` is: §6 says "sum
   * `costUsd` across a key's records to get what the key cost; read `ms` and
   * `attempts` from the last record alone". {@link summariseCost} sums it across
   * records, so a cumulative writer would report 6× the truth on a
   * three-attempt cell.
   *
   * **It is `null` on any non-`ok` attempt unless `billableUnits` is present**
   * (§6). Two of the five descriptors — `gpt-image-2` and `nano-banana-pro` —
   * price from request parameters alone, so pricing a failed attempt fal never
   * billed inflates the run total by roughly one image price *per failed
   * attempt*, and a refusal is the common case. Where fal did bill for a failed
   * attempt the header says so, and that number is what is priced.
   *
   * **This module is not where that rule is enforced** — `run.ts` computes
   * `costUsd` and is the only place that can decline to. It is stated here
   * because this is where §6's record is defined, and {@link summariseCost} is
   * correct given it: a non-`ok` row with a null cost is classified by
   * {@link ManifestRecord.accepted}, never priced by inference.
   */
  costUsd: number | null;
  /** **CUMULATIVE** wall-clock for this key in this run, including upload. */
  ms: number;
  /** **CUMULATIVE** count including this attempt — so 1 on the first record. */
  attempts: number;
  /** `false` on every record but the last of an exhausted key. */
  refusalExhausted: boolean;
  /**
   * Did fal accept this request into the queue — did a `request_id` come back
   * (contract §8)?
   *
   * **`false` on both synthetic rows, and that is contract now.** §6: "The two
   * synthetic rows carry fixed values for the fields no attempt supplied. A
   * `cached` row and a `refusalExhausted` skip row each carry `accepted:
   * false`, `ms: 0` and `error: null` — no request was made, so no wall-clock is
   * attributable and nothing was billed." It is also what keeps §6's cost rule
   * right: a skip row lands in `unbilledCount` rather than reading as unpriced
   * spend.
   *
   * It is what makes "was this row billed" decidable, and §6's "unknown cost"
   * definition keys on it: "an `ok` or an `accepted: true` failure with
   * `costUsd: null`… an `accepted: false` refusal cost nothing and is likewise
   * not unknown". Inferring billing from a non-null `billableUnits` instead —
   * which this module used to do — makes a run of cheap refusals read as a run
   * of unpriced spend.
   */
  accepted: boolean;
  /**
   * The attempt's error message.
   *
   * **`null` on every `ok` and every `cached` row, without exception** (§6):
   * "A row that needs to explain itself is not an `ok` row; reclassify it
   * rather than annotating it." The `refusalExhausted` skip row carries `null`
   * too, by §6's synthetic-row rule.
   *
   * **`error` is not the failure predicate, and never was.** §6 rules it by
   * name: "`outcome` is the failure predicate, not `error`. A consumer asks
   * `outcome !== 'ok' && outcome !== 'cached'`. `error !== null` looks
   * equivalent and is not: the `refusalExhausted` skip row is a genuine failure
   * carrying `error: null` by the synthetic-row rule above, so the tempting
   * predicate reports a permanently refusing key as fine." This comment used to
   * claim the opposite — that the null rule "is what makes `error !== null` a
   * usable failure predicate for the review surface and the git helpers" —
   * which is the two surfaces §6 names as the ones it under-reports on.
   *
   * **`error` is still un-droppable, for a different and still-good reason.**
   * §6's always-written list carries it because a reduction that dropped it
   * would lose the *diagnostic string* — the only record of what the vendor
   * actually said about a failed cell, on precisely the oversized records a
   * vendor's own error body produces. Losing the classification is not the
   * risk; losing the explanation is.
   *
   * Nothing in this module can break either property: it never constructs a
   * record, never writes a field into one, and never rewrites `error` — the
   * reduction below cannot drop it (it is an always-written field), the fold
   * chooses whole records rather than merging fields, and
   * {@link summariseCost} only reads. The invariant is `run.ts`'s to establish
   * at construction, and this module's to preserve.
   */
  error: string | null;
  outcome: Outcome;
  /** ISO-8601 UTC. */
  at: string;
}

/**
 * One manifest record as it is written and read.
 *
 * The index signature is not slack: §6 requires reads to **preserve unknown
 * fields**, and states the consequence — "There is no reserved `metrics` field.
 * Reads preserve unknown fields, so attaching scores later is provably not a
 * format break." A record read from disk therefore carries whatever a later
 * version wrote, and this type says so.
 */
export interface ManifestRecord extends ManifestRecordFields {
  /**
   * Present **only** on a record reduced under §6's 64 KB ceiling, naming which
   * of `prompt`, `params` and `referenceHashes` went. Absent otherwise — which
   * is why it is not in {@link MANIFEST_FIELDS}, whose members a lenient read
   * warns about when missing.
   */
  reducedFields?: string[];
  /** Unknown fields are preserved verbatim across a read (contract §6). */
  [unknownField: string]: unknown;
}

/**
 * **The partition contract §6 declares, made structural.**
 *
 * §6 fixes two lists: the identity and accounting fields that "are always
 * written", and the droppable `prompt` · `params` · `referenceHashes` — and it
 * declares the second **exhaustive**, "so the two lists partition the record and
 * no future field becomes silently droppable by omission". Two parallel arrays
 * cannot express that; this can. `Record<keyof ManifestRecordFields, …>` makes
 * the mapping **total** — adding a field to {@link ManifestRecordFields} without
 * classifying it here is a compile error, not a silent widening — and the value
 * type makes `'always' | 'reducible'` the only two homes a field can have. The
 * three lists below are *derived* from it, so they cannot drift apart or from
 * the record.
 *
 * The declaration order is §6's field order, and `Object.entries` preserves it
 * for string keys, so {@link MANIFEST_FIELDS} reads in the contract's order and
 * a reviewer can diff the two by eye.
 */
const MANIFEST_FIELD_PARTITION: Record<keyof ManifestRecordFields, 'always' | 'reducible'> = {
  v: 'always',
  tool: 'always',
  gitSha: 'always',
  runId: 'always',
  requestKey: 'always',
  endpoint: 'always',
  armId: 'always',
  subjectId: 'always',
  replicate: 'always',
  prompt: 'reducible',
  params: 'reducible',
  referenceHashes: 'reducible',
  seed: 'always',
  file: 'always',
  billableUnits: 'always',
  costUsd: 'always',
  ms: 'always',
  attempts: 'always',
  refusalExhausted: 'always',
  // §6's always-written list now names both, ratified on 2026-08-16. `error` is
  // un-droppable because it is the **diagnostic string**: it is the only record
  // of what the vendor said about a failed cell, and the records the reduction
  // fires on are exactly the ones an oversized vendor error body produces, so a
  // droppable `error` would lose the explanation precisely where it is needed.
  // It is *not* un-droppable to protect a failure predicate — §6 rules that
  // "`outcome` is the failure predicate, not `error`", because the
  // `refusalExhausted` skip row is a genuine failure carrying `error: null`.
  // `outcome` is on the same always-written list, so the classification the
  // consumer actually asks for survives the reduction on its own.
  accepted: 'always',
  error: 'always',
  outcome: 'always',
  at: 'always',
};

const MANIFEST_FIELD_ENTRIES = Object.entries(MANIFEST_FIELD_PARTITION);

/**
 * Contract §6's fields, in its order — the list a lenient read checks a record
 * against, and the union of the two lists below.
 *
 * `reducedFields` is deliberately **absent**: §6 declares it "present only on a
 * record reduced under the 64 KB ceiling", so listing it here would fire a
 * missing-field warning on every ordinary record and train the operator to
 * ignore the warning that matters.
 */
export const MANIFEST_FIELDS: readonly string[] = MANIFEST_FIELD_ENTRIES.map(([field]) => field);

/**
 * The fields contract §6 requires a reduction to keep: "the identity and
 * accounting fields — `v`, `tool`, `gitSha`, `runId`, `requestKey`, `endpoint`,
 * `armId`, `subjectId`, `replicate`, `seed`, `file`, `billableUnits`,
 * `costUsd`, `ms`, `attempts`, `refusalExhausted`, `accepted`, `error`,
 * `outcome`, `at` — are always written".
 *
 * Exported as the counterpart of {@link MANIFEST_REDUCIBLE_FIELDS} rather than
 * left implicit, because §6's claim is about the **pair**: the two lists
 * partition the record, and a partition needs both halves nameable to be
 * checkable.
 */
export const MANIFEST_ALWAYS_WRITTEN_FIELDS: readonly string[] = MANIFEST_FIELD_ENTRIES
  .filter(([, home]) => home === 'always')
  .map(([field]) => field);

/**
 * The **only** fields contract §6 permits a 64 KB reduction to drop: "only
 * `prompt`, `params` and `referenceHashes` are dropped, with `reducedFields:
 * string[]` naming what went. **The droppable list is exhaustive**, so the two
 * lists partition the record and no future field becomes silently droppable by
 * omission."
 *
 * The order is the order they are dropped in, and the reduction stops as soon
 * as the line fits — so a record loses as *few* fields as the ceiling allows,
 * along a fixed order a reader can predict rather than one that depends on
 * which field happened to be biggest. The order itself is deliberate:
 * `referenceHashes` is last because it is "the only record of what it was made
 * from" and a nine-reference cell costs only ~600 bytes, while `prompt` is
 * first because it is the field a study can make arbitrarily large by editing
 * one line.
 */
export const MANIFEST_REDUCIBLE_FIELDS: readonly string[] = MANIFEST_FIELD_ENTRIES
  .filter(([, home]) => home === 'reducible')
  .map(([field]) => field);

/**
 * The names a lenient read's warnings carry, so a caller — and a test — can
 * match on a stable token rather than on prose.
 *
 * **Contract §6 names these three**: "The lenient read's warnings are
 * `W_`-prefixed and deliberately outside §1's closed exit-code table —
 * `W_TORN_LINE` · `W_UNKNOWN_VERSION` · `W_MISSING_FIELD`. They name a skipped
 * line, never a process exit; §1's codes all end a run, and a warning that ends
 * a run is not lenient." The spellings below are those three, exactly.
 */
export const MANIFEST_WARNING = {
  /** A line that is not parseable JSON, or does not parse to an object. */
  tornLine: 'W_TORN_LINE',
  /**
   * A record whose `v` **exceeds** {@link MANIFEST_VERSION} — a newer writer's
   * format, carrying fields this reader has no name for.
   *
   * **It never fires on a `v` that merely differs**, which §6 settled on
   * 2026-08-16: "`W_UNKNOWN_VERSION` fires when `v` exceeds the reader's own
   * version, not when it differs — a lower `v` is an older record the lenient
   * read degrades field-by-field, which is `W_MISSING_FIELD`'s job." That
   * distinction is load-bearing rather than tidy. A `v: 1` record is a real
   * shape that exists in the wild — Phase 3 wrote some during development,
   * before `accepted` and `error` raised `v` to 2 — and it is missing exactly
   * two fields. Warning "unknown version" on it points the operator at a format
   * break that did not happen, while the two `W_MISSING_FIELD`s say precisely
   * what was lost and on which line.
   *
   * A present-but-unusable `v` — a string, `null`, `NaN` — is warned about here
   * too, and that is a derivation rather than an invention: §6 closes the
   * warning set at three, such a line parses (so it is not `W_TORN_LINE`) and
   * carries the field (so it is not `W_MISSING_FIELD`), leaving this one or
   * silence. Reading it as *older* is the unsafe half of the guess — it would
   * apply the degrading read to what may be a newer record.
   *
   * It is raised **once per record**, before the per-field pass, so a record
   * missing six fields reads as one version warning followed by six field
   * warnings rather than as seven unexplained ones.
   */
  unknownVersion: 'W_UNKNOWN_VERSION',
  /** A field contract §6 fixes is absent from a record. */
  missingField: 'W_MISSING_FIELD',
} as const;

/**
 * The `v` this writer stamps and this reader recognises.
 *
 * **It is 2 as of 2026-08-16**, raised from 1 when `accepted` and `error` were
 * added to §6's record: "a field addition raises it, so the version answers
 * 'which fields should this record have' rather than being decorative." A
 * record carrying a *higher* `v` is read leniently and warned about with
 * {@link MANIFEST_WARNING.unknownVersion}; a record carrying a lower one is an
 * older shape whose absent fields are named by
 * {@link MANIFEST_WARNING.missingField}, one per field. Neither is ever
 * dropped — both still carry what a cell was made from and what it cost.
 */
export const MANIFEST_VERSION = 2;

/** Identifies one run's manifest within one study. */
export interface ManifestRef {
  /** The resolved study directory (contract §1's `--study` resolution). */
  studyDir: string;
  /** The run's `runId` (contract §3). */
  runId: string;
}

/** Where one run's manifest lives: `<study>/out/<runId>/manifest.jsonl` (contract §4). */
export function manifestPath(options: ManifestRef): string {
  return path.join(options.studyDir, OUT_DIR, options.runId, MANIFEST_FILE_NAME);
}

/**
 * A record that is **still** over contract §6's 64 KB ceiling after a full
 * reduction — every one of `prompt`, `params` and `referenceHashes` dropped and
 * the identity and accounting fields alone exceeding the ceiling.
 *
 * **This is a guard against a state §2 now prevents, not an unruled gap.** §2
 * caps `arm.id`, `subject.id` and `endpoint` at 64 characters each at config
 * load, refusing longer ones with `E_CONFIG_INVALID`, "so §6's 64 KB manifest
 * record is always reducible: those three are the only unbounded strings §6
 * declares un-droppable". §6 draws the conclusion: a record irreducibly over the
 * ceiling "cannot arise", and this refusal "remains the residual, and should
 * never fire".
 *
 * It is kept rather than deleted because the alternative to firing is silent
 * corruption. Of the outcomes §6 discusses, two are explicitly forbidden —
 * eliding the record ("the one unacceptable outcome") and silently truncating
 * it — and the third, writing past the ceiling, breaks the
 * single-`O_APPEND`-write discipline that keeps every line parseable under
 * concurrency 4, so it would tear this record *and* whichever cell appended
 * next. Failing loudly is what is left: nothing is written, and §1's ruling on
 * mid-run I/O faults makes it that cell's `error` outcome rather than an exit-3
 * condition.
 *
 * **And §6's "cannot arise" is stronger than §2 delivers — a reported
 * finding.** The three caps bound the ids, but the same amendment made `error`
 * un-droppable, and `error` is a **vendor** string with nothing bounding it: a
 * 70 KB provider error message still yields a record with nothing left to drop.
 * `run.ts` is told to bound the message at construction, which is the right
 * place for it — but that is a second, un-contracted precondition §6's argument
 * does not name, so this residual still guards a reachable state rather than an
 * impossible one.
 */
export class ManifestRecordTooLargeError extends Error {
  readonly bytes: number;

  constructor(message: string, bytes: number) {
    super(message);
    this.name = 'ManifestRecordTooLargeError';
    this.bytes = bytes;
  }
}

/** Serialises a record exactly as {@link appendManifestRecord} writes it. */
function manifestLine(record: ManifestRecord): Buffer {
  return Buffer.from(`${JSON.stringify(record)}\n`, 'utf8');
}

/**
 * Contract §6's reduction: **reduce, never elide and never silently truncate**.
 *
 * A record whose line would exceed {@link MAX_MANIFEST_RECORD_BYTES} gives up
 * `prompt`, `params` and `referenceHashes` — and **only** those, one at a time
 * and only as far as the ceiling requires — with `reducedFields` naming what
 * went. Every field in {@link MANIFEST_ALWAYS_WRITTEN_FIELDS} survives, `error`
 * and `accepted` among them: §6's ratified always-written list names all twenty,
 * and its droppable list is **declared exhaustive** "so the two lists partition
 * the record and no future field becomes silently droppable by omission".
 *
 * Both lists are derived from {@link MANIFEST_FIELD_PARTITION} rather than
 * written out here, which is what makes the exhaustiveness structural: a field
 * added to the record must be classified before this file compiles, so the
 * droppable set cannot widen by omission — and `reducedFields` can never name
 * `error`, because dropping it is not a thing this function can express.
 *
 * **Why the record is never dropped instead.** §6: "Dropping the record
 * entirely is the one unacceptable outcome: a paid cell with no row is
 * invisible to `sheet`, to the fold, to the exit status and to `show`, which is
 * the precise failure the `cached` row exists to prevent, wearing a different
 * hat. A reduced row keeps the money visible; a missing row loses it."
 *
 * Returns the record unchanged when it already fits, and when it does not fit
 * even after everything droppable has gone — {@link appendManifestRecord} is
 * where that residual case is refused, since only the writer knows nothing was
 * written.
 */
export function reduceManifestRecord(record: ManifestRecord): ManifestRecord {
  if (manifestLine(record).byteLength <= MAX_MANIFEST_RECORD_BYTES) return record;

  const dropped: string[] = [];
  let reduced = record;

  for (const field of MANIFEST_REDUCIBLE_FIELDS) {
    // A field that is already absent is not something that "went", so it never
    // reaches `reducedFields`: the list names what a reader has lost, and
    // naming a field the record never carried would send `show` looking for
    // provenance that never existed.
    if (Object.hasOwn(reduced, field)) {
      dropped.push(field);
      reduced = { ...withoutFields(reduced, dropped), reducedFields: [...dropped] };
    }
    if (manifestLine(reduced).byteLength <= MAX_MANIFEST_RECORD_BYTES) break;
  }

  return dropped.length === 0 ? record : reduced;
}

/**
 * A copy of `record` with `fields` absent — rebuilt rather than `delete`d, so
 * every other field (including the unknown ones §6 requires a read to preserve)
 * survives verbatim and nothing is mutated for a caller still holding the
 * original.
 */
function withoutFields(record: ManifestRecord, fields: readonly string[]): ManifestRecord {
  return Object.fromEntries(
    Object.entries(record).filter(([key]) => !fields.includes(key)),
  ) as unknown as ManifestRecord;
}

/** What {@link appendManifestRecord} is handed. */
export interface AppendManifestOptions extends ManifestRef {
  record: ManifestRecord;
}

/**
 * Appends one record, contract §6's way: **one `O_APPEND` write per record**,
 * at most 64 KB, with the returned byte count asserted against the buffer
 * length and a throw on a short write.
 *
 * Each part of that sentence is load-bearing:
 *
 * - **One write.** With concurrency 4 (contract §1) four cells finish at
 *   arbitrary moments. A single `O_APPEND` write of a whole line is what keeps
 *   every line individually parseable; two writes per record would interleave
 *   and tear lines that nothing failed to produce.
 * - **The size ceiling, applied before the file is opened.** A prompt or a
 *   `params` blob can be arbitrarily large, and a record written past the
 *   ceiling would be a torn line — so an oversized record is **reduced** per
 *   §6 ({@link reduceManifestRecord}): identity and accounting kept, only
 *   `prompt`/`params`/`referenceHashes` dropped, `reducedFields` naming what
 *   went. It is never elided and never cut to fit. Only a record still over the
 *   ceiling with everything droppable gone is refused by name
 *   ({@link ManifestRecordTooLargeError}), with nothing written.
 * - **The short-write assertion.** POSIX permits `write(2)` to store fewer
 *   bytes than it was handed. Unasserted, that is exactly the torn line the
 *   lenient read has to skip — the cell's cost, seed and reference hashes gone
 *   with no error anywhere. The same discipline `cache.ts` applies to objects.
 *
 * The throws are plain `Error`s by contract §1's ruling on mid-run I/O faults:
 * the runner records the cell's `error` outcome (§9) and the run folds to exit
 * 1. They are never a `MediaLabError`.
 */
export function appendManifestRecord(options: AppendManifestOptions): void {
  const line = manifestLine(reduceManifestRecord(options.record));
  if (line.byteLength > MAX_MANIFEST_RECORD_BYTES) {
    throw new ManifestRecordTooLargeError(
      `a manifest record for requestKey ${String(options.record.requestKey)} still serialises to ` +
        `${String(line.byteLength)} bytes with every field contract §6 permits a reduction to drop ` +
        `(${MANIFEST_REDUCIBLE_FIELDS.join(', ')}) already gone, over §6's ` +
        `${String(MAX_MANIFEST_RECORD_BYTES)}-byte ceiling. §6 requires the identity and accounting fields to ` +
        'be written always, so there is nothing left to reduce; it is refused rather than truncated (a torn ' +
        'line loses the cell) or written past the ceiling (which would break the single-write discipline and ' +
        'tear the next cell too). §6 says this should never fire — §2 caps arm.id, subject.id and endpoint at ' +
        '64 characters so the record is always reducible — so reaching it means an un-droppable field grew ' +
        'unbounded, and the vendor-supplied `error` message is the one §2 does not cap.',
      line.byteLength,
    );
  }

  const file = manifestPath(options);
  mkdirSync(path.dirname(file), { recursive: true });

  const handle = openSync(file, 'a');
  let unhealed = false;
  try {
    const written = writeSync(handle, line);
    if (written !== line.byteLength) {
      // Re-seat the file on a line boundary before throwing. A short write
      // stops mid-record, so the torn tail carries **no newline** — and the
      // next successful append would then concatenate onto it, turning one
      // lost record into two: §6 tolerates a torn line, but not a tear that
      // eats the next paid cell's cost, seed and reference hashes. Best-effort
      // by construction: if this write fails too, the original fault is still
      // the one that gets reported.
      let reseated = false;
      try {
        reseated = writeSync(handle, '\n') === 1;
      } catch {
        // Nothing more to do — the assertion below is the reported fault, and
        // the operator is told below whether the tear was healed.
      }
      if (!reseated) unhealed = true;
    }
    assertFullWrite({
      written,
      expected: line.byteLength,
      file,
      consequence:
        'Contract §6 requires the write to assert its byte count and throw, because an unasserted short ' +
        'write leaves a torn line the lenient read then skips — losing that cell’s provenance silently.' +
        (unhealed
          ? ' The file could not be re-seated on a line boundary; the next append will concatenate onto ' +
            'the torn record, so a second cell will be lost too.'
          : ''),
    });
  } finally {
    closeSync(handle);
  }
}

/** Options {@link readManifest} accepts beyond the two contract §6 fixes. */
export interface ReadManifestOptions {
  /**
   * Where a lenient read's warnings go. Defaults to `console.warn`.
   *
   * It exists because §6's leniency is only useful if a caller can *see* it: a
   * skipped line means a cell's provenance is gone, and the CLI, a test, or a
   * later `log` needs to be able to count those rather than watch them scroll
   * past. It is a third **optional** parameter so the signature §6 fixes —
   * `readManifest(studyDir, runId?)` — is unchanged for every existing caller.
   */
  warn?: (message: string) => void;
}

/**
 * Contract §6's **only** manifest parser: `readManifest(studyDir, runId?)`.
 * `sheet`, `show`, `log`, `keep` and `drop` all call it — `keep` and `drop` to
 * compute their `Run:` trailers (§11).
 *
 * Omitting `runId` reads **every run in `runId` order**, which is what makes
 * `show` a cross-run answer. `runId`s are UTC and sortable by construction
 * (§3), so lexicographic order is chronological order.
 *
 * **Reads are lenient** (§6), in the two ways the section names:
 *
 * - **Any unparseable line is skipped with a named warning — anywhere in the
 *   file.** Not only a truncated final one: the writer throws on a short write,
 *   and that throw lands mid-run, so the tear is wherever the run died.
 *   Tolerating only a trailing tear would drop every record after it, which on
 *   a 48-cell study is most of the run.
 * - **A missing field on an older `v` degrades with a named message.** The
 *   record is still returned: dropping it would discard the cost and reference
 *   hashes of a cell that really ran, which is a worse answer than a warning.
 *
 * Unknown fields are preserved verbatim, so attaching scores later is provably
 * not a format break.
 */
export function readManifest(
  studyDir: string,
  runId?: string,
  options: ReadManifestOptions = {},
): ManifestRecord[] {
  const warn = options.warn ?? ((message: string): void => {
    console.warn(message);
  });
  const runIds = runId === undefined ? runIdsInStudy(studyDir) : [runId];

  const records: ManifestRecord[] = [];
  for (const id of runIds) {
    const file = manifestPath({ studyDir, runId: id });

    let contents: string;
    try {
      contents = readFileSync(file, 'utf8');
    } catch (error) {
      // A run directory with no manifest is not an error: `--dry-run` writes
      // no manifest and no runId at all, and `sheet` may have emitted into a
      // directory a run never reached. **Only that case is swallowed.** A bare
      // `catch` here would turn `EACCES`, `EISDIR` or `EIO` into "this run had
      // no records", and a whole study would read as empty with nothing said.
      // `isAbsent` is `internal.ts`'s shared ENOENT-only test, so this module
      // and `grades.ts` cannot drift on what "absent" means for one study.
      if (isAbsent(error)) continue;
      throw error;
    }

    // Contract §4: manifests are text and must never be LFS-tracked, "or `log`
    // reads pointer files on a fresh clone". They are excluded by construction,
    // so a pointer here means the study's `.gitattributes` is wrong — and the
    // failure mode without this check is the quiet one: a ~130-byte pointer
    // parses as no records at all, so every command reports an empty study
    // rather than a misconfigured one.
    if (isLfsPointer(Buffer.from(contents.slice(0, 64), 'utf8'))) {
      throw new Error(
        `${file} is a git-lfs pointer, not a manifest. Contract §4 excludes manifests from the study's LFS ` +
          'patterns by construction, so this study is mis-tracked; run `git lfs pull` to recover the file and ' +
          'fix `.gitattributes` before the next run, or every command will report an empty study.',
      );
    }

    // A BOM ahead of the first record would make that line unparseable and
    // cost the run's first cell for a byte no writer here emits.
    const lines = contents.replace(/^﻿/, '').split('\n');
    for (const [index, line] of lines.entries()) {
      if (line.trim() === '') continue;
      const parsed = parseManifestLine(line);
      if (parsed === null) {
        warn(
          `${MANIFEST_WARNING.tornLine}: ${file}:${String(index + 1)} is not a parseable manifest ` +
            'record and was skipped. A short write throws mid-file (contract §6), so a torn line can be ' +
            'anywhere; the records around it are still read.',
        );
        continue;
      }

      // **Contract §6's trigger: `v` *exceeding* this reader's version, never
      // merely differing from it.** A lower `v` is an older record, and §6
      // hands it to the field pass below — "a lower `v` is an older record the
      // lenient read degrades field-by-field, which is `W_MISSING_FIELD`'s
      // job". So a `v: 1` row (the shape Phase 3 wrote before `accepted` and
      // `error` raised `v` to 2) produces exactly two missing-field warnings
      // naming those two fields, and no version warning at all.
      //
      // Raised once per record and ahead of the field pass, so a newer record
      // reads as "this is v3" plus its consequences rather than as a handful of
      // unexplained warnings.
      if (exceedsReaderVersion(parsed['v'])) {
        warn(
          `${MANIFEST_WARNING.unknownVersion}: ${file}:${String(index + 1)} carries ` +
            `v=${String(parsed['v'] ?? 'absent')}, which is beyond this reader's v=${String(MANIFEST_VERSION)}. ` +
            'The record is kept and its unknown fields preserved — contract §6 degrades rather than dropping ' +
            'it — but it may carry fields, or field meanings, this version has no name for.',
        );
      }

      // A record the writer reduced under §6's ceiling is *legitimately*
      // missing a field, and the loss is still worth a warning — that cell's
      // prompt or reference hashes are gone from this run's record. What would
      // be wrong is blaming the version for it, which sends the operator
      // looking for a format break that never happened.
      const reduced = parsed['reducedFields'];
      const reducedHere = Array.isArray(reduced) ? reduced.map(String) : [];

      for (const field of MANIFEST_FIELDS) {
        if (Object.hasOwn(parsed, field)) continue;
        warn(
          `${MANIFEST_WARNING.missingField}: ${file}:${String(index + 1)} has no "${field}" ` +
            (reducedHere.includes(field)
              ? `(reducedFields names it: the record was over contract §6's ` +
                `${String(MAX_MANIFEST_RECORD_BYTES)}-byte ceiling and this field was dropped to fit). ` +
                'The record is kept, and every identity and accounting field with it.'
              : `(v=${String(parsed['v'] ?? 'absent')}). The record is kept — contract §6 degrades rather ` +
                'than dropping it, since it still carries what the cell was made from.'),
        );
      }

      records.push(parsed as ManifestRecord);
    }
  }

  return records;
}

/**
 * Every `runId` a study holds, in `runId` order. Exported because `readManifest`
 * is not the only caller that needs the list — `log` and the `Run:` trailers
 * (§11) enumerate runs too, and a second directory walk elsewhere would be a
 * second definition of "what counts as a run".
 *
 * "What counts as a run" is `RUN_ID_PATTERN` — contract §3's shape, shared with
 * the writer in `run.ts` rather than restated here. It has to be a shape test
 * rather than "every directory": `out/` also holds `objects/`, `.tmp/` and
 * `grades.jsonl`, and reading those as runs would either fail or, worse,
 * quietly return nothing.
 */
export function runIdsInStudy(studyDir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(path.join(studyDir, OUT_DIR));
  } catch (error) {
    // A study that has never been run has no `out/` — that is the empty
    // answer, and `isAbsent` (ENOENT only) is the shared test for it.
    // Anything else is a real fault: `ENOTDIR` in particular means `<study>/out`
    // is a regular file, which is a **broken** study rather than a fresh one,
    // and swallowing it would report every command as finding no runs at all.
    if (isAbsent(error)) return [];
    throw error;
  }

  return entries.filter((entry) => RUN_ID_PATTERN.test(entry)).sort();
}

/**
 * Does this record's `v` reach past what this reader knows (contract §6)?
 *
 * Three cases, and §6 decides two of them outright:
 *
 * - **A numeric `v` above {@link MANIFEST_VERSION}** — yes. A newer writer's
 *   format, whose extra fields survive the read but whose meaning this version
 *   cannot vouch for.
 * - **A numeric `v` at or below it** — no. An older or current record; §6 sends
 *   an older one to the field pass, where each absent field is named
 *   individually. `v: 1` is the concrete case: two `W_MISSING_FIELD`s naming
 *   `accepted` and `error`, and no version warning.
 * - **A `v` that is absent, or present but not a usable number** — an absent
 *   one is the field pass's business (`v` is itself one of §6's fields, so it
 *   is named there). A present-but-unusable one cannot be compared, and the
 *   safe half of the guess is to treat it as beyond this reader rather than
 *   silently older: an older reading applies the degrading read to what may be
 *   a newer record, while this one only over-warns on a malformed line.
 */
function exceedsReaderVersion(version: unknown): boolean {
  if (version === undefined) return false;
  if (typeof version !== 'number' || !Number.isFinite(version)) return true;

  return version > MANIFEST_VERSION;
}

function parseManifestLine(line: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }

  return isRecord(value) ? value : null;
}

// ---------------------------------------------------------------------------
// Contract §6 — the fold, and its two exceptions
// ---------------------------------------------------------------------------

/** The three attempt outcomes that must never displace a recorded `ok`. */
const FAILURE_OUTCOMES: readonly Outcome[] = ['refused', 'rate-limited', 'error'];

/**
 * Contract §6's fold: **last-wins per `requestKey`, with two exceptions**. The
 * returned map is keyed by `requestKey`, in first-seen order.
 *
 * Both exceptions are load-bearing, and both were written down because the
 * naive last-wins answer is wrong in a way that costs money or hides it:
 *
 * 1. **An `ok` is never superseded by a later `refused`, `rate-limited` or
 *    `error`** — "a good image is not replaced by a broken row". The object is
 *    on disk and was paid for; a later failing attempt on the same key does not
 *    un-generate it. Without this the run's exit status (§1, decided on the
 *    fold) flips to 1 for a cell that succeeded.
 * 2. **A `cached` record never supersedes a non-`cached` one**; it folds in
 *    only when no attempt record exists for that key. Otherwise `show` — which
 *    is defined on the cross-run fold — reports `attempts: 0` and a null cost
 *    for an image that really cost money, "destroying the provenance that is
 *    `show`'s whole purpose".
 *
 * Note what the exceptions do *not* say. A later `ok` supersedes an earlier
 * failure, which is what makes "a cell that failed once and succeeded on retry
 * is a success" (§1) true. And a `cached` row is not an `ok` row: a later
 * failure does supersede one, since the first exception protects a generated
 * image rather than any successful-looking row.
 *
 * **The `refusalExhausted` skip row folds as an attempt, not as a cache hit.**
 * §6: "A key skipped for `refusalExhausted` still gets a record — `outcome:
 * "refused"`, `attempts: 0`, `refusalExhausted: true`, `costUsd: null`… It is
 * not a `cached` row and must not fold as one." Nothing here special-cases it,
 * and that is the point: it is a `refused` row, so exception 2 does not reach
 * it (it is not `cached`) and exception 1 still protects an earlier `ok` from
 * it. Its `attempts: 0` is the one thing that makes it *look* like a cache hit,
 * and `attempts` is deliberately not what either exception tests — a fold keyed
 * on `attempts === 0` would let a permanently-refusing key be superseded away
 * and take the run's exit-1 with it.
 *
 * A record with no `requestKey` — possible only on a degraded older-`v` read —
 * cannot be keyed and is skipped; the read already warned about it.
 */
export function foldManifest(records: readonly ManifestRecord[]): Map<string, ManifestRecord> {
  const folded = new Map<string, ManifestRecord>();

  for (const record of records) {
    const key = record.requestKey;
    if (typeof key !== 'string' || key === '') continue;

    const existing = folded.get(key);
    if (existing === undefined || supersedes(record, existing)) folded.set(key, record);
  }

  return folded;
}

/** Does `incoming` replace `existing` under §6's last-wins rule and its two exceptions? */
function supersedes(incoming: ManifestRecord, existing: ManifestRecord): boolean {
  // Exception 2: a cache hit folds in only where no attempt record exists.
  if (incoming.outcome === 'cached') return false;
  // Exception 1: a good image is not replaced by a broken row.
  if (existing.outcome === 'ok' && FAILURE_OUTCOMES.includes(incoming.outcome)) return false;

  return true;
}

/**
 * What a run cost, and how much of that is unknown — contract §6's **two
 * different nulls**, kept apart.
 *
 * It sums over **records**, not over the fold, because `billableUnits` is a
 * per-response header and `costUsd` is `price()` of it: two billed attempts on
 * one cell are two real charges, and the fold keeps only one of them.
 *
 * **This depends on the writer recording `costUsd` per attempt** (see
 * {@link ManifestRecord.costUsd}), which contract §6 now labels on the record
 * itself — `costUsd` and `billableUnits` are THIS ATTEMPT's, `ms` and
 * `attempts` are CUMULATIVE — and it is still the invariant a `run.ts` author
 * is most likely to break by following `ms` and `attempts` into the cumulative
 * reading.
 */
export interface CostSummary {
  /** The sum of every known `costUsd`. A `cached` row contributes 0. */
  totalUsd: number;
  /**
   * How many rows were **billed but carry no amount** — contract §6's ratified
   * definition: "Unknown cost counts only rows that were billed and whose price
   * is unknown — an `ok` or an `accepted: true` failure with `costUsd: null`."
   * `log` prints a blank cost column for these rather than a zero, and the
   * estimated-versus-billed table records the absence. This is real spend of
   * unknown size.
   *
   * Kept apart from {@link unbilledCount} deliberately, and §6 now requires the
   * split: folding the two together inflates reported unknown spend on any
   * throttled or refusing run — "anything else makes a run of cheap refusals
   * read as a run of unpriced spend".
   */
  unknownCostCount: number;
  /**
   * How many rows were **never billed at all** — an `accepted: false` row: a
   * 429, a submit-time 422 refusal, or a transport error that never reached an
   * accepted submit. Zero cost, and zero uncertainty.
   *
   * §6 draws the line and names the field that decides it: "an `accepted:
   * false` refusal cost nothing and is likewise not unknown". The ambiguity an
   * earlier reading had to guess at — a 422 refusal (never billed) versus a
   * refusal arriving in a terminal status body (billed) — is exactly what
   * `accepted` settles, so nothing here infers billing from `billableUnits` any
   * more.
   */
  unbilledCount: number;
  /** How many rows were cache hits — free, and not missing data. */
  cachedCount: number;
}

/**
 * Totals a run's cost from its records (contract §6).
 *
 * The distinction this function exists to preserve: **a `cached` row's `null`
 * is not an absent `x-fal-billable-units` header.** A cache hit contributes 0
 * and is never counted as unknown-cost — "a re-run is genuinely free, and must
 * not read as missing data" — whereas an `ok` row with a null cost is a real
 * charge whose amount was not reported, and must not be printed as a zero or it
 * understates the bill.
 *
 * The third line §6 draws is the one {@link wasBilled} keys on: a failed
 * attempt fal never accepted cost nothing, so its null is a **third** kind
 * again and belongs in {@link CostSummary.unbilledCount}. Nothing here prices a
 * row the writer left null: §6 rules `costUsd` null on any non-`ok` attempt
 * without `billableUnits`, precisely so a refusal is not priced from request
 * parameters into a total the maintainer decides the next experiment on.
 */
export function summariseCost(records: readonly ManifestRecord[]): CostSummary {
  let totalUsd = 0;
  let unknownCostCount = 0;
  let unbilledCount = 0;
  let cachedCount = 0;

  for (const record of records) {
    if (record.outcome === 'cached') {
      cachedCount += 1;
      continue;
    }

    const cost = record.costUsd;
    if (typeof cost === 'number' && Number.isFinite(cost)) totalUsd += cost;
    else if (wasBilled(record)) unknownCostCount += 1;
    else unbilledCount += 1;
  }

  return { totalUsd, unknownCostCount, unbilledCount, cachedCount };
}

/**
 * Was this row billed, per contract §6's ratified definition?
 *
 * "Unknown cost counts only rows that were billed and whose price is unknown —
 * an `ok` or an `accepted: true` failure with `costUsd: null`. A `cached` row
 * contributes 0 and is never unknown; an `accepted: false` refusal cost nothing
 * and is likewise not unknown."
 *
 * So the test is `accepted`, not an inference: §9's two splits — a submit-time
 * 422 versus a refusal in a terminal status body, a transport failure before
 * acceptance versus one while polling an accepted submit — are precisely the
 * distinction `accepted` records. `ok` is kept as its own arm because an `ok`
 * row produced an image and was paid for whatever else the record says; a
 * `cached` row never reaches here, having been counted before the call.
 *
 * **A record with no `accepted` field reads as not billed, and there is
 * deliberately no fallback to `billableUnits`.** Such a record is now a
 * concrete shape rather than a hypothetical — `v: 1`, written by Phase 3 before
 * `accepted` and `error` raised the version to 2 — and §6 says exactly how it
 * reads: not as an unknown version, but through the field-by-field degradation
 * that names `accepted` and `error` as absent, with `accepted` defaulting to
 * `false`.
 *
 * The legacy branch that inferred billing from a non-null `billableUnits` on
 * such a row is **deleted**, and the version bump is what supersedes it: `v` now
 * answers "which fields should this record have", so a missing `accepted` is a
 * *known* absence with a warning attached rather than a silent one worth
 * guessing around. The guess was wrong in both directions anyway — it read an
 * `accepted: true` failure whose header was absent (a poll ladder that gave up
 * on a submit fal had already accepted and billed) as *provably* unbilled,
 * printing real spend of unknown size as free, which is the misclassification
 * §6 ratified away.
 */
function wasBilled(record: ManifestRecord): boolean {
  if (record.outcome === 'ok') return true;

  return record.accepted === true;
}
