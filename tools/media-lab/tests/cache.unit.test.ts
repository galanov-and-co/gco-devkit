import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type * as NodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  INPUT_CHECK_CODE,
  LFS_POINTER_PREFIX,
  MAGIC_BYTES,
  MIN_OBJECT_BYTES,
  OBJECTS_DIR,
  REFERENCE_INPUT_EXTS,
  REFERENCE_INPUT_MAGIC_BYTES,
  TMP_DIR,
  checkReferenceInput,
  checkTextInput,
  hasMagicBytes,
  hasReferenceMagicBytes,
  isCached,
  isLfsPointer,
  objectPath,
  partialPath,
  probeObject,
  sweepStalePartials,
  writeObject,
} from '../src/cache.js';
import type { ReferenceInputExt } from '../src/cache.js';
import { ExitCode, isMediaLabError } from '../src/errors.js';
import type { OutputExt } from '../src/types.js';

/** A 64-character lowercase hex string, the shape contract §5 gives `requestKey`. */
const KEY = 'a'.repeat(64);
const OTHER_KEY = 'b'.repeat(64);

/**
 * A synthetic object of `size` bytes carrying `ext`'s signature. The padding is
 * deterministic filler — nothing here is a real image, and nothing needs to be:
 * the predicate reads a length and a prefix, never a decoder.
 */
function fakeObject(ext: OutputExt, size: number): Uint8Array {
  const magic = MAGIC_BYTES[ext];
  const bytes = new Uint8Array(size);
  bytes.set(magic.slice(0, size));
  for (let i = magic.length; i < size; i += 1) bytes[i] = i % 251;
  return bytes;
}

/** The ~130-byte pointer git-lfs leaves behind on a clone without `git lfs pull`. */
function lfsPointer(): string {
  return [
    'version https://git-lfs.github.com/spec/v1',
    'oid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393',
    'size 12345',
    '',
  ].join('\n');
}

/** Forty words — a real style anchor's order of magnitude, and far under 1024 bytes. */
function shortParagraph(): string {
  return (
    'Soft gouache on cold pressed paper with visible tooth. Warm ochre and dusty rose ' +
    'dominate. Edges stay painterly rather than crisp. Light falls from the upper left ' +
    'and pools gently. Keep the palette muted, the shapes simple, the mood unhurried and quiet.'
  );
}

function expectRefusal(run: () => unknown, contains: string): void {
  try {
    run();
  } catch (error) {
    expect(isMediaLabError(error)).toBe(true);
    if (!isMediaLabError(error)) return;
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.code).toBe(INPUT_CHECK_CODE);
    expect(error.message).toContain(contains);
    return;
  }
  throw new Error('expected a MediaLabError refusal, but nothing was thrown');
}

