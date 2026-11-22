import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { blindAxis } from '../src/blind.js';
import type { RunConfig } from '../src/config.js';
import { MANIFEST_FILE_NAME, MANIFEST_VERSION } from '../src/output.js';
import type { ManifestRecord } from '../src/output.js';
import {
  BLIND_ITEM_FIELDS,
  MixedFormatBlindError,
  SHEET_FILES,
  UnknownRunError,
  emitSheet,
} from '../src/sheet.js';
import type { BlindKey, BlindSheetManifest, SheetManifest } from '../src/sheet.js';

/**
 * Plan steps 4.4, 4.5, 4.12 and 4.13 — the `sheet` emitter.
 *
 * **Nothing here reads a credential, touches a network or asserts the viewer's
 * content.** The corpus is a temporary study whose PNGs are assembled byte by
 * byte, and the assertions about `sheet.html`/`viewer.js` are about *copying*
 * whatever `src/viewer/` holds — a parallel work unit owns what that is.
 *
 * The two tests that carry the most weight are the blinding pair. One scans the
 * **whole rendered page source** — manifest, markup and image paths — for arm,
 * model and subject identifiers, because an earlier draft of this design wrote
 * outputs to a path containing the subject name while asserting only that
 * manifest *fields* were omitted, and passed green with the blinding defeated.
 * The other asserts **exact key-set equality** against contract §7's six names
 * rather than the absence of the six that plan.md happens to list: §6's record
 * also carries `accepted`, `error`, `reducedFields`, `v`, `at`, `gitSha`,
 * `tool`, `attempts` and `refusalExhausted`, and a named-absence test passes
 * while every one of them leaks.
 *
 * The blind fixture is **single-format**, because contract §7 makes that the
 * only shape `--blind` emits without a flag: a run whose arms span more than one
 * `outputExt` is refused, since §4 puts the extension in every `<img src>` and a
 * mixed-format blind page therefore groups its own columns. The mixed-format
 * fixture lives beside it and is used only by the three tests that exercise that
 * gate — the refusal, the `--allow-mixed-format` disclosure, and the proof that
 * a single-format run is untouched by either.
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Uint8Array.from([0xff, 0xd8, 0xff]);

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

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  new DataView(out.buffer).setUint32(0, data.byteLength);
  out.set(Uint8Array.from([...type].map((character) => character.charCodeAt(0))), 4);
  out.set(data, 8);
  return out;
}

/** A PNG over contract §5's 1024-byte floor, so it passes the cache predicate. */
function makePng(seed = 1): Uint8Array {
  const pixels = new Uint8Array(4096);
  pixels.fill(seed % 251);
  return concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', new Uint8Array(13)),
    pngChunk('IDAT', pixels),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

/**
 * A JPEG over contract §5's 1024-byte floor, so it passes the cache predicate.
 *
 * It exists because `outputExt` is **not uniform across arms** — contract §8's
 * table declares `jpg` for `seedream` and `flux-2-max` against `png` for the
 * other three — and a fixture that emits only PNGs cannot see what a
 * mixed-format study does to the blind sheet's image paths.
 */
function makeJpg(seed = 1): Uint8Array {
  const body = new Uint8Array(4096);
  body.fill(seed % 251);
  return concat([JPEG_SIGNATURE, body, Uint8Array.from([0xff, 0xd9])]);
}

const temporaries: string[] = [];

afterEach(() => {
  while (temporaries.length > 0) {
    const dir = temporaries.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function makeStudy(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'media-lab-sheet-'));
  temporaries.push(dir);
  writeFileSync(path.join(dir, 'run.config.ts'), 'export default {}\n', 'utf8');
  return dir;
}

const RUN_ID = '20260816-120000-abcdef';

function manifestBase(runId: string): ManifestRecord {
  return {
    v: MANIFEST_VERSION,
    tool: 'media-lab@test',
    gitSha: 'deadbeef',
    runId,
    requestKey: 'k1',
    endpoint: 'fal-ai/flux-2/flash/edit',
    armId: 'flux-flash',
    subjectId: 'S1',
    replicate: 0,
    prompt: 'a portrait of Marina Kowalski, seated',
    params: { guidance: 3.5 },
    referenceHashes: ['abc'],
    seed: 7,
    file: 'out/objects/k1.png',
    billableUnits: 2,
    costUsd: 0.219,
    ms: 8123,
    attempts: 1,
    refusalExhausted: false,
    accepted: true,
    error: null,
    outcome: 'ok',
    at: '2026-08-16T00:00:00.000Z',
  };
}

function writeManifest(
  studyDir: string,
  runId: string,
  records: readonly Partial<ManifestRecord>[],
): void {
  const dir = path.join(studyDir, 'out', runId);
  mkdirSync(dir, { recursive: true });
  const lines = records.map((partial) => JSON.stringify({ ...manifestBase(runId), ...partial }));
  writeFileSync(path.join(dir, MANIFEST_FILE_NAME), `${lines.join('\n')}\n`, 'utf8');
}

/** Puts a real object under `out/objects/`, so the cache predicate can pass. */
function writeObjectFor(studyDir: string, requestKey: string, seed = 1): void {
  const dir = path.join(studyDir, 'out', 'objects');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${requestKey}.png`), makePng(seed));
}

/** The `jpg` half of a mixed-format study — see {@link makeJpg}. */
function writeJpgObjectFor(studyDir: string, requestKey: string, seed = 1): void {
  const dir = path.join(studyDir, 'out', 'objects');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${requestKey}.jpg`), makeJpg(seed));
}

/**
 * A ~130-byte `git lfs` pointer standing where the object should be — a fresh
 * clone with no `git lfs pull` (contract §4, §5).
 *
 * It is one of the three cases {@link deriveHasObject}'s disk check exists for,
 * and the only one whose file both *exists* and is readable: nothing but §5's
 * 1024-byte floor and its magic-byte check separates it from an image.
 */
function writeLfsPointerFor(studyDir: string, requestKey: string): void {
  const dir = path.join(studyDir, 'out', 'objects');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, `${requestKey}.png`),
    'version https://git-lfs.github.com/spec/v1\n' +
      'oid sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08\n' +
      'size 4128\n',
    'utf8',
  );
}

function makeConfig(armIds: readonly string[], subjectIds: readonly string[]): RunConfig {
  return {
    arms: armIds.map((id) => ({ id, endpoint: 'fal-ai/flux-2/flash/edit' })),
    subjects: subjectIds.map((id) => ({ id, references: [] })),
    prompt: (): string => 'p',
    replicates: 1,
  };
}

