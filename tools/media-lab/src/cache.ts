/**
 * The integrity-checked object cache and the input checks (contract.md §5,
 * layout §4). Plan steps 2.6 and 2.7.
 *
 * Two ideas carry this module, and both are corrections of a real defect:
 *
 * 1. **The cache checks integrity, not existence.** A manifest-based predicate
 *    could say "already done" for a file that had since been deleted. Existence
 *    alone is not enough either: a truncated write, a zero-byte response and a
 *    ~130-byte LFS pointer all *exist* and would otherwise be served forever.
 *    So a hit is `exists AND size > 1024 AND magic bytes match <ext>`.
 * 2. **Writes land through `out/.tmp/`.** A partial written inside
 *    `out/objects/` would be swept into a permanent LFS object by the next
 *    `keep`, and Ctrl-C runs no `finally`, so orphans are routine rather than
 *    exceptional. The scratch directory is outside the study's LFS pattern and
 *    is swept at the start of every `run`.
 *
 * Like every library module here it never exits the process itself: it throws a
 * `MediaLabError` carrying the named code and exit status, and Phase 3's CLI is
 * the single place that turns one into a status.
 *
 * `requestKey` and `outputExt` are **inputs** here — the key is derived in
 * `key.ts` and the extension comes from the descriptor. Nothing in this file
 * knows how either was produced, which is what keeps the cache testable over
 * bytes alone.
 */
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';

import { MediaLabError, type NamedErrorCode } from './errors.js';
import { assertFullWrite, isAbsent } from './internal.js';
import type { OutputExt } from './types.js';

/** The object store, relative to the study directory (contract §4). Flat and hash-named. */
export const OBJECTS_DIR = ['out', 'objects'] as const;

/** In-flight scratch, gitignored and outside the LFS pattern (contract §4, §5). */
export const TMP_DIR = ['out', '.tmp'] as const;

/** The suffix an unfinished write carries while it is still in `out/.tmp/`. */
export const PARTIAL_SUFFIX = '.partial';

/**
 * Contract §5's size floor. The predicate is `size > 1024`, strictly — a
 * ~130-byte LFS pointer and a zero-byte response both sit below it.
 */
export const MIN_OBJECT_BYTES = 1024;

/** Contract §5's two signatures, named once and shared by both tables below. */
const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Uint8Array.from([0xff, 0xd8, 0xff]);

/**
 * Contract §5's magic-byte table for **stored objects**, keyed by `outputExt` —
 * what a vendor emits.
 *
 * `webp` is deliberately absent: §5 reserves it until §10 handles the
 * container, so an unknown extension matches nothing and can never be served.
 */
export const MAGIC_BYTES = {
  png: PNG_SIGNATURE,
  jpg: JPEG_SIGNATURE,
} as const satisfies Record<OutputExt, Uint8Array>;

/**
 * The extensions a **reference input** may carry (contract §5): "A reference
 * input must be PNG or JPEG — extensions `png`, `jpg`, `jpeg`, checked against
 * the same two signatures."
 *
 * **A separate set from `OutputExt`, which happens to coincide today.** An
 * output extension is what a vendor emits; an input extension is what a study
 * may supply, and §5 states the two are free to diverge. Declaring them apart
 * is what lets `outputExt` change — a sixth descriptor emitting a new
 * container, `webp` leaving its reservation — without silently widening or
 * narrowing what a study may put in `in/`. The two tables share the byte
 * sequences above precisely because sharing *bytes* is safe where sharing a
 * *set* is not.
 */
export type ReferenceInputExt = 'png' | 'jpg' | 'jpeg';

/** The signature each accepted reference-input extension is checked against (contract §5). */
export const REFERENCE_INPUT_MAGIC_BYTES = {
  png: PNG_SIGNATURE,
  jpg: JPEG_SIGNATURE,
  jpeg: JPEG_SIGNATURE,
} as const satisfies Record<ReferenceInputExt, Uint8Array>;