describe('cache (contract §5)', () => {
  let studyDir: string;

  beforeEach(() => {
    studyDir = mkdtempSync(path.join(tmpdir(), 'media-lab-cache-'));
  });

  afterEach(() => {
    rmSync(studyDir, { recursive: true, force: true });
  });

  const objectsDir = (): string => path.join(studyDir, ...OBJECTS_DIR);
  const tmpPath = (): string => path.join(studyDir, ...TMP_DIR);

  describe('layout', () => {
    it('names the object by the key and the extension, flat under out/objects/', () => {
      expect(objectPath({ studyDir, requestKey: KEY, ext: 'png' })).toBe(
        path.join(studyDir, 'out', 'objects', `${KEY}.png`),
      );
      expect(objectPath({ studyDir, requestKey: KEY, ext: 'jpg' })).toBe(
        path.join(studyDir, 'out', 'objects', `${KEY}.jpg`),
      );
    });

    it('writes partials to out/.tmp/<requestKey>.<ext>.partial, outside the LFS pattern', () => {
      expect(partialPath({ studyDir, requestKey: KEY, ext: 'png' })).toBe(
        path.join(studyDir, 'out', '.tmp', `${KEY}.png.partial`),
      );
    });
  });

  describe('magic bytes', () => {
    it('matches the contract table for png and jpg', () => {
      expect([...MAGIC_BYTES.png]).toStrictEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect([...MAGIC_BYTES.jpg]).toStrictEqual([0xff, 0xd8, 0xff]);
    });

    it('rejects the other extension’s signature', () => {
      expect(hasMagicBytes(fakeObject('png', 64), 'png')).toBe(true);
      expect(hasMagicBytes(fakeObject('png', 64), 'jpg')).toBe(false);
      expect(hasMagicBytes(fakeObject('jpg', 64), 'jpg')).toBe(true);
      expect(hasMagicBytes(fakeObject('jpg', 64), 'png')).toBe(false);
    });

    it('rejects a buffer shorter than the signature rather than matching a prefix', () => {
      expect(hasMagicBytes(new Uint8Array([0xff, 0xd8]), 'jpg')).toBe(false);
      expect(hasMagicBytes(new Uint8Array(), 'png')).toBe(false);
    });

    it('never matches the reserved webp extension', () => {
      // §5: `webp` is reserved and must not be servable until §10 handles the
      // container, or an output would pass the cache check and fail stripping.
      expect(Object.keys(MAGIC_BYTES)).toStrictEqual(['png', 'jpg']);
      expect(hasMagicBytes(new Uint8Array([0x52, 0x49, 0x46, 0x46]), 'webp' as OutputExt)).toBe(
        false,
      );
    });
  });

  /**
   * Contract §5: "A reference input must be PNG or JPEG — extensions `png`,
   * `jpg`, `jpeg`, checked against the same two signatures. This is a
   * **separate set from `outputExt`**, which happens to coincide today: an
   * output extension is what a vendor emits, an input extension is what a study
   * may supply, and they are free to diverge."
   *
   * These assertions are what keep the two sets independently *declared*
   * rather than merely differently spelled. Deriving the input set from
   * `MAGIC_BYTES` would pass every behavioural test in this file today and
   * silently move what a study may supply the first time a descriptor's
   * `outputExt` changes.
   */
  describe('the reference-input extension set — separate from outputExt', () => {
    it('declares its own set: png, jpg and jpeg, against outputExt’s png and jpg', () => {
      expect(Object.keys(REFERENCE_INPUT_MAGIC_BYTES)).toStrictEqual(['png', 'jpg', 'jpeg']);
      expect(REFERENCE_INPUT_EXTS).toStrictEqual(['png', 'jpg', 'jpeg']);
      expect(Object.keys(MAGIC_BYTES)).toStrictEqual(['png', 'jpg']);
      // Two tables, not one aliased twice — an accidental `export const
      // REFERENCE_INPUT_MAGIC_BYTES = MAGIC_BYTES` would weld them together.
      expect(REFERENCE_INPUT_MAGIC_BYTES as object).not.toBe(MAGIC_BYTES);
    });

    it('checks the input set against the same two signatures', () => {
      expect([...REFERENCE_INPUT_MAGIC_BYTES.png]).toStrictEqual([...MAGIC_BYTES.png]);
      expect([...REFERENCE_INPUT_MAGIC_BYTES.jpg]).toStrictEqual([...MAGIC_BYTES.jpg]);
      expect([...REFERENCE_INPUT_MAGIC_BYTES.jpeg]).toStrictEqual([...MAGIC_BYTES.jpg]);
    });

    it('answers over its own set and matches nothing outside it', () => {
      expect(hasReferenceMagicBytes(fakeObject('jpg', 64), 'jpeg')).toBe(true);
      expect(hasReferenceMagicBytes(fakeObject('png', 64), 'jpeg')).toBe(false);
      expect(hasReferenceMagicBytes(fakeObject('png', 64), 'png')).toBe(true);
      expect(
        hasReferenceMagicBytes(new Uint8Array([0x52, 0x49, 0x46, 0x46]), 'webp' as ReferenceInputExt),
      ).toBe(false);
    });
  });

  describe('the predicate’s three conditions', () => {
    it('hits when the object exists, exceeds the size floor and carries the signature', () => {
      writeObject({ studyDir, requestKey: KEY, ext: 'png', bytes: fakeObject('png', 4096) });

      expect(isCached({ studyDir, requestKey: KEY, ext: 'png' })).toBe(true);
      expect(probeObject({ studyDir, requestKey: KEY, ext: 'png' }).reason).toBe('hit');
    });

    it('misses when the object is absent — a deleted object is regenerated', () => {
      const probe = probeObject({ studyDir, requestKey: KEY, ext: 'png' });

      expect(probe.hit).toBe(false);
      expect(probe.reason).toBe('absent');
      expect(probe.size).toBeNull();
    });

    it('rethrows ENOTDIR instead of treating an unreadable object-store path as absent', () => {
      writeFileSync(path.join(studyDir, 'out'), 'not a directory', 'utf8');

      expect(() => probeObject({ studyDir, requestKey: KEY, ext: 'png' })).toThrow(
        expect.objectContaining({ code: 'ENOTDIR' }),
      );
    });

    it('misses on a truncated file — valid signature, under the size floor', () => {
      mkdirSync(objectsDir(), { recursive: true });
      writeFileSync(path.join(objectsDir(), `${KEY}.png`), fakeObject('png', 512));

      const probe = probeObject({ studyDir, requestKey: KEY, ext: 'png' });
      expect(probe.hit).toBe(false);
      expect(probe.reason).toBe('too-small');
      expect(probe.size).toBe(512);
    });

    it('misses on an empty file', () => {
      mkdirSync(objectsDir(), { recursive: true });
      writeFileSync(path.join(objectsDir(), `${KEY}.png`), new Uint8Array());

      const probe = probeObject({ studyDir, requestKey: KEY, ext: 'png' });
      expect(probe.hit).toBe(false);
      expect(probe.reason).toBe('too-small');
      expect(probe.size).toBe(0);
    });

    it('misses on an LFS pointer file, which exists and would otherwise be served forever', () => {
      mkdirSync(objectsDir(), { recursive: true });
      writeFileSync(path.join(objectsDir(), `${KEY}.png`), lfsPointer(), 'utf8');

      const probe = probeObject({ studyDir, requestKey: KEY, ext: 'png' });
      expect(probe.hit).toBe(false);
      // A pointer is ~130 bytes, so the size floor catches it first; either
      // condition alone would, which is the point of checking all three.
      expect(probe.reason).toBe('too-small');
    });

    it('treats the floor as strict: exactly 1024 bytes misses, 1025 hits', () => {
      mkdirSync(objectsDir(), { recursive: true });
      writeFileSync(path.join(objectsDir(), `${KEY}.png`), fakeObject('png', MIN_OBJECT_BYTES));
      writeFileSync(
        path.join(objectsDir(), `${OTHER_KEY}.png`),
        fakeObject('png', MIN_OBJECT_BYTES + 1),
      );

      expect(probeObject({ studyDir, requestKey: KEY, ext: 'png' }).reason).toBe('too-small');
      expect(probeObject({ studyDir, requestKey: OTHER_KEY, ext: 'png' }).reason).toBe('hit');
    });

    it('misses when the magic bytes disagree with the extension', () => {
      // A big enough file with the wrong container — the case a changed
      // `outputFormat` would produce, and which must re-pay rather than serve.
      mkdirSync(objectsDir(), { recursive: true });
      writeFileSync(path.join(objectsDir(), `${KEY}.png`), fakeObject('jpg', 4096));

      const probe = probeObject({ studyDir, requestKey: KEY, ext: 'png' });
      expect(probe.hit).toBe(false);
      expect(probe.reason).toBe('magic-mismatch');
      expect(probe.size).toBe(4096);
    });

    it('fails closed when the path is a directory rather than treating it as absent', () => {
      mkdirSync(path.join(objectsDir(), `${KEY}.png`), { recursive: true });

      expect(() => isCached({ studyDir, requestKey: KEY, ext: 'png' })).toThrow(
        /exists but is not a regular file/u,
      );
    });

    it('never serves the reserved webp extension', () => {
      mkdirSync(objectsDir(), { recursive: true });
      writeFileSync(path.join(objectsDir(), `${KEY}.webp`), fakeObject('png', 4096));

      expect(isCached({ studyDir, requestKey: KEY, ext: 'webp' as OutputExt })).toBe(false);
    });

    it('keys the object by requestKey — a different key is a different object', () => {
      writeObject({ studyDir, requestKey: KEY, ext: 'png', bytes: fakeObject('png', 4096) });

      expect(isCached({ studyDir, requestKey: OTHER_KEY, ext: 'png' })).toBe(false);
    });

    it('keys the object by extension too — the same key under another ext misses', () => {
      writeObject({ studyDir, requestKey: KEY, ext: 'png', bytes: fakeObject('png', 4096) });

      expect(isCached({ studyDir, requestKey: KEY, ext: 'jpg' })).toBe(false);
    });
  });

  describe('the stale-partial sweep', () => {
    it('returns an empty list only for ENOENT and rethrows ENOTDIR', () => {
      expect(sweepStalePartials(studyDir)).toEqual([]);
      writeFileSync(path.join(studyDir, 'out'), 'not a directory', 'utf8');

      expect(() => sweepStalePartials(studyDir)).toThrow(
        expect.objectContaining({ code: 'ENOTDIR' }),
      );
    });
  });

  describe('writeObject — .partial, fsync, rename', () => {
    it('lands the bytes byte-for-byte at the object path and leaves no partial', () => {
      const bytes = fakeObject('jpg', 3000);
      const written = writeObject({ studyDir, requestKey: KEY, ext: 'jpg', bytes });

      expect(written).toBe(objectPath({ studyDir, requestKey: KEY, ext: 'jpg' }));
      expect(new Uint8Array(readFileSync(written))).toStrictEqual(bytes);
      expect(readdirSync(tmpPath())).toStrictEqual([]);
    });

    it('creates out/objects/ and out/.tmp/ on a first write', () => {
      writeObject({ studyDir, requestKey: KEY, ext: 'png', bytes: fakeObject('png', 2048) });

      expect(statSync(objectsDir()).isDirectory()).toBe(true);
      expect(statSync(tmpPath()).isDirectory()).toBe(true);
    });

    it('overwrites an existing object atomically rather than failing', () => {
      writeObject({ studyDir, requestKey: KEY, ext: 'png', bytes: fakeObject('png', 2048) });
      const replacement = fakeObject('png', 5000);
      writeObject({ studyDir, requestKey: KEY, ext: 'png', bytes: replacement });

      expect(new Uint8Array(readFileSync(objectPath({ studyDir, requestKey: KEY, ext: 'png' })))
        .byteLength).toBe(5000);
    });

    it('refuses to write the reserved webp extension', () => {
      expect(() =>
        writeObject({
          studyDir,
          requestKey: KEY,
          ext: 'webp' as OutputExt,
          bytes: fakeObject('png', 2048),
        }),
      ).toThrow(/webp/);
      expect(existsSync(objectsDir())).toBe(false);
    });
  });

  describe('an interrupted write', () => {
    it('leaves no servable object and no artifact under out/objects/', () => {
      // Ctrl-C runs no `finally`, so the state a killed run leaves behind is a
      // complete-looking `.partial` that was never renamed. It must be inert.
      mkdirSync(tmpPath(), { recursive: true });
      mkdirSync(objectsDir(), { recursive: true });
      writeFileSync(
        partialPath({ studyDir, requestKey: KEY, ext: 'png' }),
        fakeObject('png', 8192),
      );

      expect(isCached({ studyDir, requestKey: KEY, ext: 'png' })).toBe(false);
      expect(readdirSync(objectsDir())).toStrictEqual([]);
    });

    it('confines the partial to out/.tmp/ when the rename itself fails', () => {
      // A directory occupying the destination makes `rename` fail at exactly the
      // point the sequence must be interrupted to matter.
      mkdirSync(path.join(objectsDir(), `${KEY}.png`), { recursive: true });

      expect(() =>
        writeObject({ studyDir, requestKey: KEY, ext: 'png', bytes: fakeObject('png', 4096) }),
      ).toThrow();

      expect(() => isCached({ studyDir, requestKey: KEY, ext: 'png' })).toThrow(
        /exists but is not a regular file/u,
      );
      expect(readdirSync(objectsDir())).toStrictEqual([`${KEY}.png`]);
      expect(readdirSync(path.join(objectsDir(), `${KEY}.png`))).toStrictEqual([]);
      expect(readdirSync(tmpPath())).toStrictEqual([`${KEY}.png.partial`]);
    });

    /**
     * The same §1 ruling as the short write: a failed rename is a mid-run I/O
     * fault, not a refusal to start, so node's own error travels rather than a
     * `MediaLabError` at exit 3.
     */
    it('lets a failed rename throw node’s own error, not a MediaLabError', () => {
      mkdirSync(path.join(objectsDir(), `${KEY}.png`), { recursive: true });

      let thrown: unknown;
      try {
        writeObject({ studyDir, requestKey: KEY, ext: 'png', bytes: fakeObject('png', 4096) });
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(Error);
      expect(isMediaLabError(thrown)).toBe(false);
    });
  });

  describe('a short write', () => {
    afterEach(() => {
      vi.doUnmock('node:fs');
      vi.resetModules();
    });

    it('throws before the fsync and leaves nothing under out/objects/', async () => {
      // POSIX permits `write(2)` to store fewer bytes than it was handed, and
      // these objects are megabytes. A truncated PNG keeps its magic bytes and
      // stays far over the 1024-byte floor, so §5's predicate would certify it
      // and the cache would serve it forever — the one truncation the
      // predicate cannot see. Contract §6 fixes the discipline for the sibling
      // manifest writer; this asserts it on the object writer.
      vi.resetModules();
      vi.doMock('node:fs', async () => {
        const actual = await vi.importActual<typeof NodeFs>('node:fs');
        return {
          ...actual,
          default: actual,
          writeSync: (fd: number, data: Uint8Array): number => actual.writeSync(fd, data.subarray(0, 64)),
        };
      });

      const shortWriting = await import('../src/cache.js');

      let thrown: unknown;
      try {
        shortWriting.writeObject({
          studyDir,
          requestKey: KEY,
          ext: 'png',
          bytes: fakeObject('png', 40_000),
        });
      } catch (error) {
        thrown = error;
      }

      // The message is asserted whole, not merely matched on "short write".
      // `writeObject` now calls the *shared* assertion in `internal.ts`, which
      // takes its `consequence` sentence from the caller — so this pins both
      // halves: the shared prefix naming the file and the two byte counts (so
      // the fault is findable), and the object writer's own consequence, which
      // is what makes this the truncation §5's predicate cannot see.
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toBe(
        `short write to ${partialPath({ studyDir, requestKey: KEY, ext: 'png' })}: ` +
          'stored 64 of 40000 bytes. ' +
          'A truncated object keeps its magic bytes and clears contract §5’s 1024-byte floor, ' +
          'so the predicate would certify it and the cache would serve it forever.',
      );

      // Nothing was renamed: the store never gains the truncated object, and
      // the predicate cannot be fooled by a file that is not there.
      expect(readdirSync(objectsDir())).toStrictEqual([]);
      expect(isCached({ studyDir, requestKey: KEY, ext: 'png' })).toBe(false);

      // The truncated bytes stay confined to out/.tmp/, where the next run's
      // sweep removes them — the same posture as an interrupted write.
      expect(readdirSync(tmpPath())).toStrictEqual([`${KEY}.png.partial`]);
      expect(statSync(partialPath({ studyDir, requestKey: KEY, ext: 'png' })).size).toBe(64);
    });

    /**
     * Contract §1: "A mid-run I/O fault is not an exit-3 condition. Exit 3
     * means *refused to start*. A short write, a failed rename or a full disk
     * during a cell is recorded as that cell's `error` outcome (§9) and reaches
     * the exit status through §1's ordinary fold, which is exit 1."
     *
     * So the throw must stay a plain `Error`. A `MediaLabError` here would be
     * narrowed by the CLI and reported as the whole run having refused to
     * start, on one cell's bad write — and would take the other cells' outcomes
     * with it.
     */
    it('throws a plain Error, not a MediaLabError at exit 3', async () => {
      vi.resetModules();
      vi.doMock('node:fs', async () => {
        const actual = await vi.importActual<typeof NodeFs>('node:fs');
        return {
          ...actual,
          default: actual,
          writeSync: (fd: number, data: Uint8Array): number => actual.writeSync(fd, data.subarray(0, 64)),
        };
      });

      const shortWriting = await import('../src/cache.js');

      let thrown: unknown;
      try {
        shortWriting.writeObject({
          studyDir,
          requestKey: KEY,
          ext: 'png',
          bytes: fakeObject('png', 40_000),
        });
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(Error);
      expect(isMediaLabError(thrown)).toBe(false);
    });
  });

  describe('sweepStalePartials', () => {
    it('removes every stale entry under out/.tmp/ and reports them', () => {
      mkdirSync(tmpPath(), { recursive: true });
      writeFileSync(partialPath({ studyDir, requestKey: KEY, ext: 'png' }), fakeObject('png', 900));
      writeFileSync(
        partialPath({ studyDir, requestKey: OTHER_KEY, ext: 'jpg' }),
        fakeObject('jpg', 9000),
      );

      const swept = sweepStalePartials(studyDir);

      expect(swept.sort()).toStrictEqual([`${KEY}.png.partial`, `${OTHER_KEY}.jpg.partial`].sort());
      expect(readdirSync(tmpPath())).toStrictEqual([]);
    });

    it('never touches out/objects/', () => {
      writeObject({ studyDir, requestKey: KEY, ext: 'png', bytes: fakeObject('png', 4096) });
      writeFileSync(
        partialPath({ studyDir, requestKey: OTHER_KEY, ext: 'png' }),
        fakeObject('png', 4096),
      );

      sweepStalePartials(studyDir);

      expect(isCached({ studyDir, requestKey: KEY, ext: 'png' })).toBe(true);
      expect(readdirSync(objectsDir())).toStrictEqual([`${KEY}.png`]);
    });

    it('is a no-op when out/.tmp/ does not exist yet', () => {
      expect(sweepStalePartials(studyDir)).toStrictEqual([]);
    });

    it('removes a stale sub-directory as well as stale files', () => {
      mkdirSync(path.join(tmpPath(), 'orphan-dir'), { recursive: true });
      writeFileSync(path.join(tmpPath(), 'orphan-dir', 'inner'), 'x', 'utf8');

      expect(sweepStalePartials(studyDir)).toStrictEqual(['orphan-dir']);
      expect(readdirSync(tmpPath())).toStrictEqual([]);
    });
  });

  describe('isLfsPointer', () => {
    it('recognises the pointer git-lfs writes', () => {
      expect(isLfsPointer(new TextEncoder().encode(lfsPointer()))).toBe(true);
      expect(LFS_POINTER_PREFIX).toBe('version https://git-lfs');
    });

    it('does not mistake ordinary text or binary for a pointer', () => {
      expect(isLfsPointer(new TextEncoder().encode(shortParagraph()))).toBe(false);
      expect(isLfsPointer(fakeObject('png', 4096))).toBe(false);
      expect(isLfsPointer(new Uint8Array())).toBe(false);
    });
  });

  describe('checkReferenceInput — the full binary predicate (contract §5)', () => {
    const reference = (name: string): string => {
      const file = path.join(studyDir, 'in', 'S1', name);
      mkdirSync(path.dirname(file), { recursive: true });
      return file;
    };

    it('passes a real reference image', () => {
      const file = reference('face-front.png');
      writeFileSync(file, fakeObject('png', 40_000));

      expect(() => {
        checkReferenceInput(file);
      }).not.toThrow();
    });

    /**
     * Contract §5 accepts `png`, `jpg` **and `jpeg`** on input. `.jpeg` is the
     * case that only the input set carries: it is not an `outputExt`, so a
     * check written against the output table would refuse a perfectly ordinary
     * study photograph.
     */
    it('accepts .jpeg, which the outputExt table does not carry', () => {
      const file = reference('plate.jpeg');
      writeFileSync(file, fakeObject('jpg', 40_000));

      expect(() => {
        checkReferenceInput(file);
      }).not.toThrow();
      expect(Object.keys(MAGIC_BYTES)).not.toContain('jpeg');
    });

    it('accepts every extension the input set declares, and nothing else', () => {
      for (const ext of REFERENCE_INPUT_EXTS) {
        const file = reference(`ref.${ext}`);
        writeFileSync(file, fakeObject(ext === 'png' ? 'png' : 'jpg', 40_000));

        expect(() => {
          checkReferenceInput(file);
        }).not.toThrow();
      }
    });

    /**
     * §5's operational consequence for Phase 6: "a HEIC straight off a phone is
     * refused and must be converted before it enters `in/`". The refusal has to
     * be actionable on sight, so it names the extension it got, the ones it
     * accepts, and what to do about it.
     */
    it('refuses a HEIC off a phone with a message that says how to fix it', () => {
      const file = reference('IMG_4821.heic');
      writeFileSync(file, fakeObject('jpg', 40_000));

      expectRefusal(() => {
        checkReferenceInput(file);
      }, '.heic');

      try {
        checkReferenceInput(file);
      } catch (error) {
        const message = (error as Error).message;
        expect(message).toContain('PNG or JPEG');
        expect(message).toContain('png, jpg, jpeg');
        expect(message).toContain('convert');
      }
    });

    it('exits 3 when the reference is absent', () => {
      expectRefusal(() => {
        checkReferenceInput(reference('missing.png'));
      }, 'missing.png');
    });

    it('exits 3 on an LFS pointer standing in for a reference image', () => {
      const file = reference('face-front.png');
      writeFileSync(file, lfsPointer(), 'utf8');

      expectRefusal(() => {
        checkReferenceInput(file);
      }, 'face-front.png');
    });

    it('exits 3 on a truncated reference', () => {
      const file = reference('face-front.png');
      writeFileSync(file, fakeObject('png', 900));

      expectRefusal(() => {
        checkReferenceInput(file);
      }, 'face-front.png');
    });

    it('exits 3 when the bytes disagree with the extension', () => {
      const file = reference('face-front.png');
      writeFileSync(file, fakeObject('jpg', 40_000));

      expectRefusal(() => {
        checkReferenceInput(file);
      }, 'face-front.png');
    });

    it('exits 3 on an extension the magic-byte table does not govern', () => {
      const file = reference('plate.webp');
      writeFileSync(file, fakeObject('png', 40_000));

      expectRefusal(() => {
        checkReferenceInput(file);
      }, 'plate.webp');
    });
  });

  describe('checkTextInput — the pointer check only (contract §5)', () => {
    const anchor = (name: string): string => {
      const file = path.join(studyDir, 'in', 'style', name);
      mkdirSync(path.dirname(file), { recursive: true });
      return file;
    };

    it('passes a forty-word paragraph rather than failing the binary size floor', () => {
      const file = anchor('anchor.txt');
      writeFileSync(file, shortParagraph(), 'utf8');

      expect(statSync(file).size).toBeLessThan(MIN_OBJECT_BYTES);
      expect(() => {
        checkTextInput(file);
      }).not.toThrow();
    });

    it('passes an empty text file — emptiness is not a pointer', () => {
      const file = anchor('empty.txt');
      writeFileSync(file, '', 'utf8');

      expect(() => {
        checkTextInput(file);
      }).not.toThrow();
    });

    it('exits 3 on an LFS pointer', () => {
      const file = anchor('anchor.txt');
      writeFileSync(file, lfsPointer(), 'utf8');

      expectRefusal(() => {
        checkTextInput(file);
      }, 'anchor.txt');
    });

    it('exits 3 when the text input is absent', () => {
      expectRefusal(() => {
        checkTextInput(anchor('absent.txt'));
      }, 'absent.txt');
    });

    it('never runs a text input through the magic-byte gate', () => {
      // The one failure the two-check split exists to prevent: a short paragraph
      // matches no signature and is under the floor, so the binary predicate
      // would refuse it.
      const file = anchor('anchor.txt');
      writeFileSync(file, shortParagraph(), 'utf8');

      expect(() => {
        checkTextInput(file);
      }).not.toThrow();
      expectRefusal(() => {
        checkReferenceInput(file);
      }, 'anchor.txt');
    });

    it('refuses a text input at the size/magic gate itself, not merely at the extension', () => {
      // The case above refuses on the *extension* — `anchor.txt` is outside the
      // magic-byte table, so `checkReferenceInput` never reaches the size floor
      // or the signature check and does not prove what the split exists for.
      // The same paragraph written to a `.png`-named file walks past the
      // extension check and into the binary gate proper: 250-odd bytes is under
      // the floor and carries no signature, so it is the gate itself that a
      // text input must never be put through.
      const file = anchor('anchor.png');
      writeFileSync(file, shortParagraph(), 'utf8');

      expect(statSync(file).size).toBeLessThan(MIN_OBJECT_BYTES);
      expect(() => {
        checkTextInput(file);
      }).not.toThrow();
      expectRefusal(() => {
        checkReferenceInput(file);
      }, `at or under the ${String(MIN_OBJECT_BYTES)}-byte floor`);
    });
  });

  it('names the input-check failure E_INPUT_INVALID, never E_NO_LFS', async () => {
    // §1's `E_NO_LFS` condition is literally "`git lfs` not installed". A
    // truncated, empty or wrong-signature reference is not an LFS problem and
    // its remedy differs, so the input checks carry their own code. The source
    // check is the half a value assertion cannot make: it pins that no other
    // refusal in this module quietly kept the old code.
    expect(INPUT_CHECK_CODE).toBe('E_INPUT_INVALID');

    const source = await import('node:fs/promises').then((fs) =>
      fs.readFile(new URL('../src/cache.ts', import.meta.url), 'utf8'),
    );

    expect(source).not.toContain("'E_NO_LFS'");
  });

  it('does not call process.exit from the library module', async () => {
    const source = await import('node:fs/promises').then((fs) =>
      fs.readFile(new URL('../src/cache.ts', import.meta.url), 'utf8'),
    );

    expect(source).not.toContain('process.exit');
  });
});