function readJson<T>(studyDir: string, runId: string, name: string): T {
  return JSON.parse(readFileSync(path.join(studyDir, 'out', runId, name), 'utf8')) as T;
}

const silently = (): void => {
  // The lenient read's warnings are asserted where they matter, not everywhere.
};

// ---------------------------------------------------------------------------
// Step 4.5 — manifest.json
// ---------------------------------------------------------------------------

describe('manifest.json', () => {
  it('is valid JSON, folded last-wins per requestKey, with an ok not superseded by a later failure', () => {
    const study = makeStudy();
    writeObjectFor(study, 'k1');
    writeManifest(study, RUN_ID, [
      { requestKey: 'k1', outcome: 'error', error: 'transport', attempts: 1 },
      // The `ok` that must survive: contract §6's first fold exception.
      { requestKey: 'k1', outcome: 'ok', attempts: 2, costUsd: 0.5 },
      { requestKey: 'k1', outcome: 'error', error: 'a later broken row', attempts: 3 },
      // Ordinary last-wins on a key that never succeeded.
      { requestKey: 'k2', file: 'out/objects/k2.png', outcome: 'error', error: 'first' },
      { requestKey: 'k2', file: 'out/objects/k2.png', outcome: 'refused', error: 'last' },
    ]);

    emitSheet({ studyDir: study, runId: RUN_ID, warn: silently });
    const manifest = readJson<SheetManifest>(study, RUN_ID, SHEET_FILES.manifest);

    expect(manifest.items).toHaveLength(2);
    const k1 = manifest.items.find((item) => item.requestKey === 'k1');
    const k2 = manifest.items.find((item) => item.requestKey === 'k2');
    expect(k1?.outcome).toBe('ok');
    expect(k1?.error).toBeNull();
    expect(k1?.costUsd).toBe(0.5);
    expect(k1?.hasObject).toBe(true);
    expect(k2?.outcome).toBe('refused');
    expect(k2?.error).toBe('last');
  });

  it('renders ok and cached rows identically — both are objects on disk', () => {
    const study = makeStudy();
    writeObjectFor(study, 'ok-key', 2);
    writeObjectFor(study, 'cached-key', 3);
    writeManifest(study, RUN_ID, [
      { requestKey: 'ok-key', file: 'out/objects/ok-key.png', outcome: 'ok' },
      {
        requestKey: 'cached-key',
        file: 'out/objects/cached-key.png',
        outcome: 'cached',
        attempts: 0,
        accepted: false,
        billableUnits: null,
        costUsd: null,
        ms: 0,
      },
    ]);

    emitSheet({ studyDir: study, runId: RUN_ID, warn: silently });
    const manifest = readJson<SheetManifest>(study, RUN_ID, SHEET_FILES.manifest);

    const [ok, cached] = ['ok-key', 'cached-key'].map((key) =>
      manifest.items.find((item) => item.requestKey === key),
    );
    expect(ok?.hasObject).toBe(true);
    expect(cached?.hasObject).toBe(true);
    expect(ok?.file).toBe('../objects/ok-key.png');
    expect(cached?.file).toBe('../objects/cached-key.png');
  });

  it('reports hasObject false for a refusalExhausted skip row, whose error is null', () => {
    const study = makeStudy();
    writeManifest(study, RUN_ID, [
      {
        requestKey: 'skipped',
        file: 'out/objects/skipped.png',
        outcome: 'refused',
        attempts: 0,
        refusalExhausted: true,
        accepted: false,
        billableUnits: null,
        costUsd: null,
        ms: 0,
        // §6's synthetic-row rule: a genuine failure carrying `error: null`.
        // `error !== null` as a failure predicate reports this row as fine.
        error: null,
      },
    ]);

    emitSheet({ studyDir: study, runId: RUN_ID, warn: silently });
    const manifest = readJson<SheetManifest>(study, RUN_ID, SHEET_FILES.manifest);

    expect(manifest.items[0]?.hasObject).toBe(false);
    expect(manifest.items[0]?.error).toBeNull();
  });

  it('reports hasObject false for an ok row whose object was deleted since the run', () => {
    const study = makeStudy();
    writeManifest(study, RUN_ID, [{ requestKey: 'k1', outcome: 'ok' }]);

    emitSheet({ studyDir: study, runId: RUN_ID, warn: silently });

    expect(readJson<SheetManifest>(study, RUN_ID, SHEET_FILES.manifest).items[0]?.hasObject).toBe(
      false,
    );
  });

  /**
   * The third of the three cases `deriveHasObject`'s disk check names, and the
   * only one whose file exists: a fresh clone with no `git lfs pull` leaves a
   * ~130-byte pointer under `out/objects/` (contract §4, §5). Nothing but §5's
   * 1024-byte floor and its magic-byte check tells it from an image — an
   * existence-only predicate would render every cell of a fresh clone as a
   * broken `<img>` while claiming the object is there.
   */
  it('reports hasObject false for an un-pulled LFS pointer standing in for the object', () => {
    const study = makeStudy();
    writeManifest(study, RUN_ID, [{ requestKey: 'k1', outcome: 'ok' }]);
    writeLfsPointerFor(study, 'k1');

    emitSheet({ studyDir: study, runId: RUN_ID, warn: silently });
    const item = readJson<SheetManifest>(study, RUN_ID, SHEET_FILES.manifest).items[0];

    expect(existsSync(path.join(study, 'out', 'objects', 'k1.png'))).toBe(true);
    expect(item?.outcome).toBe('ok');
    expect(item?.hasObject).toBe(false);
  });

  /**
   * **`outcome` is read as defensively as every other field.**
   *
   * Contract §6's lenient read returns a record missing a field on an older `v`
   * with a named warning rather than dropping the line, so `record.outcome` can
   * genuinely be absent. An undefensive read puts `undefined` on the item,
   * `JSON.stringify` drops the key entirely, and the emitted item has **no
   * `outcome` key at all** while `SheetItem.outcome: Outcome` claims it is
   * always present. The viewer guards each field with `present()`, so that cell
   * silently loses its failure badge and a degraded row renders as an ordinary
   * missing image — a row that is *unclassifiable* reads as a row that merely
   * has no object.
   */
  it('classifies a record whose outcome is missing rather than emitting no outcome key', () => {
    const study = makeStudy();
    writeObjectFor(study, 'k1');
    writeManifest(study, RUN_ID, [{ requestKey: 'k1', outcome: undefined }]);

    emitSheet({ studyDir: study, runId: RUN_ID, warn: silently });
    const raw = JSON.parse(
      readFileSync(path.join(study, 'out', RUN_ID, SHEET_FILES.manifest), 'utf8'),
    ) as { items: Record<string, unknown>[] };

    expect(Object.keys(raw.items[0] ?? {})).toContain('outcome');
    // Not `ok`: §6 makes `outcome` the failure predicate, and a row whose
    // classification was lost is not one the sheet may present as a success.
    expect(raw.items[0]?.['outcome']).toBe('error');
    expect(raw.items[0]?.['hasObject']).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Ordering — the Definition of Done's two halves
// ---------------------------------------------------------------------------

describe('axis order', () => {
  it('keeps the config’s arm and subject order regardless of manifest line order', () => {
    const study = makeStudy();
    // Completion order, which is what concurrency 4 actually appends.
    writeManifest(study, RUN_ID, [
      { requestKey: 'a', file: 'out/objects/a.png', armId: 'zeta', subjectId: 'S3' },
      { requestKey: 'b', file: 'out/objects/b.png', armId: 'alpha', subjectId: 'S1' },
      { requestKey: 'c', file: 'out/objects/c.png', armId: 'mid', subjectId: 'S2' },
    ]);

    emitSheet({
      studyDir: study,
      runId: RUN_ID,
      config: makeConfig(['alpha', 'mid', 'zeta'], ['S1', 'S2', 'S3']),
      warn: silently,
    });
    const manifest = readJson<SheetManifest>(study, RUN_ID, SHEET_FILES.manifest);

    expect(manifest.arms).toEqual(['alpha', 'mid', 'zeta']);
    expect(manifest.subjects).toEqual(['S1', 'S2', 'S3']);
    expect(manifest.blind).toBe(false);
  });

  it('appends an arm present in the fold but absent from the config rather than dropping it', () => {
    const study = makeStudy();
    writeManifest(study, RUN_ID, [
      { requestKey: 'a', file: 'out/objects/a.png', armId: 'kept' },
      { requestKey: 'b', file: 'out/objects/b.png', armId: 'orphan' },
    ]);

    emitSheet({
      studyDir: study,
      runId: RUN_ID,
      config: makeConfig(['kept'], ['S1']),
      warn: silently,
    });

    expect(readJson<SheetManifest>(study, RUN_ID, SHEET_FILES.manifest).arms).toEqual([
      'kept',
      'orphan',
    ]);
  });

  it('falls back to lexicographic order with no config, and lists replicates ascending', () => {
    const study = makeStudy();
    writeManifest(study, RUN_ID, [
      { requestKey: 'a', file: 'out/objects/a.png', armId: 'zeta', replicate: 2 },
      { requestKey: 'b', file: 'out/objects/b.png', armId: 'alpha', replicate: 0 },
      { requestKey: 'c', file: 'out/objects/c.png', armId: 'mid', replicate: 10 },
    ]);

    emitSheet({ studyDir: study, runId: RUN_ID, config: null, warn: silently });
    const manifest = readJson<SheetManifest>(study, RUN_ID, SHEET_FILES.manifest);

    expect(manifest.arms).toEqual(['alpha', 'mid', 'zeta']);
    expect(manifest.replicates).toEqual([0, 2, 10]);
  });
});

// ---------------------------------------------------------------------------
// Steps 4.12 and 4.13 — blind mode
// ---------------------------------------------------------------------------

/**
 * The blind fixture's arms — **single-format, which is what `--blind` emits**.
 *
 * Contract §7 refuses a blind emission whose arms span more than one
 * `outputExt`, so a mixed fixture here would make every test below assert the
 * refusal instead of the thing it is named for. {@link MIXED_ARMS} carries the
 * other case.
 */
const BLIND_ARMS = [
  { armId: 'gpt-image-2', subjectId: 'MarinaK', ext: 'png' },
  { armId: 'flux-flash', subjectId: 'TomaszW', ext: 'png' },
  { armId: 'nano-banana-pro', subjectId: 'AnyaZ', ext: 'png' },
] as const;

/**
 * The same study with `seedream` swapped in for one arm — `outputExt: 'jpg'`
 * against two `png`s, which is contract §8's candidate table and what a real
 * multi-arm study looks like. This is the shape §7 refuses to blind.
 */
const MIXED_ARMS = [
  { armId: 'gpt-image-2', subjectId: 'MarinaK', ext: 'png' },
  { armId: 'flux-flash', subjectId: 'TomaszW', ext: 'png' },
  { armId: 'seedream', subjectId: 'AnyaZ', ext: 'jpg' },
] as const;

/**
 * A study whose identifiers are all distinctive strings, so a scan of the whole
 * page source cannot pass by coincidence.
 *
 * Two replicates per arm, so "every cell of one column shares one extension" is
 * a property with something to say rather than a statement about a single cell.
 */
function makeBlindStudy(arms: readonly { armId: string; subjectId: string; ext: string }[] = BLIND_ARMS): string {
  const study = makeStudy();
  const cells = arms.flatMap((arm, index) =>
    [0, 1].map((replicate) => ({
      ...arm,
      replicate,
      key: `c${String(index)}${String(replicate)}`,
    })),
  );
  writeManifest(
    study,
    RUN_ID,
    cells.map((cell) => ({
      requestKey: cell.key,
      file: `out/objects/${cell.key}.${cell.ext}`,
      armId: cell.armId,
      subjectId: cell.subjectId,
      endpoint: `openai/${cell.armId}/edit`,
      prompt: `a portrait of ${cell.subjectId}`,
      params: { subject: cell.subjectId },
      replicate: cell.replicate,
    })),
  );
  for (const [index, cell] of cells.entries()) {
    if (cell.ext === 'jpg') writeJpgObjectFor(study, cell.key, index + 1);
    else writeObjectFor(study, cell.key, index + 1);
  }
  return study;
}

/** Every identifier that must not survive into the blind page's source. */
const IDENTIFIERS = [
  'gpt-image-2',
  'flux-flash',
  'nano-banana-pro',
  'MarinaK',
  'TomaszW',
  'AnyaZ',
  'openai',
];

describe('sheet --blind', () => {
  it('leaks no arm, model or subject identifier anywhere in the rendered page source', () => {
    const study = makeBlindStudy();

    emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently });

    // Everything the browser loads for the blind page: the markup, the manifest
    // it fetches, and the viewer that renders it — concatenated and scanned as
    // one body of text, because the earlier defect this guards against lived in
    // an <img src>, not in a manifest field.
    const runDir = path.join(study, 'out', RUN_ID);
    const source = [SHEET_FILES.blindPage, SHEET_FILES.blindManifest, SHEET_FILES.viewer]
      .map((name) => readFileSync(path.join(runDir, name), 'utf8'))
      .join('\n');

    for (const identifier of IDENTIFIERS) expect(source).not.toContain(identifier);
    // The image paths are in the scanned text above, so this asserts the shape
    // rather than repeating the scan — and it asserts the property that is
    // actually true of a **mixed-format** study: the *stem* is the content-hashed
    // `requestKey` and carries no identity, while the extension is
    // descriptor-derived and is `png` or `jpg` depending on the arm. See the
    // known-limitation test below for what that costs.
    const manifest = readJson<BlindSheetManifest>(study, RUN_ID, SHEET_FILES.blindManifest);
    for (const item of manifest.items) {
      expect(item.file).toMatch(/^\.\.\/objects\/[a-z0-9]+\.(?:png|jpg)$/u);
      expect(item.file).toBe(
        `../objects/${item.requestKey}${item.file.slice(item.file.lastIndexOf('.'))}`,
      );
    }

    // And the key that *does* carry the identities is a separate file the page
    // never fetches (contract §7). **`viewer.js` is what fetches**, so it is the
    // file that has to be scanned: the page markup names only the manifest, and
    // a guard reading the markup alone would stay green through exactly the
    // future viewer edit it exists to catch.
    const key = readJson<BlindKey>(study, RUN_ID, SHEET_FILES.blindKey);
    expect(Object.values(key.arms).sort()).toEqual(['flux-flash', 'gpt-image-2', 'nano-banana-pro']);
    for (const name of [SHEET_FILES.blindPage, SHEET_FILES.viewer]) {
      expect(readFileSync(path.join(runDir, name), 'utf8')).not.toContain(SHEET_FILES.blindKey);
    }
  });

  /**
   * **Contract §7's mixed-format gate — the refusal.**
   *
   * `file` is `../objects/<requestKey>.<ext>` (§4) and `<ext>` comes from
   * `descriptor.outputExt`, which is not uniform: §8's table declares `png` for
   * `gpt-image-2`, `flux-2/flash` and `nano-banana-pro` against `jpg` for
   * `seedream` and `flux-2-max`. In a mixed-format study the extension is a
   * **stable per-column grouping** in the `<img src>` of every cell — the exact
   * class §7 bans `outcome` for, and one no emitter change can close.
   *
   * So the tool refuses. The assertions below are about the two things that make
   * a refusal useful rather than merely correct: the message has to name the arms
   * and their formats, or the operator cannot tell which arm to drop; and
   * **nothing may be written**, or the run directory is left holding a blind
   * manifest and a `blind-key.json` from an emission that was rejected.
   */
  it('refuses a blind emission whose arms span two output formats, naming them, writing nothing', () => {
    const study = makeBlindStudy(MIXED_ARMS);

    let thrown: unknown = null;
    try {
      emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(MixedFormatBlindError);
    const message = (thrown as Error).message;
    // Every arm, with the format that groups its column.
    expect(message).toContain('gpt-image-2 → .png');
    expect(message).toContain('flux-flash → .png');
    expect(message).toContain('seedream → .jpg');
    // And the way out, both halves of it.
    expect(message).toContain('--allow-mixed-format');
    expect(message).toMatch(/single-format subset/u);
    expect((thrown as MixedFormatBlindError).extensions).toEqual({
      'gpt-image-2': 'png',
      'flux-flash': 'png',
      seedream: 'jpg',
    });

    for (const name of [SHEET_FILES.blindManifest, SHEET_FILES.blindKey, SHEET_FILES.blindPage]) {
      expect(existsSync(path.join(study, 'out', RUN_ID, name))).toBe(false);
    }
  });

  /**
   * **The escape hatch — it proceeds, prints the leak, and records it.**
   *
   * Recording it in `blind-key.json` rather than only printing it is the half
   * that matters months later: that file is what a maintainer opens to unblind,
   * which is exactly when "could the grader have grouped these columns?" has to
   * be answerable, and a line of stderr is long gone by then.
   */
  it('proceeds under --allow-mixed-format, warns, and records the leak in blind-key.json', () => {
    const study = makeBlindStudy(MIXED_ARMS);
    const warnings: string[] = [];

    emitSheet({
      studyDir: study,
      runId: RUN_ID,
      blind: true,
      allowMixedFormat: true,
      warn: (message) => warnings.push(message),
    });

    expect(warnings.join('\n')).toContain('--allow-mixed-format');
    expect(warnings.join('\n')).toContain('seedream → .jpg');

    const key = readJson<BlindKey>(study, RUN_ID, SHEET_FILES.blindKey);
    expect(key.mixedFormat).toEqual({
      allowedBy: '--allow-mixed-format',
      extensions: { 'gpt-image-2': 'png', 'flux-flash': 'png', seedream: 'jpg' },
    });

    // The emission is otherwise a normal blind one — the flag admits the leak,
    // it does not weaken anything else.
    const manifest = readJson<BlindSheetManifest>(study, RUN_ID, SHEET_FILES.blindManifest);
    expect(manifest.items).toHaveLength(MIXED_ARMS.length * 2);
    for (const item of manifest.items) {
      expect(Object.keys(item).sort()).toEqual([
        'armToken',
        'file',
        'hasObject',
        'replicate',
        'requestKey',
        'subjectToken',
      ]);
    }
    // And the leak the flag admits is real, which is why it had to be admitted:
    // every column carries one extension and the columns do not all share it.
    const byToken = new Map<string, Set<string>>();
    for (const item of manifest.items) {
      const extension = item.file.slice(item.file.lastIndexOf('.') + 1);
      byToken.set(item.armToken, (byToken.get(item.armToken) ?? new Set<string>()).add(extension));
    }
    expect(byToken.size).toBe(MIXED_ARMS.length);
    for (const extensions of byToken.values()) expect(extensions.size).toBe(1);
    expect(new Set([...byToken.values()].flatMap((set) => [...set])).size).toBeGreaterThan(1);
  });

  /**
   * **The gate reads `file`, never `hasObject`.** §7's allowlist admits `file`
   * unconditionally, so a frame whose object is missing from disk still puts its
   * extension in the blind page source and still groups its column. A gate keyed
   * on `hasObject` would call this run clean — the leak surviving the check
   * written to find it.
   */
  it('sees the leak on a column whose objects are all missing from disk', () => {
    const study = makeStudy();
    // Two arms, two formats, and NOT ONE object written: every frame renders a
    // placeholder, and every `file` still names its extension.
    writeManifest(study, RUN_ID, [
      { requestKey: 'p1', armId: 'gpt-image-2', file: 'out/objects/p1.png', outcome: 'ok' },
      { requestKey: 'j1', armId: 'seedream', file: 'out/objects/j1.jpg', outcome: 'ok' },
    ]);

    expect(() => emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently })).toThrowError(
      MixedFormatBlindError,
    );
  });

  /**
   * §7's condition is that "the run's arms span more than one `outputExt`",
   * which one arm carrying both formats satisfies on its own. Unreachable in a
   * manifest this tool can produce — one `runId` is one `run` over one
   * descriptor table — which is exactly why it is pinned rather than argued
   * about: it removes an interpretation from a normative sentence.
   */
  it('refuses a single arm that somehow carries both formats', () => {
    const study = makeStudy();
    writeManifest(study, RUN_ID, [
      { requestKey: 'm1', armId: 'solo', file: 'out/objects/m1.png', outcome: 'ok' },
      { requestKey: 'm2', armId: 'solo', file: 'out/objects/m2.jpg', outcome: 'ok' },
    ]);

    let thrown: unknown = null;
    try {
      emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(MixedFormatBlindError);
    // Named as both, not silently reduced to whichever frame came first.
    expect((thrown as Error).message).toContain('solo → .png + .jpg');
  });

  /**
   * **Nothing is written when the page template is unusable**, which is what
   * makes this arm all-or-nothing rather than nearly so. The refusal ordering
   * above is right because the module writes only once every reason to refuse
   * has been evaluated, and a manifest plus a key with no page to read them
   * would make that doctrine false in the one place it is easiest to miss.
   */
  it('writes neither the blind manifest nor the key when the page template is unusable', () => {
    const study = makeStudy();
    writeManifest(study, RUN_ID, [{ requestKey: 'k1', file: 'out/objects/k1.png', outcome: 'ok' }]);

    const template = path.resolve(import.meta.dirname, '..', 'src', 'viewer', SHEET_FILES.page);
    const original = readFileSync(template, 'utf8');
    // The one line contract §4 fixes, removed — a template that would silently
    // produce a "blind" page pointed at the sighted manifest.
    writeFileSync(template, original.replace(/<script\b[^>]*\bid="manifest-src"[^>]*>[^<]*<\/script>/u, ''), 'utf8');

    try {
      expect(() => emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently })).toThrowError(
        /manifest-src/u,
      );
      for (const name of [SHEET_FILES.blindManifest, SHEET_FILES.blindKey, SHEET_FILES.blindPage]) {
        expect(existsSync(path.join(study, 'out', RUN_ID, name))).toBe(false);
      }
    } finally {
      writeFileSync(template, original, 'utf8');
    }
  });

  it('leaves a single-format run untouched — no flag needed, and nothing recorded', () => {
    const study = makeBlindStudy();
    const warnings: string[] = [];

    emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: (message) => warnings.push(message) });

    expect(warnings).toEqual([]);
    expect(readJson<BlindKey>(study, RUN_ID, SHEET_FILES.blindKey).mixedFormat).toBeNull();
    expect(existsSync(path.join(study, 'out', RUN_ID, SHEET_FILES.blindManifest))).toBe(true);
  });

  /**
   * The gate is a **blind-mode** precondition. A sighted manifest names its arms
   * outright, so an extension that groups the columns discloses nothing the page
   * is not already showing in its column heads — refusing there would block a
   * legitimate render over a leak that does not exist.
   */
  it('never refuses a sighted emission over mixed formats', () => {
    const study = makeBlindStudy(MIXED_ARMS);

    const result = emitSheet({ studyDir: study, runId: RUN_ID, warn: silently });

    expect(result.itemCount).toBe(MIXED_ARMS.length * 2);
    expect(existsSync(path.join(study, 'out', RUN_ID, SHEET_FILES.manifest))).toBe(true);
  });

  it('points the blind page at manifest.blind.json, never at the sighted manifest', () => {
    const study = makeBlindStudy();

    emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently });

    const page = readFileSync(path.join(study, 'out', RUN_ID, SHEET_FILES.blindPage), 'utf8');
    expect(page).toMatch(/id="manifest-src"[^>]*>\s*"manifest\.blind\.json"\s*<\/script>/u);
    expect(page).not.toMatch(/id="manifest-src"[^>]*>\s*"manifest\.json"\s*<\/script>/u);
  });

  it('carries hasObject and never the outcome enum', () => {
    const study = makeStudy();
    writeObjectFor(study, 'k1');
    writeManifest(study, RUN_ID, [
      { requestKey: 'k1', outcome: 'ok' },
      { requestKey: 'k2', file: 'out/objects/k2.png', outcome: 'cached', attempts: 0 },
      { requestKey: 'k3', file: 'out/objects/k3.png', outcome: 'refused', error: 'no' },
    ]);

    emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently });
    const manifest = readJson<BlindSheetManifest>(study, RUN_ID, SHEET_FILES.blindManifest);

    expect(manifest.items).toHaveLength(3);
    for (const item of manifest.items) expect(typeof item.hasObject).toBe('boolean');
    expect(manifest.items.map((item) => item.hasObject)).toEqual([true, false, false]);
    // `outcome` would be a perfect stable per-column label after the ordinary
    // loop edit — one column all `cached`, the edited one all `ok`. Asserted on
    // the parsed keys and values rather than on the file's text: `armToken`
    // contains the substring "ok", so a text scan for the enum passes or fails
    // for the wrong reason.
    for (const item of manifest.items) {
      expect(Object.keys(item)).not.toContain('outcome');
      for (const outcome of ['ok', 'cached', 'refused', 'rate-limited', 'error']) {
        expect(Object.values(item)).not.toContain(outcome);
      }
    }
  });

  it('emits exactly contract §7’s six keys per item — asserted as key-set equality', () => {
    const study = makeBlindStudy();

    emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently });
    const manifest = readJson<BlindSheetManifest>(study, RUN_ID, SHEET_FILES.blindManifest);

    expect(manifest.items.length).toBeGreaterThan(0);
    for (const item of manifest.items) {
      // Exact equality, not the absence of six named fields: §6's record also
      // carries `accepted`, `error`, `reducedFields`, `v`, `at`, `gitSha`,
      // `tool`, `attempts` and `refusalExhausted`, and a named-absence
      // assertion passes green while a subtractive implementation leaks all
      // nine.
      expect(Object.keys(item).sort()).toEqual([
        'armToken',
        'file',
        'hasObject',
        'replicate',
        'requestKey',
        'subjectToken',
      ]);
    }
    expect(Object.keys(manifest).sort()).toEqual([
      'arms',
      'blind',
      'items',
      'replicates',
      'runId',
      'subjects',
      'v',
    ]);
    expect(manifest.blind).toBe(true);
  });

  /**
   * **`BLIND_ITEM_FIELDS` is a runtime cross-check, not a comment.**
   *
   * Its own doc calls it "documentation and a runtime cross-check", and until
   * this test it was neither: it had zero uses in `src/` and in `tests/`, while
   * shipping through the barrel as a public name asserting nothing. It is the
   * guard against §6 gaining a field that reaches the blind item — so the
   * emission checks the constructed item's key set against it and refuses
   * loudly on a mismatch, and this pair asserts the guard *fires* rather than
   * merely that the list is spelled correctly.
   */
  it('cross-checks every emitted blind item against BLIND_ITEM_FIELDS', () => {
    const study = makeBlindStudy();

    emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently });
    const manifest = readJson<BlindSheetManifest>(study, RUN_ID, SHEET_FILES.blindManifest);

    expect([...BLIND_ITEM_FIELDS].sort()).toEqual(Object.keys(manifest.items[0] ?? {}).sort());
  });

  it('refuses the emission when the constructed item and BLIND_ITEM_FIELDS disagree', () => {
    const study = makeBlindStudy();
    // The list is `readonly string[]` to a type checker only; a runtime cross-
    // check that cannot be made to disagree is not under test at all.
    const fields = BLIND_ITEM_FIELDS as string[];

    fields.push('endpoint');
    try {
      expect(() =>
        emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently }),
      ).toThrowError(/BLIND_ITEM_FIELDS/u);
    } finally {
      fields.pop();
    }

    // And the refusal happens before anything is written.
    expect(existsSync(path.join(study, 'out', RUN_ID, SHEET_FILES.blindManifest))).toBe(false);
  });

  it('carries tokens only in the top-level arms and subjects arrays', () => {
    const study = makeBlindStudy();

    emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently });
    const manifest = readJson<BlindSheetManifest>(study, RUN_ID, SHEET_FILES.blindManifest);

    expect(manifest.arms.slice().sort()).toEqual(['A', 'B', 'C']);
    expect(manifest.subjects.slice().sort()).toEqual(['A', 'B', 'C']);
  });

  /**
   * **Both permutation properties, over the same many seeded draws.**
   *
   * A single two-arm emission "differing from config order" is the identity
   * half the time and asserts nothing, so this drives 600 draws through a seeded
   * RNG. Two *independent* distributions are collected, because
   * `blindAxis` makes two independent draws and one assertion cannot see both:
   *
   * 1. **Display order** — the mapping from column position to arm identity,
   *    resolved through the token-to-identity map `blind-key.json` carries.
   * 2. **Token assignment** — which arm got `A`, which got `B`, which got `C`.
   *    Resolving column identity through that map *erases* this draw: a
   *    `tokenOf` derived from `armId` (sorted, or config position) passes all 600
   *    draws of (1) unchanged, because the display shuffle alone produces all six
   *    permutations. Contract §7 requires tokens **non-derivable from `armId`** —
   *    a derived token is invertible by anyone holding `run.config.ts`, which is
   *    the maintainer doing the grading — so the assignment needs its own
   *    distribution.
   *
   * **The draws are taken from `blindAxis` in memory, not through `emitSheet`.**
   * Each emission reads the manifest, probes every object and writes two files,
   * so 600 of them cost 600 rounds of filesystem work for what is a property of
   * the shuffle: a saturated CI host turned that into a 30 s timeout. The test
   * below pins `emitSheet`'s output to exactly these draws, and the calls here
   * consume the RNG in `emitSheet`'s order — arms, then subjects — so the seed
   * yields the same 600 permutations an emission loop would.
   */
  it('draws the column permutation and the token assignment independently of config order', () => {
    const armIds = ['gpt-image-2', 'flux-flash', 'nano-banana-pro'];
    const subjectIds = ['MarinaK', 'TomaszW', 'AnyaZ'];
    const random = seededRandom(20260816);
    const seenOrder = new Map<string, number>();
    const seenAssignment = new Map<string, number>();

    for (let draw = 0; draw < 600; draw += 1) {
      const arms = blindAxis(armIds, random);
      blindAxis(subjectIds, random);
      const columns = arms.order.map((token) => arms.identityOf[token] ?? '?');
      // `A`, `B`, `C` in token order — the assignment draw itself, before any
      // display shuffle is applied on top of it.
      const assignment = ['A', 'B', 'C'].map((token) => arms.identityOf[token] ?? '?');

      expect(columns.slice().sort()).toEqual(armIds.slice().sort());
      expect(assignment.slice().sort()).toEqual(armIds.slice().sort());
      seenOrder.set(columns.join('|'), (seenOrder.get(columns.join('|')) ?? 0) + 1);
      seenAssignment.set(
        assignment.join('|'),
        (seenAssignment.get(assignment.join('|')) ?? 0) + 1,
      );
    }

    // Uniform would be 100 of 600. A permutation entangled with config order
    // would be 600; one merely biased toward it would be far above this bound.
    for (const seen of [seenOrder, seenAssignment]) {
      expect(seen.size).toBe(6);
      const identity = seen.get(armIds.join('|')) ?? 0;
      expect(identity).toBeLessThan(200);
      expect(identity).toBeGreaterThan(30);
    }
  });

  /**
   * **What carries the distribution above onto disk.** Twenty emissions against
   * a mirror of the same seeded RNG: each draw's `manifest.blind.json` order and
   * `blind-key.json` maps must equal `blindAxis` over the **config-ordered** ids,
   * arms drawn before subjects. An emitter that sorted the ids first, drew
   * tokens from `armId`, skipped a draw, reused one draw for both properties or
   * ignored the RNG it was handed emits something else within a draw or two.
   *
   * Every item's tokens are resolved back through the key against the fixture's
   * own identities, keyed by `requestKey`: a valid but wrong token bijection on
   * `items` passes every check above and unblinds each grade to the wrong arm.
   */
  it('emits exactly the draws blindAxis makes from the RNG it is handed, arms before subjects', () => {
    const study = makeBlindStudy();
    const armIds = ['gpt-image-2', 'flux-flash', 'nano-banana-pro'];
    const subjectIds = ['MarinaK', 'TomaszW', 'AnyaZ'];
    const config = makeConfig(armIds, subjectIds);
    const random = seededRandom(20260816);
    const mirror = seededRandom(20260816);
    // `makeBlindStudy` keys each cell `c<arm index><replicate>`.
    const truth = new Map<string, (typeof BLIND_ARMS)[number]>(
      BLIND_ARMS.flatMap((arm, index) =>
        [0, 1].map((replicate) => [`c${String(index)}${String(replicate)}`, arm] as const),
      ),
    );

    for (let draw = 0; draw < 20; draw += 1) {
      emitSheet({ studyDir: study, runId: RUN_ID, blind: true, config, random, warn: silently });
      const manifest = readJson<BlindSheetManifest>(study, RUN_ID, SHEET_FILES.blindManifest);
      const key = readJson<BlindKey>(study, RUN_ID, SHEET_FILES.blindKey);
      const arms = blindAxis(armIds, mirror);
      const subjects = blindAxis(subjectIds, mirror);

      expect(manifest.arms).toEqual(arms.order);
      expect(key.arms).toEqual(arms.identityOf);
      expect(manifest.subjects).toEqual(subjects.order);
      expect(key.subjects).toEqual(subjects.identityOf);
      expect(manifest.items).toHaveLength(truth.size);
      for (const item of manifest.items) {
        const cell = truth.get(item.requestKey);
        expect(key.arms[item.armToken]).toBe(cell?.armId);
        expect(key.subjects[item.subjectToken]).toBe(cell?.subjectId);
      }
    }
  });

  it('never permutes a non-blind emission, whatever the RNG says', () => {
    const study = makeBlindStudy();
    const config = makeConfig(
      ['gpt-image-2', 'flux-flash', 'nano-banana-pro'],
      ['MarinaK', 'TomaszW', 'AnyaZ'],
    );
    const random = seededRandom(7);

    for (let draw = 0; draw < 20; draw += 1) {
      emitSheet({ studyDir: study, runId: RUN_ID, config, random, warn: silently });
      const manifest = readJson<SheetManifest>(study, RUN_ID, SHEET_FILES.manifest);
      expect(manifest.arms).toEqual(['gpt-image-2', 'flux-flash', 'nano-banana-pro']);
      expect(manifest.subjects).toEqual(['MarinaK', 'TomaszW', 'AnyaZ']);
    }
  });
});