/** The accepted reference-input extensions, for messages and for callers listing them. */
export const REFERENCE_INPUT_EXTS = Object.keys(
  REFERENCE_INPUT_MAGIC_BYTES,
) as readonly ReferenceInputExt[];

/** The opening bytes of a git-lfs pointer file (contract §5's text-input check). */
export const LFS_POINTER_PREFIX = 'version https://git-lfs';

/**
 * The named code an input-check failure carries — contract §1's row for
 * `E_INPUT_INVALID`: "an input check in §5 fails — a reference that is absent,
 * at or under the size floor, an LFS pointer, or whose bytes do not match its
 * extension's signature; or a text input that is absent or an LFS pointer",
 * checked on **`run` only**.
 *
 * Not `keep` or `drop`: §11 is explicit that "`keep` and `drop` do not run §5's
 * input checks. `E_INPUT_INVALID` is `run`'s alone" — the checks need to know
 * which inputs the config reads, which means loading `run.config.ts` and dragging
 * `tsx` into two helpers whose whole premise is that they are thin shells over
 * git. An earlier version of this comment said all three, which is the scope §1
 * carried before it was narrowed on 2026-08-16.
 *
 * An earlier draft reused `E_NO_LFS`, whose §1 condition is literally "`git
 * lfs` not installed". That misreports: a truncated, empty or wrong-signature
 * reference is not an LFS problem, and the remedy differs (regenerate the input
 * versus `git lfs pull`). `E_NO_LFS` is no longer raised from this module.
 * Every refusal message still names the file and the exact condition that
 * failed.
 */
export const INPUT_CHECK_CODE: NamedErrorCode = 'E_INPUT_INVALID';

/** Where an object lives once it is servable. The filename is the key (decision 3). */
export function objectPath(options: ObjectRef): string {
  return path.join(options.studyDir, ...OBJECTS_DIR, `${options.requestKey}.${options.ext}`);
}

/** Where the same object lives while it is still being written. */
export function partialPath(options: ObjectRef): string {
  return path.join(
    options.studyDir,
    ...TMP_DIR,
    `${options.requestKey}.${options.ext}${PARTIAL_SUFFIX}`,
  );
}

/** One object in one study — the three values every path here is built from. */
export interface ObjectRef {
  /** The resolved study directory (contract §1's `--study` resolution). */
  studyDir: string;
  /** The 64-character lowercase hex key from `key.ts`. */
  requestKey: string;
  /** The descriptor's `outputExt` — the filename extension and the table key. */
  ext: OutputExt;
}

/** Why the predicate answered as it did. `hit` is the only servable one. */
export type CacheProbeReason = 'hit' | 'absent' | 'too-small' | 'magic-mismatch';

/**
 * The predicate's answer, with the reason kept. `run` prints cache status per
 * cell under `--dry-run`, and "absent" and "truncated" are different facts.
 */
export interface CacheProbe {
  hit: boolean;
  reason: CacheProbeReason;
  /** The object's size in bytes, or `null` when nothing is there to size. */
  size: number | null;
}

/**
 * Does `bytes` open with `ext`'s signature? An extension outside contract §5's
 * table — `webp`, today — matches nothing, so a reserved container can never
 * pass the check and then fail stripping.
 */
export function hasMagicBytes(bytes: Uint8Array, ext: OutputExt): boolean {
  return startsWithSignature(bytes, MAGIC_BYTES[ext] as Uint8Array | undefined);
}

/**
 * The same question for a **reference input**, over its own extension set
 * (contract §5). Separate from {@link hasMagicBytes} so that a change to
 * `outputExt` cannot move what a study is allowed to supply, and vice versa.
 */
export function hasReferenceMagicBytes(bytes: Uint8Array, ext: ReferenceInputExt): boolean {
  return startsWithSignature(bytes, REFERENCE_INPUT_MAGIC_BYTES[ext] as Uint8Array | undefined);
}

/** Do `bytes` open with `magic`? An extension outside its table has none, and matches nothing. */
function startsWithSignature(bytes: Uint8Array, magic: Uint8Array | undefined): boolean {
  if (magic === undefined) return false;
  if (bytes.byteLength < magic.byteLength) return false;

  return magic.every((byte, index) => bytes[index] === byte);
}

/**
 * Contract §5's cache predicate, with its reason: the object exists **and**
 * `size > 1024` **and** its magic bytes match `<ext>`.
 *
 * Only the signature's worth of bytes is read — the objects are megabytes and
 * the predicate runs once per cell.
 */
export function probeObject(options: ObjectRef): CacheProbe {
  const file = objectPath(options);

  let size: number;
  try {
    const stats = statSync(file);
    if (!stats.isFile()) {
      throw new Error(`${file} exists but is not a regular file; refusing to treat it as absent`);
    }
    size = stats.size;
  } catch (error) {
    if (isAbsent(error)) return { hit: false, reason: 'absent', size: null };
    throw error;
  }

  if (size <= MIN_OBJECT_BYTES) return { hit: false, reason: 'too-small', size };
  if (!hasMagicBytes(readPrefix(file, signatureLength(options.ext)), options.ext)) {
    return { hit: false, reason: 'magic-mismatch', size };
  }

  return { hit: true, reason: 'hit', size };
}

/** Contract §5's predicate as a boolean — what `-n`/`+N` and the runner ask. */
export function isCached(options: ObjectRef): boolean {
  return probeObject(options).hit;
}

/** What `writeObject` is handed alongside the object it identifies. */
export interface WriteObjectOptions extends ObjectRef {
  /**
   * The bytes to store. Phase 3 strips metadata **before** calling this, so the
   * `.partial` already holds the stripped bytes — stripping after the write
   * would let the predicate certify, and the cache serve, an unstripped object.
   */
  bytes: Uint8Array;
}

/**
 * Writes an object the way contract §5 requires: into
 * `out/.tmp/<requestKey>.<ext>.partial`, fsynced, then renamed into
 * `out/objects/`. Returns the object's path.
 *
 * The rename is what makes the store atomic: `out/objects/` only ever gains a
 * complete, fsynced file, so a run killed at any point leaves nothing servable
 * behind. The orphaned partial is swept by the next `run`
 * ({@link sweepStalePartials}) rather than cleaned up here — Ctrl-C runs no
 * `finally`, so cleanup on the failure path would cover the rare case and miss
 * the routine one.
 *
 * The write's returned byte count is asserted before the fsync, with the
 * shared {@link assertFullWrite} — the discipline contract §6 already fixes for
 * the manifest writer, applied here to the object writer. It is the one
 * truncation §5's predicate cannot see: POSIX permits `write(2)` to store fewer
 * bytes than it was handed, and these objects are megabytes, so a truncated
 * object still opens with the container's magic bytes and stays far above §5's
 * 1024-byte floor. The predicate would certify it and the cache would serve it
 * forever — the exact "served forever" failure the predicate exists to prevent,
 * arriving through the one door it cannot see. That is the `consequence`
 * sentence handed to the helper, which is per-caller precisely because what a
 * truncation costs differs per file.
 *
 * The assertion runs **before** `fsyncSync` and therefore before the rename, so
 * a short write leaves the truncated bytes confined to `out/.tmp/`, where the
 * next `run`'s sweep removes them, and `out/objects/` never gains the file.
 *
 * Every failure this function can raise — the short write, a failing `fsync`, a
 * failing `rename` — is a **mid-run I/O fault**, which contract §1 rules is not
 * an exit-3 condition: it becomes that cell's `error` outcome (§9) and folds to
 * exit 1. So none of them is a `MediaLabError`, and the `renameSync` below is
 * deliberately left to throw node's own `EXDEV`/`ENOSPC` error rather than
 * being wrapped in one. {@link assertFullWrite} throws a plain `Error` for that
 * same reason — a `MediaLabError` there would report the whole run as having
 * refused to start on one cell's bad write, and would strip the other cells of
 * the outcome the manifest exists to record. {@link assertServableExt} is a
 * plain throw for the same reason.
 *
 * The **input** checks below ({@link checkReferenceInput},
 * {@link checkTextInput}) are the other side of that line: they run before any
 * call, on a precondition the operator can satisfy, and are genuine exit-3
 * refusals under `E_INPUT_INVALID`.
 */