/** A small deterministic PRNG (mulberry32) — the test's seam into the shuffle. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Regeneration — the Definition of Done's preservation lines
// ---------------------------------------------------------------------------

describe('regeneration', () => {
  it('preserves out/grades.jsonl byte-for-byte and leaves existing viewer assets untouched', () => {
    const study = makeStudy();
    writeObjectFor(study, 'k1');
    writeManifest(study, RUN_ID, [{ requestKey: 'k1', outcome: 'ok' }]);

    const grades = path.join(study, 'out', 'grades.jsonl');
    const gradesBytes = Buffer.from(
      '{"v":1,"requestKey":"k1","verdict":"keep","gradedAt":"2026-08-16T00:00:00.000Z"}\n' +
        'a torn line the lenient read skips\n',
      'utf8',
    );
    writeFileSync(grades, gradesBytes);

    emitSheet({ studyDir: study, runId: RUN_ID, warn: silently });
    emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently });

    const runDir = path.join(study, 'out', RUN_ID);
    const edited = '// a maintainer’s local edit, mid-grading-session\n';
    writeFileSync(path.join(runDir, SHEET_FILES.viewer), edited, 'utf8');
    writeFileSync(path.join(runDir, SHEET_FILES.page), '<!-- hand-edited -->\n', 'utf8');
    writeFileSync(path.join(runDir, SHEET_FILES.blindPage), '<!-- hand-edited blind -->\n', 'utf8');

    const second = emitSheet({ studyDir: study, runId: RUN_ID, warn: silently });
    emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently });

    expect(readFileSync(grades)).toEqual(gradesBytes);
    expect(readFileSync(path.join(runDir, SHEET_FILES.viewer), 'utf8')).toBe(edited);
    expect(readFileSync(path.join(runDir, SHEET_FILES.page), 'utf8')).toBe('<!-- hand-edited -->\n');
    expect(readFileSync(path.join(runDir, SHEET_FILES.blindPage), 'utf8')).toBe(
      '<!-- hand-edited blind -->\n',
    );
    expect(second.written.map((file) => path.basename(file))).toEqual([SHEET_FILES.manifest]);
    expect(second.preserved.map((file) => path.basename(file)).sort()).toEqual(
      [SHEET_FILES.page, SHEET_FILES.viewer].sort(),
    );
  });

  it('rewrites the manifest on every invocation', () => {
    const study = makeStudy();
    writeManifest(study, RUN_ID, [{ requestKey: 'k1', outcome: 'ok' }]);
    emitSheet({ studyDir: study, runId: RUN_ID, warn: silently });

    writeManifest(study, RUN_ID, [
      { requestKey: 'k1', outcome: 'ok' },
      { requestKey: 'k2', file: 'out/objects/k2.png', outcome: 'ok' },
    ]);
    emitSheet({ studyDir: study, runId: RUN_ID, warn: silently });

    expect(readJson<SheetManifest>(study, RUN_ID, SHEET_FILES.manifest).items).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// The assets, and the emitter's copying behaviour
// ---------------------------------------------------------------------------

/**
 * Copies the package into a temporary directory and runs its **own**
 * `pnpm run build` there; returns the copied root, whose `dist/` the caller
 * asserts over and then removes.
 *
 * `node_modules` is symlinked rather than copied — the copy compiles with the
 * very toolchain and `@galanov-and-co/config-typescript` base config the
 * package installs, and nothing here installs anything or reaches a network.
 * `verify-deps-before-run` is off for exactly that reason: outside the
 * workspace pnpm would otherwise try to reconcile the copy's dependencies
 * against a lockfile it has no business reading, which is an install, not a
 * build. `dist/` is excluded from the copy so the build starts from nothing.
 */