export function writeObject(options: WriteObjectOptions): string {
  assertServableExt(options.ext);

  const destination = objectPath(options);
  const scratch = partialPath(options);
  mkdirSync(path.dirname(scratch), { recursive: true });
  mkdirSync(path.dirname(destination), { recursive: true });

  const handle = openSync(scratch, 'w');
  try {
    assertFullWrite({
      written: writeSync(handle, options.bytes),
      expected: options.bytes.byteLength,
      file: scratch,
      consequence:
        'A truncated object keeps its magic bytes and clears contract §5’s 1024-byte floor, ' +
        'so the predicate would certify it and the cache would serve it forever.',
    });
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }

  renameSync(scratch, destination);
  return destination;
}

/**
 * Deletes every entry under `out/.tmp/`, returning the names removed.
 * Contract §5: `run` does this at startup. The directory is scratch by
 * definition — nothing in it is ever read back, so everything in it is stale.
 */
export function sweepStalePartials(studyDir: string): string[] {
  const scratch = path.join(studyDir, ...TMP_DIR);

  let entries: string[];
  try {
    entries = readdirSync(scratch);
  } catch (error) {
    if (isAbsent(error)) return [];
    throw error;
  }

  for (const entry of entries) rmSync(path.join(scratch, entry), { recursive: true, force: true });
  return entries;
}

/** Do these bytes open with a git-lfs pointer header? */
export function isLfsPointer(bytes: Uint8Array): boolean {
  const prefix = new TextDecoder('utf8', { fatal: false }).decode(
    bytes.subarray(0, LFS_POINTER_PREFIX.length),
  );

  return prefix === LFS_POINTER_PREFIX;
}

/**
 * Contract §5's check for a **hashed reference** — the full binary predicate:
 * exists, `size > 1024`, magic bytes match its extension. Throws
 * {@link INPUT_CHECK_CODE} at exit 3 on any failure.
 *
 * The extension comes from the file itself, since a reference is named by the
 * config rather than by a descriptor, and it is checked against
 * {@link REFERENCE_INPUT_MAGIC_BYTES} — the **input** set (contract §5), not
 * the `outputExt` table. `.jpeg` and `.jpg` are the same container and share
 * the JPEG signature; anything the input set does not govern refuses rather
 * than passing unchecked.
 *
 * §5's operational consequence, which the refusal message states outright: a
 * HEIC straight off a phone is refused and must be converted before it enters
 * `in/`. That is deliberate — the alternative is hashing bytes the vendor will
 * reject, and paying for the call to find out.
 */
export function checkReferenceInput(file: string): void {
  const ext = referenceExt(file);
  if (ext === null) {
    const suffix = path.extname(file).toLowerCase();
    throw inputRefusal(
      file,
      `its extension (${suffix === '' ? 'none' : suffix}) is not one contract §5 accepts for a reference input. ` +
        `A reference must be PNG or JPEG — ${REFERENCE_INPUT_EXTS.join(', ')} — so convert it to one of those ` +
        'before it enters `in/` (a HEIC straight off a phone lands here, and `sips -s format jpeg` or any ' +
        'converter settles it)',
    );
  }

  let size: number;
  try {
    const stats = statSync(file);
    if (!stats.isFile()) throw inputRefusal(file, 'it is not a regular file');
    size = stats.size;
  } catch (error) {
    if (error instanceof MediaLabError) throw error;
    if (isAbsent(error)) {
      throw inputRefusal(file, 'it does not exist, or is not a regular file');
    }
    throw error;
  }

  const head = readPrefix(
    file,
    Math.max(REFERENCE_INPUT_MAGIC_BYTES[ext].byteLength, LFS_POINTER_PREFIX.length),
  );
  if (isLfsPointer(head)) {
    throw inputRefusal(file, 'it is a git-lfs pointer, not the file it stands for');
  }
  if (size <= MIN_OBJECT_BYTES) {
    throw inputRefusal(file, `it is ${String(size)} bytes, at or under the ${String(MIN_OBJECT_BYTES)}-byte floor`);
  }
  if (!hasReferenceMagicBytes(head, ext)) {
    throw inputRefusal(file, `its bytes do not carry the ${ext} signature its extension claims`);
  }
}

/**
 * Contract §5's check for a **text input the config reads** — the style anchor,
 * the overlay paragraph. An LFS-pointer check only: a 250-byte paragraph
 * legitimately fails the size floor and matches no signature, and must not be
 * run through the binary gate. Throws {@link INPUT_CHECK_CODE} at exit 3.
 *
 * It matters more than it looks: the anchor is concatenated into `prompt`,
 * which is inside `requestKey`, so a pointer would silently produce a wrong key
 * for every cell and generate a whole study from pointer text.
 */
export function checkTextInput(file: string): void {
  try {
    if (!statSync(file).isFile()) throw inputRefusal(file, 'it is not a regular file');
  } catch (error) {
    if (error instanceof MediaLabError) throw error;
    if (isAbsent(error)) {
      throw inputRefusal(file, 'it does not exist, or is not a regular file');
    }
    throw error;
  }

  if (isLfsPointer(readPrefix(file, LFS_POINTER_PREFIX.length))) {
    throw inputRefusal(file, 'it is a git-lfs pointer, not the text it stands for');
  }
}

/** Reads at most `length` opening bytes, returning fewer for a shorter file. */
function readPrefix(file: string, length: number): Uint8Array {
  const buffer = new Uint8Array(length);
  const handle = openSync(file, 'r');
  try {
    const read = readSync(handle, buffer, 0, length, 0);
    return buffer.subarray(0, read);
  } finally {
    closeSync(handle);
  }
}

function signatureLength(ext: OutputExt): number {
  const magic: Uint8Array | undefined = MAGIC_BYTES[ext] as Uint8Array | undefined;
  return magic?.byteLength ?? 0;
}

/**
 * `webp` is reserved (contract §5) and every other extension is outside the
 * table, so writing one would put a file in the store the predicate can never
 * certify. That is a descriptor defect rather than a precondition failure, so
 * it is a plain throw with no named exit code.
 */
function assertServableExt(ext: OutputExt): void {
  if (!(ext in MAGIC_BYTES)) {
    throw new Error(
      `cannot store an object with extension "${ext}": contract §5 governs png and jpg only, ` +
        'and reserves webp until §10 handles the container',
    );
  }
}

/**
 * The reference-input extension a filename claims, or `null` when it claims one
 * outside contract §5's input set. Resolved against
 * {@link REFERENCE_INPUT_MAGIC_BYTES} rather than by hand, so the accepted set
 * has exactly one declaration.
 */
function referenceExt(file: string): ReferenceInputExt | null {
  const suffix = path.extname(file).toLowerCase().slice(1);
  return Object.hasOwn(REFERENCE_INPUT_MAGIC_BYTES, suffix)
    ? (suffix as ReferenceInputExt)
    : null;
}

function inputRefusal(file: string, reason: string): MediaLabError {
  return new MediaLabError(
    INPUT_CHECK_CODE,
    [
      `The input ${file} cannot be used: ${reason}.`,
      'Every input the config reads is checked before use (contract §5): inputs are LFS-tracked,',
      'and a clone without `git lfs pull` leaves pointer files behind, so every requestKey would',
      'be silently wrong. Run `git lfs install && git lfs pull` in the study repository, or',
      'replace the input, then re-run.',
    ].join('\n'),
  );
}