function buildPackageCopy(pkg: string): string {
  const copy = mkdtempSync(path.join(tmpdir(), 'media-lab-build-'));
  const excluded = new Set([path.join(pkg, 'node_modules'), path.join(pkg, 'dist')]);

  cpSync(pkg, copy, { recursive: true, filter: (source) => !excluded.has(source) });
  symlinkSync(path.join(pkg, 'node_modules'), path.join(copy, 'node_modules'), 'dir');
  execFileSync('pnpm', ['--config.verify-deps-before-run=false', 'run', 'build'], {
    cwd: copy,
    stdio: 'pipe',
  });

  return copy;
}

describe('the viewer assets', () => {
  it('copies whatever src/viewer holds, byte for byte, for viewer.js', () => {
    const study = makeStudy();
    writeManifest(study, RUN_ID, [{ requestKey: 'k1', outcome: 'ok' }]);

    emitSheet({ studyDir: study, runId: RUN_ID, warn: silently });

    // The *content* is a parallel unit's; what is asserted here is that the
    // emitter copies it unchanged rather than generating anything of its own.
    const source = path.resolve(import.meta.dirname, '..', 'src', 'viewer', SHEET_FILES.viewer);
    expect(readFileSync(path.join(study, 'out', RUN_ID, SHEET_FILES.viewer), 'utf8')).toBe(
      readFileSync(source, 'utf8'),
    );
  });

  it('emits viewer.js in blind mode too — one viewer serves both pages', () => {
    const study = makeStudy();
    writeManifest(study, RUN_ID, [{ requestKey: 'k1', outcome: 'ok' }]);

    emitSheet({ studyDir: study, runId: RUN_ID, blind: true, warn: silently });

    expect(existsSync(path.join(study, 'out', RUN_ID, SHEET_FILES.viewer))).toBe(true);
    expect(existsSync(path.join(study, 'out', RUN_ID, SHEET_FILES.page))).toBe(false);
    expect(existsSync(path.join(study, 'out', RUN_ID, SHEET_FILES.manifest))).toBe(false);
  });

  /**
   * Step 4.4 — `tsc` copies neither `.html` nor non-compiled `.js`, and
   * `files: ["dist","README.md"]` means the CLI would otherwise ship with no
   * viewer to emit: silent, and only discovered after install.
   *
   * The build runs over a **copy** of the package rather than in place. The
   * package's `prebuild` is `rm -rf dist`, so building in place deletes the
   * shared `dist/` out from under whichever parallel vitest worker is reading
   * it — `tests/index.unit.test.ts` imports `dist/{index,fal,run,cli}.js` in
   * child processes, and lost that race about one run in two. Isolating the
   * build is what removes the shared mutable state; serialising the two files
   * would only postpone it until the next test that reads `dist/`.
   *
   * The copy carries the real `package.json`, `tsconfig.json` and `src/`, and
   * the real `pnpm run build` is what runs in it — so `prebuild`, `tsc` and
   * `postbuild` are all still under test, from a genuinely clean tree.
   */
  it('are present under dist/ after pnpm build', () => {
    const pkg = path.resolve(import.meta.dirname, '..');
    const built = buildPackageCopy(pkg);

    try {
      for (const name of [SHEET_FILES.page, SHEET_FILES.viewer]) {
        expect(existsSync(path.join(built, 'dist', 'viewer', name))).toBe(true);
      }
      expect(existsSync(path.join(built, 'dist', 'viewer', 'viewer'))).toBe(false);
    } finally {
      rmSync(built, { recursive: true, force: true });
    }
  }, 120_000);
});

// ---------------------------------------------------------------------------
// A runId that names no run
// ---------------------------------------------------------------------------

describe('an unknown runId', () => {
  it('refuses by name rather than creating a directory for a run that never happened', () => {
    const study = makeStudy();

    expect(() =>
      emitSheet({ studyDir: study, runId: '20200101-000000-aaaaaa', warn: silently }),
    ).toThrowError(UnknownRunError);
    expect(existsSync(path.join(study, 'out', '20200101-000000-aaaaaa'))).toBe(false);
  });

  /**
   * **`objects` is one tab-completion away from a runId in the same directory,
   * and it is not an ordinary miss.**
   *
   * `runOutDir` is `path.join(studyDir, 'out', runId)`, so `runId: 'objects'`
   * resolves onto the study's **object store** — which exists, so an
   * existence-only gate lets the emission through and writes `manifest.json`,
   * `sheet.html` and `viewer.js` into it. Contract §4's `.gitattributes` is
   * `out/objects/** filter=lfs`, and §4 states manifests, grades and the sheet
   * are text that must not be LFS-tracked, "excluded by construction: neither
   * pattern matches them". That guarantee becomes false the moment those three
   * text files land under `out/objects/`: Phase 5's `keep` commits them as LFS
   * objects, and a clone without `git lfs pull` gets pointer files where the
   * viewer should be.
   */
  it('refuses a runId that is not contract §3’s shape, before probing the filesystem', () => {
    const study = makeStudy();
    mkdirSync(path.join(study, 'out', 'objects'), { recursive: true });

    expect(() => emitSheet({ studyDir: study, runId: 'objects', warn: silently })).toThrowError(
      UnknownRunError,
    );
    for (const name of [SHEET_FILES.manifest, SHEET_FILES.page, SHEET_FILES.viewer]) {
      expect(existsSync(path.join(study, 'out', 'objects', name))).toBe(false);
    }
  });

  /**
   * …and the same gate is what keeps a traversal from escaping the study tree.
   *
   * The study is nested one level inside a temporary parent so the escape has a
   * private landing site: `<parent>/<study>/out/../..` is `<parent>`, which
   * nothing else in this suite writes to.
   */
  it('refuses a traversing runId rather than writing outside the study tree', () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'media-lab-outside-'));
    temporaries.push(outside);
    const study = path.join(outside, 'study');
    mkdirSync(study, { recursive: true });
    writeFileSync(path.join(study, 'run.config.ts'), 'export default {}\n', 'utf8');

    expect(() => emitSheet({ studyDir: study, runId: '../..', warn: silently })).toThrowError(
      UnknownRunError,
    );
    for (const name of [SHEET_FILES.manifest, SHEET_FILES.page, SHEET_FILES.viewer]) {
      expect(existsSync(path.join(outside, name))).toBe(false);
      expect(existsSync(path.join(study, 'out', name))).toBe(false);
    }
  });
});
