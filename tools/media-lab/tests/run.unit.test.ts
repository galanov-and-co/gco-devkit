import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Lets one test fail the Nth `appendManifestRecord` call with an I/O fault.
 *
 * `recordCellFailure` is reachable **only** through a write that fails, and no
 * record content can produce that any more: contract §2 caps `arm.id`,
 * `subject.id` and `endpoint` at 64 UTF-8 bytes, `output.ts` reduces
 * `prompt`/`params`/`referenceHashes`, and `run.ts` bounds every `error` string
 * at the source — so a record that cannot be written is now an *environment*
 * fault. `ENOSPC` arriving between two appends is the ordinary way it happens in
 * the field, so it is injected here rather than approximated.
 *
 * `failWith` covers the second flavour: `ManifestRecordTooLargeError`, which §6
 * calls the residual loud refusal that "should never fire". The runner must
 * treat it exactly like any other write fault — report it, never retry it with a
 * mangled record — and the only way to prove that now that the contract has made
 * it unreachable through content is to inject it.
 */
const writes = vi.hoisted(() => ({
  calls: 0,
  failOn: [] as number[],
  failWith: null as null | 'too-large',
}));

vi.mock('../src/output.js', async () => {
  const actual = await vi.importActual<typeof import('../src/output.js')>('../src/output.js');
  return {
    ...actual,
    appendManifestRecord: (options: Parameters<typeof actual.appendManifestRecord>[0]): void => {
      writes.calls += 1;
      if (writes.failOn.includes(writes.calls)) {
        throw writes.failWith === 'too-large'
          ? new actual.ManifestRecordTooLargeError('record over §6’s ceiling', 70_000)
          : new Error('ENOSPC: no space left on device, write');
      }
      actual.appendManifestRecord(options);
    },
  };
});

afterEach(() => {
  writes.calls = 0;
  writes.failOn = [];
  writes.failWith = null;
});

import { OBJECTS_DIR, TMP_DIR } from '../src/cache.js';
import type { ArmConfig, RunConfig, SubjectConfig } from '../src/config.js';
import { isMediaLabError } from '../src/errors.js';
import { deriveSeed } from '../src/key.js';
import { readManifest, runIdsInStudy } from '../src/output.js';
import type { ManifestRecord } from '../src/output.js';
import {
  CONCURRENCY,
  DEFAULT_MAX_CALLS,
  buildCrossProduct,
  createCallBudget,
  generateRunId,
  run,
} from '../src/run.js';
import type { RunOptions, RunSummary } from '../src/run.js';
import { RUN_ID_PATTERN } from '../src/types.js';
import type { Attempt, CallBudget, Provider, ProviderRequest } from '../src/types.js';

/**
 * Steps 3.1–3.6 — `runId`, the cross-product, its validation, `-n`/`+N`,
 * concurrency with the `CallBudget`, and `--dry-run`.
 *
 * **Nothing here touches a network or a real media file.** Phase 1 built the
 * `Provider` seam precisely so this phase needs neither: every provider below
 * is a fake constructed through that interface, and every PNG is assembled byte
 * by byte in this file, because CI checks out LFS pointers rather than content
 * (phase-3-runner.md's QA note).
 *
 * The fake provider is not a stub. It calls `budget.take()` before each
 * simulated attempt and returns `{ attempts: [] }` when the first take is
 * refused, exactly as contract §8 fixes the seam — which is what makes the
 * ceiling assertions below assertions about the real accounting rather than
 * about the fake's bookkeeping.
 */

// ---------------------------------------------------------------------------
// Fixtures — built byte by byte, never read from disk
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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

/** `length | type | data | crc`. The CRC is never verified by anything under test. */
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.byteLength);
  out.set(Uint8Array.from([...type].map((character) => character.charCodeAt(0))), 4);
  out.set(data, 8);
  return out;
}

/**
 * A PNG that is over contract §5's 1024-byte floor and carries a `tEXt` chunk
 * naming a model — so "the bytes handed to the cache writer are already
 * stripped" is observable in the stored file rather than only in a spy.
 */
function makePng(seed = 1, size = 4096): Uint8Array {
  const pixels = new Uint8Array(size);
  pixels.fill(seed % 251);
  return concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', new Uint8Array(13)),
    pngChunk('tEXt', Uint8Array.from([...'Software\0gpt-image-2'].map((c) => c.charCodeAt(0)))),
    pngChunk('IDAT', pixels),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

/**
 * A JPEG with a `COM` segment naming a generator, for the `jpg` descriptors.
 * The walk stops at `SOS`, so everything from there is scan data.
 */
function makeJpeg(seed = 1, size = 3072): Uint8Array {
  const jfif = Uint8Array.from([
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
    0x00, 0x00,
  ]);
  const comment = Uint8Array.from([
    // Length covers the two length bytes plus the eight comment bytes.
    0xff, 0xfe, 0x00, 0x0a, ...[...'seedream'].map((character) => character.charCodeAt(0)),
  ]);
  const scan = new Uint8Array(size);
  scan.fill(seed % 200);
  return concat([
    Uint8Array.from([0xff, 0xd8]),
    jfif,
    comment,
    Uint8Array.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]),
    scan,
    Uint8Array.from([0xff, 0xd9]),
  ]);
}

/** Bytes that open with the PNG signature but are not a walkable PNG (contract §10). */
function makeUnwalkablePng(): Uint8Array {
  return concat([PNG_SIGNATURE, pngChunk('IHDR', new Uint8Array(13)), new Uint8Array(2048)]);
}

// ---------------------------------------------------------------------------
// A study on disk
// ---------------------------------------------------------------------------

const studies: string[] = [];

afterEach(() => {
  while (studies.length > 0) {
    const dir = studies.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function makeStudy(referenceFiles: readonly string[] = ['in/a.png']): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'media-lab-run-'));
  studies.push(dir);
  writeFileSync(path.join(dir, 'run.config.ts'), 'export default {}\n', 'utf8');
  for (const [index, file] of referenceFiles.entries()) {
    const absolute = path.join(dir, file);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, makePng(index + 7));
  }
  return dir;
}

function objectsIn(studyDir: string): string[] {
  const dir = path.join(studyDir, ...OBJECTS_DIR);
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

function recordsIn(studyDir: string, runId?: string): ManifestRecord[] {
  const records = readManifest(studyDir, runId, { warn: () => undefined });
  assertSixInvariants(records);
  return records;
}

/**
 * Contract §6's manifest invariants, asserted on **every** manifest this
 * suite reads rather than only where a test is looking for them:
 *
 * - *"`error` is `null` on every `ok` and every `cached` row, without
 *   exception"*. Failure is still decided by `outcome`: a
 *   `refusalExhausted` skip is a genuine failure with `error: null`.
 * - *"only `prompt`, `params` and `referenceHashes` are dropped"*, and **the
 *   droppable list is exhaustive** — so `reducedFields` may never name anything
 *   else, `error` included.
 *
 * Asserting them centrally is what stops a future branch reintroducing an
 * annotated `ok` row in a path no individual test happens to cover.
 */
function assertSixInvariants(records: readonly ManifestRecord[]): void {
  for (const record of records) {
    if (record.outcome === 'ok' || record.outcome === 'cached') {
      expect(record['error']).toBeNull();
    }
    for (const field of (record['reducedFields'] as string[] | undefined) ?? []) {
      expect(['prompt', 'params', 'referenceHashes']).toContain(field);
    }
  }
}

// ---------------------------------------------------------------------------
// Configs
// ---------------------------------------------------------------------------

const KNOWN_ENDPOINT = 'fal-ai/flux-2/flash/edit';

interface ConfigShape {
  arms?: readonly ArmConfig[];
  subjects?: readonly SubjectConfig[];
  replicates?: number;
  prompt?: RunConfig['prompt'];
}

function makeConfig(overrides: ConfigShape = {}): RunConfig {
  return {
    arms: overrides.arms ?? [{ id: 'A', endpoint: KNOWN_ENDPOINT }],
    subjects: overrides.subjects ?? [
      { id: 'S1', references: [{ file: 'in/a.png', role: 'photo', order: 1 }] },
    ],
    prompt: overrides.prompt ?? ((subject, arm): string => `${subject.id}/${arm.id}`),
    replicates: overrides.replicates ?? 1,
  };
}

// ---------------------------------------------------------------------------
// The fake provider (contract §8's seam, faked in full)
// ---------------------------------------------------------------------------

interface FakeProvider {
  provider: Provider;
  /** Every `budget.take()` the provider made, in order. */
  takes: boolean[];
  /** Every filename handed to `upload()`. */
  uploads: string[];
  /** Every `submit()` the runner issued. */
  submits: ProviderRequest[];
}

interface FakeOptions {
  /** The attempt outcomes one cell will produce, in order. Defaults to a single `ok`. */
  plan?: (req: ProviderRequest, index: number) => readonly Attempt['outcome'][];
  /** The bytes an `ok` attempt returns. Defaults to a fresh PNG carrying a `tEXt` chunk. */
  bytes?: (req: ProviderRequest) => Uint8Array;
  /**
   * Contract §8's `accepted` — did fal take the request into the queue and
   * therefore bill it? Defaults to `outcome === 'ok'`, i.e. every failure is a
   * submit-time one that was never accepted, which is what makes the default
   * refusal ladder reach `isRefusalExhausted`'s ceiling (R-G7).
   */
  accepted?: (outcome: Attempt['outcome'], index: number) => boolean;
  /**
   * The `x-fal-billable-units` header value per attempt. Defaults to `2` on an
   * `ok` and `null` otherwise — the shape that exercises R-M1's "null unless
   * `billableUnits` is present".
   */
  billableUnits?: (outcome: Attempt['outcome'], index: number) => number | null;
}

function createFakeProvider(options: FakeOptions = {}): FakeProvider {
  const takes: boolean[] = [];
  const uploads: string[] = [];
  const submits: ProviderRequest[] = [];

  const provider: Provider = {
    upload: (_bytes: Uint8Array, filename: string): Promise<string> => {
      uploads.push(filename);
      return Promise.resolve(`https://fake.invalid/${String(uploads.length)}/${filename}`);
    },
    submit: (req: ProviderRequest, budget: CallBudget): Promise<{ attempts: Attempt[] }> => {
      const index = submits.length;
      submits.push(req);
      const planned = options.plan?.(req, index) ?? (['ok'] as const);

      const attempts: Attempt[] = [];
      for (const outcome of planned) {
        // Contract §8: the provider spends the budget, once per generation
        // request including retries, and makes no call when the take is refused.
        const taken = budget.take();
        takes.push(taken);
        if (!taken) break;
        attempts.push({
          outcome,
          accepted: options.accepted?.(outcome, index) ?? outcome === 'ok',
          bytes:
            outcome === 'ok'
              ? (options.bytes?.(req) ??
                (req.descriptor.outputExt === 'jpg' ? makeJpeg(index + 1) : makePng(index + 1)))
              : null,
          billableUnits: options.billableUnits?.(outcome, index) ?? (outcome === 'ok' ? 2 : null),
          ms: 5,
          error: outcome === 'ok' ? null : `fake ${outcome}`,
        });
      }
      return Promise.resolve({ attempts });
    },
  };

  return { provider, takes, uploads, submits };
}

// ---------------------------------------------------------------------------
// Invoking the runner
// ---------------------------------------------------------------------------

interface Invocation {
  summary: RunSummary;
  lines: string[];
}

async function invoke(
  studyDir: string,
  config: RunConfig,
  provider: Provider,
  overrides: Partial<RunOptions> = {},
): Promise<Invocation> {
  const lines: string[] = [];
  const record = (message: string): void => {
    lines.push(message);
  };

  const summary = await run({
    studyDir,
    provider,
    importModule: () => Promise.resolve({ default: config }),
    logger: { log: record, warn: record, error: record },
    ...overrides,
  });

  return { summary, lines };
}

function printed(lines: readonly string[], fragment: string): boolean {
  return lines.some((line) => line.includes(fragment));
}

// ---------------------------------------------------------------------------
// 3.1 — runId
// ---------------------------------------------------------------------------

describe('generateRunId', () => {
  it('matches contract §3 and is UTC', () => {
    const id = generateRunId(() => new Date(Date.UTC(2026, 7, 15, 14, 22, 33)));
    expect(id).toMatch(RUN_ID_PATTERN);
    expect(id.startsWith('20260815-142233-')).toBe(true);
  });

  it('differs for two runs in the same second', () => {
    const clock = (): Date => new Date(Date.UTC(2026, 7, 15, 14, 22, 33));
    const ids = new Set(Array.from({ length: 64 }, () => generateRunId(clock)));
    expect(ids.size).toBe(64);
  });

  it('carries nothing configuration-derived — only a timestamp and random hex', () => {
    const id = generateRunId(() => new Date(Date.UTC(2026, 0, 2, 3, 4, 5)));
    expect(id.slice(0, 15)).toBe('20260102-030405');
  });

  /**
   * §3's shape has two sides, and until this pass each had its own copy of the
   * regex: `run.ts` generated the id, `output.ts` decided which entries under
   * `out/` are runs. They agreed, but nothing asserted that they did — and a
   * drift would be silent in the worst direction, the writer creating a run
   * directory the reader declines to list, so the whole run's manifest vanishes
   * from `readManifest`, `log`, `sheet` and §11's `Run:` trailers with no error
   * anywhere.
   *
   * The declaration is now single (`RUN_ID_PATTERN` in `types.ts`); this asserts
   * the property that made it worth consolidating, over a real id from the real
   * generator rather than a literal, so a change to either side fails here.
   */
  it('produces an id the manifest reader lists as a run directory', () => {
    const studyDir = makeStudy();
    const ids = Array.from({ length: 32 }, () => generateRunId());
    for (const id of ids) mkdirSync(path.join(studyDir, 'out', id), { recursive: true });

    expect(runIdsInStudy(studyDir)).toStrictEqual([...ids].sort());
  });
});

// ---------------------------------------------------------------------------
// 3.5 — the budget
// ---------------------------------------------------------------------------

describe('createCallBudget', () => {
  it('reports the remainder without consuming it', () => {
    const budget = createCallBudget(2);
    expect(budget.remaining()).toBe(2);
    expect(budget.remaining()).toBe(2);
    expect(budget.take()).toBe(true);
    expect(budget.remaining()).toBe(1);
  });

  it('refuses every take past the ceiling and never goes negative', () => {
    const budget = createCallBudget(1);
    expect(budget.take()).toBe(true);
    expect(budget.take()).toBe(false);
    expect(budget.take()).toBe(false);
    expect(budget.remaining()).toBe(0);
  });

  it('defaults are contract §1’s', () => {
    expect(DEFAULT_MAX_CALLS).toBe(24);
    expect(CONCURRENCY).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// 3.2 — the cross-product
// ---------------------------------------------------------------------------

describe('buildCrossProduct', () => {
  it('iterates subject → replicate → arm, with arms innermost', () => {
    const pairs = [
      { subjectIndex: 0, armIndex: 0, replicates: [0, 1] },
      { subjectIndex: 0, armIndex: 1, replicates: [0, 1] },
      { subjectIndex: 1, armIndex: 0, replicates: [0, 1] },
      { subjectIndex: 1, armIndex: 1, replicates: [0, 1] },
    ];

    expect(
      buildCrossProduct(pairs).map(
        (slot) => `${String(slot.pair.subjectIndex)}-${String(slot.replicate)}-${String(slot.pair.armIndex)}`,
      ),
    ).toEqual([
      '0-0-0',
      '0-0-1',
      '0-1-0',
      '0-1-1',
      '1-0-0',
      '1-0-1',
      '1-1-0',
      '1-1-1',
    ]);
  });

  it('emits only the replicate indices a pair carries, so +N can differ per cell', () => {
    const pairs = [
      { subjectIndex: 0, armIndex: 0, replicates: [2] },
      { subjectIndex: 0, armIndex: 1, replicates: [0, 2] },
    ];

    expect(buildCrossProduct(pairs).map((slot) => [slot.replicate, slot.pair.armIndex])).toEqual([
      [0, 1],
      [2, 0],
      [2, 1],
    ]);
  });
});

// ---------------------------------------------------------------------------
// 3.3 — validation over the whole cross-product, before any call
// ---------------------------------------------------------------------------

describe('validation before any call', () => {
  it('fails E_KEY_COLLISION for two arms differing only by label, before any call', async () => {
    const studyDir = makeStudy();
    const fake = createFakeProvider();
    const config = makeConfig({
      arms: [
        { id: 'A', endpoint: KNOWN_ENDPOINT },
        { id: 'B', endpoint: KNOWN_ENDPOINT },
      ],
      prompt: (): string => 'identical',
    });

    const error = await invoke(studyDir, config, fake.provider).catch((cause: unknown) => cause);
    expect(isMediaLabError(error)).toBe(true);
    if (isMediaLabError(error)) {
      expect(error.code).toBe('E_KEY_COLLISION');
      expect(error.message).toContain("'A'");
      expect(error.message).toContain("'B'");
    }
    expect(fake.submits).toHaveLength(0);
    expect(fake.uploads).toHaveLength(0);
  });

  it('aborts on an unusable arm before any call, and --arm is how you exclude it', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({
      arms: [
        { id: 'good', endpoint: KNOWN_ENDPOINT },
        { id: 'unusable', endpoint: 'fal-ai/flux-2-max/edit' },
      ],
    });

    const aborted = createFakeProvider();
    const error = await invoke(studyDir, config, aborted.provider).catch((cause: unknown) => cause);
    expect(isMediaLabError(error)).toBe(true);
    if (isMediaLabError(error)) expect(error.code).toBe('E_CAP_UNKNOWN');
    expect(aborted.submits).toHaveLength(0);
    expect(aborted.uploads).toHaveLength(0);

    const filtered = createFakeProvider();
    const { summary } = await invoke(studyDir, config, filtered.provider, { arms: ['good'] });
    expect(summary.generated).toBe(1);
    expect(filtered.submits).toHaveLength(1);
  });

  it('rejects an unknown --arm id as a usage error, before the cross-product is built', async () => {
    const studyDir = makeStudy();
    const fake = createFakeProvider();

    const error = await invoke(studyDir, makeConfig(), fake.provider, {
      arms: ['nope'],
    }).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(Error);
    expect((error as { exitCode?: number }).exitCode).toBe(2);
    expect(fake.submits).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 3.4 — `-n` and `+N`
// ---------------------------------------------------------------------------

describe('-n and +N', () => {
  it('-n 4 twice makes four calls and then zero', async () => {
    const studyDir = makeStudy();

    const first = createFakeProvider();
    const one = await invoke(studyDir, makeConfig(), first.provider, { replicates: 4 });
    expect(first.submits).toHaveLength(4);
    expect(one.summary.generated).toBe(4);
    expect(objectsIn(studyDir)).toHaveLength(4);

    const second = createFakeProvider();
    const two = await invoke(studyDir, makeConfig(), second.provider, { replicates: 4 });
    expect(second.submits).toHaveLength(0);
    expect(second.uploads).toHaveLength(0);
    expect(two.summary.cached).toBe(4);
    expect(printed(two.lines, '4 present, 0 to generate')).toBe(true);
    expect(printed(two.lines, 'use +N for more')).toBe(true);
  });

  it('+2 adds exactly two calls per cell', async () => {
    const studyDir = makeStudy();

    const first = createFakeProvider();
    await invoke(studyDir, makeConfig({ replicates: 2 }), first.provider);
    expect(first.submits).toHaveLength(2);

    const second = createFakeProvider();
    const { summary } = await invoke(studyDir, makeConfig({ replicates: 2 }), second.provider, {
      addReplicates: 2,
    });
    expect(second.submits).toHaveLength(2);
    expect(summary.generated).toBe(2);
    expect(objectsIn(studyDir)).toHaveLength(4);
  });

  it('a deleted object is regenerated and paid for again', async () => {
    const studyDir = makeStudy();

    const first = createFakeProvider();
    await invoke(studyDir, makeConfig({ replicates: 2 }), first.provider);
    const [victim] = objectsIn(studyDir);
    rmSync(path.join(studyDir, ...OBJECTS_DIR, victim ?? ''));

    const second = createFakeProvider();
    const { summary } = await invoke(studyDir, makeConfig({ replicates: 2 }), second.provider);
    expect(second.submits).toHaveLength(1);
    expect(summary.generated).toBe(1);
    expect(summary.cached).toBe(1);
    expect(objectsIn(studyDir)).toHaveLength(2);
  });

  it('+N extends from one global frontier, so a hole in one arm does not shift the other (R-G12)', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({
      arms: [
        { id: 'A', endpoint: KNOWN_ENDPOINT },
        { id: 'B', endpoint: KNOWN_ENDPOINT, params: { guidance: 2 } },
      ],
      replicates: 2,
    });

    const first = createFakeProvider();
    await invoke(studyDir, config, first.provider);
    expect(first.submits).toHaveLength(4);

    // Punch a hole: delete arm A's replicate 0. A per-cell probe would restart
    // A at 0 and B at 2, putting two arms of one subject on **different**
    // replicate indices — which breaks the matched-pairs guarantee and Phase
    // 4's row-and-column layout. The global frontier is 2 for both.
    const holed = recordsIn(studyDir).find((row) => row.armId === 'A' && row.replicate === 0);
    expect(holed).toBeDefined();
    rmSync(path.join(studyDir, holed?.file ?? ''));

    const second = createFakeProvider();
    const { summary } = await invoke(studyDir, config, second.provider, { addReplicates: 1 });

    // §1: "`+N` costs N calls per cell" — two cells, one new replicate each.
    // Never three, which is what a backfill of the hole would have cost.
    expect(second.submits).toHaveLength(2);
    expect(summary.generated).toBe(2);

    const added = recordsIn(studyDir, summary.runId ?? '');
    expect(added.map((row) => row.replicate).sort()).toEqual([2, 2]);
    expect(added.map((row) => row.armId).sort()).toEqual(['A', 'B']);
    // The hole is still a hole: `+N` does not backfill, `-n` refills.
    expect(objectsIn(studyDir)).toHaveLength(5);
  });

  it('bounds the +N probe at config.replicates + N, exactly as §1 states it', async () => {
    const studyDir = makeStudy();

    // Six replicates on disk, 0–5.
    const first = createFakeProvider();
    await invoke(studyDir, makeConfig({ replicates: 6 }), first.provider);
    expect(first.submits).toHaveLength(6);

    // The config is then edited down to 2 — the ordinary loop, since
    // `run.config.ts` is "the only file edited between runs" (§2). §1's bound is
    // `config.replicates + N` = 3, so the probe sees 0–2 present, stops there,
    // and the frontier is 3. It is a *bound*, not a search for the highest index
    // on disk, and this asserts the difference: an unbounded probe would find 6.
    const second = createFakeProvider();
    const { summary } = await invoke(studyDir, makeConfig({ replicates: 2 }), second.provider, {
      addReplicates: 1,
    });

    expect(recordsIn(studyDir, summary.runId ?? '').map((row) => row.replicate)).toEqual([3]);
    // Replicate 3 is already on disk from the first run, so the bound costs
    // nothing here — one `cached` row, no call, and no new object.
    expect(second.submits).toHaveLength(0);
    expect(summary.cached).toBe(1);
    expect(objectsIn(studyDir)).toHaveLength(6);

    // §1 (amended 2026-08-16) makes `-n N` and `+N` together a **usage error,
    // exit 2**, refused by `cli.ts`: "one is a target and the other a delta …
    // letting one silently win is precisely the class of ambiguity this document
    // exists to remove". The runner therefore has no behaviour to assert for the
    // pair, and the frontier no longer depends on which of the two it reads.
  });

  it('+N does not backfill a hole at 0 while 1–3 are present (R-G12)', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({ replicates: 4 });

    const first = createFakeProvider();
    const one = await invoke(studyDir, config, first.provider);
    expect(first.submits).toHaveLength(4);

    const zero = recordsIn(studyDir, one.summary.runId ?? '').find((row) => row.replicate === 0);
    expect(zero).toBeDefined();
    rmSync(path.join(studyDir, zero?.file ?? ''));

    // The frontier is **one past the highest index present for any cell** — 4 —
    // not "the first absent index", which would be 0 and would refill the hole
    // the next clause of §1 promises to leave alone.
    const second = createFakeProvider();
    const { summary } = await invoke(studyDir, config, second.provider, { addReplicates: 2 });

    expect(second.submits).toHaveLength(2);
    const added = recordsIn(studyDir, summary.runId ?? '');
    expect(added.map((row) => row.replicate).sort()).toEqual([4, 5]);
    // Replicate 0 is still absent: three originals plus the two new ones.
    expect(objectsIn(studyDir)).toHaveLength(5);

    // And `-n` is the command that refills it, exactly as §1 assigns.
    const third = createFakeProvider();
    await invoke(studyDir, config, third.provider, { replicates: 4 });
    expect(third.submits).toHaveLength(1);
    expect(objectsIn(studyDir)).toHaveLength(6);
  });
});

// ---------------------------------------------------------------------------
// The second identical run — contract §6's `cached` rows, and G1
// ---------------------------------------------------------------------------

describe('a second identical run', () => {
  it('makes zero calls, writes no new object, and records one cached row per cell', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({ replicates: 3 });

    const first = createFakeProvider();
    const one = await invoke(studyDir, config, first.provider);
    const objects = objectsIn(studyDir);

    const second = createFakeProvider();
    const two = await invoke(studyDir, config, second.provider);

    expect(second.submits).toHaveLength(0);
    expect(objectsIn(studyDir)).toEqual(objects);
    expect(two.summary.runId).not.toBeNull();
    expect(two.summary.runId).not.toBe(one.summary.runId);

    const rows = recordsIn(studyDir, two.summary.runId ?? '');
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.outcome).toBe('cached');
      expect(row.attempts).toBe(0);
      expect(row.billableUnits).toBeNull();
      expect(row.costUsd).toBeNull();
      // §6 (amended 2026-08-16) fixes the synthetic row's three remaining
      // fields: "A `cached` row and a `refusalExhausted` skip row each carry
      // `accepted: false`, `ms: 0` and `error: null`". `ms: 0` is honest rather
      // than absent — a cache hit's real cost is a disk read, and recording it
      // puts noise in a field whose purpose is comparing generation latency, so
      // the predicate-probe time this used to record is now ruled out.
      expect(row.ms).toBe(0);
      expect(row['accepted']).toBe(false);
      expect(row['error']).toBeNull();
      expect(row.refusalExhausted).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// 3.6 — `--dry-run`
// ---------------------------------------------------------------------------

describe('--dry-run', () => {
  it('prints every resolved request with its cache status, spends nothing and allocates no runId', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({ replicates: 2 });

    const fake = createFakeProvider();
    const { summary, lines } = await invoke(studyDir, config, fake.provider, { dryRun: true });

    expect(fake.submits).toHaveLength(0);
    expect(fake.uploads).toHaveLength(0);
    expect(fake.takes).toHaveLength(0);
    expect(summary.runId).toBeNull();
    expect(summary.dryRun).toBe(true);
    expect(objectsIn(studyDir)).toHaveLength(0);
    expect(recordsIn(studyDir)).toHaveLength(0);

    const cellLines = lines.filter((line) => line.includes('miss'));
    expect(cellLines).toHaveLength(2);
    expect(printed(lines, KNOWN_ENDPOINT)).toBe(true);
    expect(printed(lines, 'photo')).toBe(true);
  });

  it('reports a hit for a cell already in the store', async () => {
    const studyDir = makeStudy();
    const config = makeConfig();

    const first = createFakeProvider();
    await invoke(studyDir, config, first.provider);

    const fake = createFakeProvider();
    const { lines } = await invoke(studyDir, config, fake.provider, { dryRun: true });
    expect(printed(lines, 'hit')).toBe(true);
    expect(fake.submits).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 3.5 — `--max-calls`, concurrency, uploads and the cache-first rule
// ---------------------------------------------------------------------------

describe('--max-calls', () => {
  it('preserves the subject → replicate → arm prefix when an earlier upload resolves last', async () => {
    const files = ['in/f1.png', 'in/f2.png', 'in/f3.png', 'in/f4.png'];
    const studyDir = makeStudy(files);
    const config = makeConfig({
      subjects: files.map((file, index) => ({
        id: `S${String(index + 1)}`,
        references: [{ file, role: 'photo' as const, order: 1 }],
      })),
    });
    let releaseFirst: (() => void) | undefined;
    const firstUpload = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const submitted: string[] = [];
    const provider: Provider = {
      upload: async (_bytes, filename) => {
        if (filename === 'f1.png') await firstUpload;
        return `https://fake.invalid/${filename}`;
      },
      submit: async (req, budget) => {
        submitted.push(req.prompt.split('/')[0] ?? '');
        if (!budget.take()) return { attempts: [] };
        return {
          attempts: [{
            outcome: 'ok', accepted: true, bytes: makePng(), billableUnits: 2,
            ms: 1, error: null,
          }],
        };
      },
    };

    const invocation = invoke(studyDir, config, provider, { maxCalls: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseFirst?.();
    const { summary } = await invocation;

    expect(submitted[0]).toBe('S1');
    const rows = recordsIn(studyDir, summary.runId ?? '').filter((row) => row.outcome === 'ok');
    expect(rows.map((row) => row.subjectId)).toEqual(['S1']);
    expect(summary.remaining).toBe(3);
  });

  it('counts retries, lets in-flight calls complete, and exits 0 with the remainder printed', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({ replicates: 6 });
    // Two attempts per cell — an error then an ok — so each cell costs two.
    const fake = createFakeProvider({ plan: () => ['error', 'ok'] });

    const { summary, lines } = await invoke(studyDir, config, fake.provider, { maxCalls: 4 });

    expect(fake.takes.filter(Boolean)).toHaveLength(4);
    expect(summary.generated).toBe(2);
    expect(summary.remaining).toBe(4);
    expect(summary.truncated).toBe(true);
    // A truncation alone is exit 0; the failed attempts folded to `ok`.
    expect(summary.failed).toBe(0);
    expect(printed(lines, '4 request(s) not started')).toBe(true);

    const rows = recordsIn(studyDir, summary.runId ?? '');
    // Two cells × two attempts each, and nothing at all for the skipped cells.
    expect(rows).toHaveLength(4);
    expect(rows.filter((row) => row.outcome === 'ok')).toHaveLength(2);
    expect(rows.filter((row) => row.outcome === 'error')).toHaveLength(2);
  });

  it('skips a cell that meets an exhausted budget before its references are uploaded (the window is CONCURRENCY-wide; see finding G11)', async () => {
    // Six subjects, one reference each. Contract §8's pre-check is
    // *non-consuming*, so with concurrency 4 the first four cells are already
    // prepared when the ceiling of one is spent — but cells five and six meet a
    // `remaining()` of zero and are skipped before their references are ever
    // uploaded, which is the DoD line and the money it protects.
    const files = ['in/f1.png', 'in/f2.png', 'in/f3.png', 'in/f4.png', 'in/f5.png', 'in/f6.png'];
    const studyDir = makeStudy(files);
    const config = makeConfig({
      subjects: files.map((file, index) => ({
        id: `S${String(index + 1)}`,
        references: [{ file, role: 'photo' as const, order: 1 }],
      })),
    });

    const fake = createFakeProvider();
    const { summary } = await invoke(studyDir, config, fake.provider, { maxCalls: 1 });

    expect(fake.uploads).not.toContain('f5.png');
    expect(fake.uploads).not.toContain('f6.png');
    expect(fake.uploads.length).toBeLessThanOrEqual(CONCURRENCY);
    expect(summary.generated).toBe(1);
    expect(summary.remaining).toBe(5);
    expect(summary.truncated).toBe(true);
  });

  it('memoises an upload per (file, run) rather than per cell', async () => {
    const studyDir = makeStudy(['in/a.png', 'in/b.png']);
    const config = makeConfig({
      subjects: [
        {
          id: 'S1',
          references: [
            { file: 'in/a.png', role: 'photo', order: 1 },
            { file: 'in/b.png', role: 'plate', order: 2 },
          ],
        },
      ],
      replicates: 4,
    });

    const fake = createFakeProvider();
    await invoke(studyDir, config, fake.provider);

    expect(fake.submits).toHaveLength(4);
    expect(fake.uploads).toEqual(['a.png', 'b.png']);
  });

  it('records a cached row for a hit that sits after the exhaustion point', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({ replicates: 3 });

    // Generate replicate 2 alone, so the last cell of the next run is a hit.
    const seeding = createFakeProvider();
    await invoke(studyDir, makeConfig({ replicates: 3 }), seeding.provider, {
      maxCalls: 3,
    });
    const generated = objectsIn(studyDir);
    expect(generated).toHaveLength(3);
    // Delete the first two so only the third is a hit next time.
    rmSync(path.join(studyDir, ...OBJECTS_DIR, generated[0] ?? ''));
    rmSync(path.join(studyDir, ...OBJECTS_DIR, generated[1] ?? ''));

    const fake = createFakeProvider();
    const { summary } = await invoke(studyDir, config, fake.provider, { maxCalls: 1 });

    // One miss generated, one miss skipped by the budget, one hit still recorded.
    expect(summary.cached).toBe(1);
    const rows = recordsIn(studyDir, summary.runId ?? '');
    expect(rows.filter((row) => row.outcome === 'cached')).toHaveLength(1);
  });

  it('writes no manifest row for a key the budget refused, and never marks it refusalExhausted', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({ replicates: 2 });
    const fake = createFakeProvider();

    const { summary } = await invoke(studyDir, config, fake.provider, { maxCalls: 1 });

    const rows = recordsIn(studyDir, summary.runId ?? '');
    expect(rows).toHaveLength(1);
    expect(rows.every((row) => row.refusalExhausted === false)).toBe(true);
    // The refused key is counted exactly once in the remainder — the pre-check
    // is non-consuming, so it must not be counted again by the dispatch path.
    expect(summary.remaining).toBe(1);
    expect(fake.takes.filter(Boolean)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// G2 — the truncation property, asserted with three arms
// ---------------------------------------------------------------------------

describe('a ceiling-truncated run', () => {
  it('leaves every completed replicate whole, with only the landing replicate short', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({
      arms: [
        { id: 'A', endpoint: KNOWN_ENDPOINT },
        { id: 'B', endpoint: KNOWN_ENDPOINT, params: { guidance: 2 } },
        { id: 'C', endpoint: KNOWN_ENDPOINT, params: { guidance: 3 } },
      ],
      replicates: 3,
    });

    const fake = createFakeProvider();
    const { summary } = await invoke(studyDir, config, fake.provider, { maxCalls: 4 });

    const rows = recordsIn(studyDir, summary.runId ?? '').filter((row) => row.outcome === 'ok');
    const armsByReplicate = new Map<number, Set<string>>();
    for (const row of rows) {
      const set = armsByReplicate.get(row.replicate) ?? new Set<string>();
      set.add(row.armId);
      armsByReplicate.set(row.replicate, set);
    }

    const incomplete = [...armsByReplicate.entries()].filter(([, set]) => set.size < 3);
    expect(incomplete).toHaveLength(1);
    expect([...armsByReplicate.keys()].sort()).toEqual([0, 1]);
    expect(armsByReplicate.get(0)?.size).toBe(3);

    // And a re-run records `cached` rows for exactly the cells that landed.
    const second = createFakeProvider();
    const two = await invoke(studyDir, config, second.provider, { maxCalls: 0 });
    const cached = recordsIn(studyDir, two.summary.runId ?? '').filter(
      (row) => row.outcome === 'cached',
    );
    expect(cached).toHaveLength(4);
    expect(second.submits).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// refusalExhausted
// ---------------------------------------------------------------------------

describe('a refusalExhausted key', () => {
  it('is skipped on the next run, records its own refused row, and exits 1 (R-G4)', async () => {
    const studyDir = makeStudy();
    const config = makeConfig();
    const refusing = createFakeProvider({ plan: () => ['refused', 'refused', 'refused'] });

    const one = await invoke(studyDir, config, refusing.provider);
    const firstRows = recordsIn(studyDir, one.summary.runId ?? '');
    expect(firstRows).toHaveLength(3);
    expect(firstRows.at(-1)?.refusalExhausted).toBe(true);
    // R-G7 — the ceiling is reached by refusals fal never accepted, and every
    // attempt row carries the discriminator that made it decidable.
    expect(firstRows.map((row) => row['accepted'])).toEqual([false, false, false]);
    expect(one.summary.failed).toBe(1);

    const skipping = createFakeProvider();
    const two = await invoke(studyDir, config, skipping.provider);
    expect(skipping.submits).toHaveLength(0);
    expect(two.summary.skippedRefusalExhausted).toBe(1);

    // R-G4: the skip gets its **own** record — the row without which a study
    // every cell of which is permanently refusing writes an empty manifest,
    // renders an empty sheet, and exits 0.
    const skipRows = recordsIn(studyDir, two.summary.runId ?? '');
    expect(skipRows).toHaveLength(1);
    expect(skipRows[0]?.outcome).toBe('refused');
    expect(skipRows[0]?.attempts).toBe(0);
    expect(skipRows[0]?.refusalExhausted).toBe(true);
    expect(skipRows[0]?.costUsd).toBeNull();
    expect(skipRows[0]?.billableUnits).toBeNull();
    // Nothing was sent, so nothing was billed — §6's "unknown cost" must not
    // count it, and `output.ts` classifies on `accepted`. §6 (amended
    // 2026-08-16) fixes the same three synthetic fields it fixes on a `cached`
    // row, `error: null` included: the explanation belongs in the warning the
    // runner logs beside the row, not in a field a fold has to interpret.
    expect(skipRows[0]?.['accepted']).toBe(false);
    expect(skipRows[0]?.ms).toBe(0);
    expect(skipRows[0]?.['error']).toBeNull();
    expect(printed(two.lines, 'exhausted its refusal ceiling')).toBe(true);
    // "It is not a `cached` row and must not fold as one."
    expect(skipRows[0]?.outcome).not.toBe('cached');
    expect(two.summary.cached).toBe(0);
    // The consequence the ruling is for: the run folds to a failure and exits 1.
    expect(two.summary.failed).toBe(1);

    const retrying = createFakeProvider();
    const three = await invoke(studyDir, config, retrying.provider, { retryRefused: true });
    expect(retrying.submits).toHaveLength(1);
    expect(three.summary.generated).toBe(1);
    expect(three.summary.failed).toBe(0);
    // The in-run ladder decided this run, and it saw no refusal at all — so the
    // key that succeeded is not marked, whatever its cross-run history.
    expect(
      recordsIn(studyDir, three.summary.runId ?? '').every(
        (row) => row.refusalExhausted === false,
      ),
    ).toBe(true);
  });

  it('marks accepted post-submit refusals across runs, then skips without re-paying (§8)', async () => {
    const studyDir = makeStudy();
    const config = makeConfig();

    /**
     * The Provider seam deliberately carries outcome plus acceptance, not the
     * HTTP phase. `fal.unit.test.ts` proves the live result-fetch 422 produces
     * exactly this shape; terminal-status refusals produce it too. The submit
     * was accepted and billed, so §9 forbids re-submitting and the cell
     * terminates after exactly one attempt — `accepted: true`, one row per run.
     *
     * The in-run ladder (`fal.ts`'s `isRefusalExhausted`) counts only
     * `accepted: false` refusals, so it can **never** fire for this cell. Under
     * that count alone the key re-pays a real, billed generation every run,
     * forever. §8's cross-run marker is what closes it.
     */
    const acceptedRefusal = (): FakeProvider =>
      createFakeProvider({
        plan: () => ['refused'],
        accepted: () => true,
        billableUnits: () => 3,
      });

    const runs = [acceptedRefusal(), acceptedRefusal(), acceptedRefusal()];
    const summaries = [];
    for (const fake of runs) {
      summaries.push((await invoke(studyDir, config, fake.provider)).summary);
    }

    // Runs 1–3 each really attempt: one submit, one billed refusal row.
    for (const fake of runs) expect(fake.submits).toHaveLength(1);
    for (const summary of summaries) {
      expect(summary.failed).toBe(1);
      expect(summary.skippedRefusalExhausted).toBe(0);
    }

    expect(recordsIn(studyDir)).toHaveLength(3);
    // Read per run rather than from the cross-run list: three runs inside one
    // second share a `runId` timestamp and differ only in §3's random hex, so
    // "every run in `runId` order" is not chronological order here.
    const marks = summaries.map((summary) => {
      const rows = recordsIn(studyDir, summary.runId ?? '');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.outcome).toBe('refused');
      expect(rows[0]?.['accepted']).toBe(true);
      expect(rows[0]?.attempts).toBe(1);
      return rows[0]?.refusalExhausted;
    });
    // The in-run ladder saw one refusal per run and one is not three, so runs 1
    // and 2 mark nothing. The third run's cross-run total reaches the ceiling.
    expect(marks).toEqual([false, false, true]);

    // Run 4 skips it — the whole point. No submit, no spend, a skip row.
    const fourth = acceptedRefusal();
    const four = await invoke(studyDir, config, fourth.provider);
    expect(fourth.submits).toHaveLength(0);
    expect(four.summary.skippedRefusalExhausted).toBe(1);
    expect(four.summary.failed).toBe(1);
    const skipRow = recordsIn(studyDir, four.summary.runId ?? '')[0];
    expect(skipRow?.attempts).toBe(0);
    expect(skipRow?.refusalExhausted).toBe(true);
    expect(skipRow?.['accepted']).toBe(false);
    expect(skipRow?.billableUnits).toBeNull();

    // And `--retry-refused` still overrides, as §1 and §9 both require.
    const retrying = acceptedRefusal();
    const five = await invoke(studyDir, config, retrying.provider, { retryRefused: true });
    expect(retrying.submits).toHaveLength(1);
    expect(five.summary.skippedRefusalExhausted).toBe(0);
  });

  it('counts refusals across a success and skips after the third refusal across all runs', async () => {
    const studyDir = makeStudy();
    const config = makeConfig();
    const acceptedRefusal = (): FakeProvider =>
      createFakeProvider({
        plan: () => ['refused'],
        accepted: () => true,
        billableUnits: () => 3,
      });

    // Two refusals, then a success. Contract §8 says "across every run", so
    // the success must not erase either refusal from the cross-run total.
    for (let index = 0; index < 2; index += 1) {
      const fake = acceptedRefusal();
      await invoke(studyDir, config, fake.provider);
      expect(fake.submits).toHaveLength(1);
    }
    const successful = createFakeProvider();
    const success = await invoke(studyDir, config, successful.provider);
    expect(success.summary.generated).toBe(1);
    for (const object of objectsIn(studyDir)) {
      rmSync(path.join(studyDir, ...OBJECTS_DIR, object));
    }

    // The one refusal after deletion is the third total, despite the success.
    const third = acceptedRefusal();
    await invoke(studyDir, config, third.provider);
    expect(third.submits).toHaveLength(1);

    const fourth = acceptedRefusal();
    const result = await invoke(studyDir, config, fourth.provider);
    expect(fourth.submits).toHaveLength(0);
    expect(result.summary.skippedRefusalExhausted).toBe(1);
  });

  it('emits named manifest warnings while deciding refusal exhaustion', async () => {
    const studyDir = makeStudy();
    const runId = '20260102-030405-abcdef';
    const dir = path.join(studyDir, 'out', runId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'manifest.jsonl'),
      '{torn refusal row\n{"v":999,"requestKey":"legacy"}\n',
      'utf8',
    );

    const fake = createFakeProvider();
    const { lines } = await invoke(studyDir, makeConfig(), fake.provider);

    expect(printed(lines, 'W_TORN_LINE')).toBe(true);
    expect(printed(lines, 'W_UNKNOWN_VERSION')).toBe(true);
    expect(printed(lines, 'W_MISSING_FIELD')).toBe(true);
  });

  it('never lets the cross-run count skip a key the budget refused (§8)', async () => {
    const studyDir = makeStudy();
    const config = makeConfig();

    // §8: "`refusalExhausted` … is never [set] when `submit` returned early on
    // an exhausted budget, or the next run would skip a key that was never
    // really tried." The budget guard writes **no row**, so there is nothing for
    // the cross-run count to count — held by construction, asserted here across
    // four zero-budget runs, which under a count that included skipped cells
    // would have marked the key by the third.
    for (let index = 0; index < 4; index += 1) {
      const fake = createFakeProvider();
      const { summary } = await invoke(studyDir, config, fake.provider, { maxCalls: 0 });
      expect(fake.submits).toHaveLength(0);
      expect(summary.remaining).toBe(1);
      expect(summary.skippedRefusalExhausted).toBe(0);
      expect(recordsIn(studyDir)).toHaveLength(0);
    }

    // The key is still perfectly attemptable.
    const fake = createFakeProvider();
    const { summary } = await invoke(studyDir, config, fake.provider);
    expect(fake.submits).toHaveLength(1);
    expect(summary.generated).toBe(1);
  });

  it('counts one run’s refusals once, never into both counts (§8)', async () => {
    const studyDir = makeStudy();
    const config = makeConfig();

    // A single run that exhausts the in-run ladder: three `accepted: false`
    // refusals. The cross-run total for the run is 0 (prior) + 3 (this run), so
    // both counts reach the ceiling on the *same* last row — and the row is
    // marked exactly once, on the last attempt and nowhere else. Double-counting
    // this run's refusals into the prior total would mark row 2 as well.
    const refusing = createFakeProvider({ plan: () => ['refused', 'refused', 'refused'] });
    const { summary } = await invoke(studyDir, config, refusing.provider);

    const rows = recordsIn(studyDir, summary.runId ?? '');
    expect(rows.map((row) => row.refusalExhausted)).toEqual([false, false, true]);
    expect(rows.map((row) => row.attempts)).toEqual([1, 2, 3]);
    // Every cell counted once in the fold, however many attempt rows it left.
    expect(summary.failed).toBe(1);
  });

  it('makes a wholly-refusing study exit 1 on the second run rather than 0 (R-G4)', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({ replicates: 3 });
    const refusing = createFakeProvider({ plan: () => ['refused', 'refused', 'refused'] });

    await invoke(studyDir, config, refusing.provider);

    const skipping = createFakeProvider();
    const { summary } = await invoke(studyDir, config, skipping.provider);

    expect(skipping.submits).toHaveLength(0);
    expect(summary.skippedRefusalExhausted).toBe(3);
    // Every cell skipped, every cell recorded, and the run is a failure — the
    // exact "empty manifest, empty sheet, exit 0" defect R-G4 closes.
    expect(recordsIn(studyDir, summary.runId ?? '')).toHaveLength(3);
    expect(summary.failed).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Stripping, the write ordering, and the money paths
// ---------------------------------------------------------------------------

describe('the bytes reaching the object store', () => {
  it('are already stripped when the cache writer sees them', async () => {
    const studyDir = makeStudy();
    const raw = makePng(3);
    const fake = createFakeProvider({ bytes: () => raw });

    const { summary } = await invoke(studyDir, makeConfig(), fake.provider);
    const [stored] = objectsIn(studyDir);
    const bytes = readFileSync(path.join(studyDir, ...OBJECTS_DIR, stored ?? ''));

    expect(Buffer.from(raw).includes('tEXt')).toBe(true);
    expect(bytes.includes('tEXt')).toBe(false);
    expect(bytes.includes('IDAT')).toBe(true);
    expect(bytes.subarray(0, 8)).toEqual(Buffer.from(PNG_SIGNATURE));
    expect(summary.generated).toBe(1);
  });

  it('discards the unstripped bytes on a strip failure, retaining them nowhere under out/ (R-M5)', async () => {
    const studyDir = makeStudy();
    const marker = 'PROVIDER-MODEL-NAME';
    const unstripped = concat([makeUnwalkablePng(), Buffer.from(marker, 'utf8')]);
    const fake = createFakeProvider({ bytes: () => unstripped });

    const { summary } = await invoke(studyDir, makeConfig(), fake.provider);

    const rows = recordsIn(studyDir, summary.runId ?? '');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outcome).toBe('error');
    expect(String(rows[0]?.['error'])).toContain('already billed');
    // The billed units survive the reclassification — the call was paid for.
    expect(rows[0]?.billableUnits).toBe(2);
    expect(summary.failed).toBe(1);

    // §6 (R-M5): the unstripped provider bytes are **not** retained for
    // diagnosis, because anything under `out/` is inside the tree §4 hands to a
    // blind grader. No object, no quarantine directory, no surviving partial —
    // and the marker byte string appears in no file anywhere beneath `out/`.
    expect(objectsIn(studyDir)).toHaveLength(0);
    const out = path.join(studyDir, 'out');
    const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter((entry) =>
      entry.isFile(),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const entry of files) {
      const bytes = readFileSync(path.join(entry.parentPath, entry.name));
      expect(bytes.includes(marker)).toBe(false);
    }
  });

  it('keeps a mid-run I/O fault to its own cell and folds it to a failure, not to exit 3', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({ replicates: 3 });

    // Learn one cell's object name, then put a *directory* in its place so the
    // rename out of `out/.tmp/` fails for that cell and only that cell. This is
    // contract §1's "a mid-run I/O fault is not an exit-3 condition": it is the
    // cell's `error` outcome, reaching exit 1 through the ordinary fold.
    const seeding = createFakeProvider();
    await invoke(studyDir, config, seeding.provider);
    const [blocked] = objectsIn(studyDir);
    rmSync(path.join(studyDir, ...OBJECTS_DIR, blocked ?? ''));

    const fake = createFakeProvider({
      bytes: () => {
        // The cache probe has already established absence by the time provider
        // bytes arrive. Occupy the destination now so this remains a mid-run
        // rename fault rather than a fail-closed preflight state error.
        mkdirSync(path.join(studyDir, ...OBJECTS_DIR, blocked ?? ''), { recursive: true });
        return makePng();
      },
    });
    const { summary } = await invoke(studyDir, config, fake.provider);

    const rows = recordsIn(studyDir, summary.runId ?? '');
    expect(rows.filter((row) => row.outcome === 'error')).toHaveLength(1);
    expect(rows.filter((row) => row.outcome === 'cached')).toHaveLength(2);
    expect(summary.failed).toBe(1);
    expect(summary.cached).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// The integration line: three runs and a --dry-run against one fake provider
// ---------------------------------------------------------------------------

describe('three runs and a dry run against one fake Provider', () => {
  it('spends exactly what the contract says at each step', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({
      arms: [
        { id: 'A', endpoint: KNOWN_ENDPOINT },
        { id: 'B', endpoint: KNOWN_ENDPOINT, params: { guidance: 2 } },
      ],
      replicates: 2,
    });

    // Run one: four cells, four calls.
    const one = createFakeProvider();
    const first = await invoke(studyDir, config, one.provider);
    expect(one.takes.filter(Boolean)).toHaveLength(4);
    expect(first.summary.generated).toBe(4);

    // Run two: identical, so zero calls and four `cached` rows.
    const two = createFakeProvider();
    const second = await invoke(studyDir, config, two.provider);
    expect(two.takes).toHaveLength(0);
    expect(two.uploads).toHaveLength(0);
    expect(second.summary.cached).toBe(4);

    // A dry run spends nothing and allocates no runId.
    const three = createFakeProvider();
    const dry = await invoke(studyDir, config, three.provider, { dryRun: true });
    expect(three.takes).toHaveLength(0);
    expect(dry.summary.runId).toBeNull();

    // Run three: +1 costs exactly one call per cell.
    const four = createFakeProvider();
    const third = await invoke(studyDir, config, four.provider, { addReplicates: 1 });
    expect(four.takes.filter(Boolean)).toHaveLength(2);
    expect(third.summary.generated).toBe(2);
    expect(objectsIn(studyDir)).toHaveLength(6);
  });

  it('decides failure on the fold, so a cell that failed once and succeeded is a success', async () => {
    const studyDir = makeStudy();
    const fake = createFakeProvider({ plan: () => ['error', 'rate-limited', 'ok'] });

    const { summary } = await invoke(studyDir, makeConfig(), fake.provider);

    const rows = recordsIn(studyDir, summary.runId ?? '');
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.attempts)).toEqual([1, 2, 3]);
    // `ms` is cumulative for the key within the run **including the upload**
    // (contract §6), so the first row is the upload plus one 5 ms attempt and
    // each later row adds exactly one more attempt.
    const uploadMs = (rows[0]?.ms ?? 0) - 5;
    expect(uploadMs).toBeGreaterThanOrEqual(0);
    expect(rows.map((row) => row.ms)).toEqual([uploadMs + 5, uploadMs + 10, uploadMs + 15]);
    expect(summary.failed).toBe(0);
    expect(summary.generated).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Contract §6 — what a record says about money and provenance
// ---------------------------------------------------------------------------

describe('an ok row', () => {
  it("carries descriptor.price() of the request **as sent**, references included", async () => {
    const studyDir = makeStudy(['in/a.png', 'in/b.png']);
    // seedream prices per output by area **plus $0.0045 per input after the
    // first**, so pricing a reconstructed request with no references would
    // silently drop the input half of the bill.
    const config = makeConfig({
      arms: [
        {
          id: 'seed',
          endpoint: 'bytedance/seedream/v5/pro/edit',
          params: { image_size: '1024x1024' },
        },
      ],
      subjects: [
        {
          id: 'S1',
          references: [
            { file: 'in/a.png', role: 'photo', order: 1 },
            { file: 'in/b.png', role: 'plate', order: 2 },
          ],
        },
      ],
    });

    const fake = createFakeProvider();
    const { summary } = await invoke(studyDir, config, fake.provider);

    const [row] = recordsIn(studyDir, summary.runId ?? '');
    expect(row?.outcome).toBe('ok');
    expect(fake.submits[0]?.referenceUrls).toHaveLength(2);
    // 0.0675 for the output, plus one billable extra input. Pricing an empty
    // reference array would have recorded 0.0675 and understated the bill.
    expect(row?.costUsd).toBeCloseTo(0.072, 10);
    expect(row?.billableUnits).toBe(2);
    // A `cached` row is the other null (§6): free, and never unknown-cost.
    const second = createFakeProvider();
    const two = await invoke(studyDir, config, second.provider);
    expect(recordsIn(studyDir, two.summary.runId ?? '')[0]?.costUsd).toBeNull();
  });

  it('prices a failed attempt as null unless fal billed it (R-M1)', async () => {
    const studyDir = makeStudy();
    // `gpt-image-2` prices from **request parameters alone** — a 1024² image at
    // the default `quality: high` — so it is the descriptor on which pricing an
    // unbilled failure inflates the run total by a full image price per failed
    // attempt. A refusal is the common case.
    const config = makeConfig({
      arms: [{ id: 'G', endpoint: 'openai/gpt-image-2/edit', params: { image_size: '1024x1024' } }],
    });

    const fake = createFakeProvider({ plan: () => ['refused', 'rate-limited', 'ok'] });
    const { summary } = await invoke(studyDir, config, fake.provider);

    const rows = recordsIn(studyDir, summary.runId ?? '');
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.outcome)).toEqual(['refused', 'rate-limited', 'ok']);

    // The two failures were never accepted and carry no `billableUnits`, so
    // they are priced at `null` — not at the $0.219 the parameters alone would
    // have produced, three times over.
    expect(rows[0]?.costUsd).toBeNull();
    expect(rows[1]?.costUsd).toBeNull();
    // 1024² at the default `quality: high` — the published table's own number.
    expect(rows[2]?.costUsd).toBeCloseTo(0.219, 10);

    // The guard is the whole point: summing the column must give **one** image's
    // price, not the $0.657 the unqualified reading produced.
    const total = rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0);
    expect(total).toBeCloseTo(0.219, 10);
  });

  it('prices a failed attempt fal did bill, because the header says so (R-M1)', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({
      arms: [{ id: 'G', endpoint: 'openai/gpt-image-2/edit', params: { image_size: '1024x1024' } }],
    });

    // A refusal arriving in a **terminal status body**: fal accepted the submit,
    // billed it, and reported the units. §6: "Where fal did bill for a failed
    // attempt the header says so, and that number is recorded."
    const fake = createFakeProvider({
      plan: () => ['refused'],
      accepted: () => true,
      billableUnits: () => 3,
    });
    const { summary } = await invoke(studyDir, config, fake.provider);

    const [row] = recordsIn(studyDir, summary.runId ?? '');
    expect(row?.outcome).toBe('refused');
    expect(row?.billableUnits).toBe(3);
    expect(row?.costUsd).toBeCloseTo(0.219, 10);
    expect(row?.['accepted']).toBe(true);
    // One accepted refusal contributes one unit to the cumulative cross-run
    // marker but remains below its ceiling, so the next run must still try the
    // key. It does not enter the provider's in-run retry ladder.
    expect(row?.refusalExhausted).toBe(false);
  });

  it('keeps the cost of a billed response whose bytes could not be stored (R-M1, R-M5)', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({
      arms: [{ id: 'G', endpoint: 'openai/gpt-image-2/edit', params: { image_size: '1024x1024' } }],
    });

    // The attempt is `ok` — fal generated and billed the image — and only the
    // strip fails. Nulling the cost here would hide real spend rather than stop
    // imaginary spend, so the row is reclassified `error` with the money intact.
    const fake = createFakeProvider({ bytes: () => makeUnwalkablePng() });
    const { summary } = await invoke(studyDir, config, fake.provider);

    const [row] = recordsIn(studyDir, summary.runId ?? '');
    expect(row?.outcome).toBe('error');
    expect(row?.costUsd).toBeCloseTo(0.219, 10);
    expect(row?.['accepted']).toBe(true);
    expect(summary.failed).toBe(1);
  });

  it('carries the derived seed, and null where the descriptor cannot take one', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({
      arms: [
        { id: 'seeded', endpoint: KNOWN_ENDPOINT },
        {
          id: 'seedless',
          endpoint: 'openai/gpt-image-2/edit',
          params: { image_size: '1024x1024' },
        },
      ],
    });

    const fake = createFakeProvider();
    const { summary } = await invoke(studyDir, config, fake.provider);
    const rows = recordsIn(studyDir, summary.runId ?? '');

    const seeded = rows.find((row) => row.armId === 'seeded');
    const seedless = rows.find((row) => row.armId === 'seedless');
    expect(seeded?.seed).toBe(deriveSeed(String(seeded?.requestKey)));
    // Phase 1 deferred this assertion to Phase 3: `supportsSeed: false` records
    // `seed: null`, and the request carries none.
    expect(seedless?.seed).toBeNull();
    expect(fake.submits.find((req) => req.descriptor.id.startsWith('openai'))?.seed).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Contract §5 — the text-input check
// ---------------------------------------------------------------------------

describe('text inputs', () => {
  it('refuses an LFS-pointer text input before any call', async () => {
    const studyDir = makeStudy();
    mkdirSync(path.join(studyDir, 'in', 'style'), { recursive: true });
    writeFileSync(
      path.join(studyDir, 'in', 'style', 'anchor.txt'),
      'version https://git-lfs.github.com/spec/v1\noid sha256:deadbeef\nsize 42\n',
      'utf8',
    );

    const fake = createFakeProvider();
    const error = await invoke(studyDir, makeConfig(), fake.provider).catch(
      (cause: unknown) => cause,
    );

    expect(isMediaLabError(error)).toBe(true);
    if (isMediaLabError(error)) expect(error.code).toBe('E_INPUT_INVALID');
    expect(fake.submits).toHaveLength(0);
    expect(fake.uploads).toHaveLength(0);
  });

  it('rethrows a readdir failure that is not ENOENT, rather than skipping the check', async () => {
    // `in` is a *file*, so the walk fails with ENOTDIR. A bare catch here would
    // disable §5's check for the whole study silently — and the real trigger is
    // worse than this one: a recursive readdir throws EACCES for the entire
    // call when a single subdirectory is unreadable.
    const studyDir = makeStudy([]);
    writeFileSync(path.join(studyDir, 'in'), 'not a directory', 'utf8');
    const config = makeConfig({ subjects: [{ id: 'S1', references: [] }] });

    const fake = createFakeProvider();
    const error = await invoke(studyDir, config, fake.provider).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(Error);
    expect((error as NodeJS.ErrnoException).code).toBe('ENOTDIR');
    expect(fake.submits).toHaveLength(0);
  });

  it('tolerates a study with no in/ directory at all', async () => {
    const studyDir = makeStudy([]);
    const fake = createFakeProvider();

    const { summary } = await invoke(
      studyDir,
      makeConfig({ subjects: [{ id: 'S1', references: [] }] }),
      fake.provider,
    );
    expect(summary.generated).toBe(1);
  });

  it('does not mistake a directory named like a text input for one', async () => {
    const studyDir = makeStudy();
    mkdirSync(path.join(studyDir, 'in', 'notes.txt'), { recursive: true });

    const fake = createFakeProvider();
    const { summary } = await invoke(studyDir, makeConfig(), fake.provider);
    expect(summary.generated).toBe(1);
  });

  it('accepts an ordinary text input', async () => {
    const studyDir = makeStudy();
    mkdirSync(path.join(studyDir, 'in', 'style'), { recursive: true });
    writeFileSync(path.join(studyDir, 'in', 'style', 'anchor.txt'), 'warm palette\n', 'utf8');

    const fake = createFakeProvider();
    const { summary } = await invoke(studyDir, makeConfig(), fake.provider);
    expect(summary.generated).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Uploads that fail, and failures that cannot be recorded
// ---------------------------------------------------------------------------

describe('a failing upload', () => {
  it('is not memoised as a rejection, so a later cell retries it', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({ replicates: 6 });

    let attempts = 0;
    const uploads: string[] = [];
    const provider: Provider = {
      upload: (_bytes: Uint8Array, filename: string): Promise<string> => {
        uploads.push(filename);
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new Error('transient upload failure'))
          : Promise.resolve('https://fake.invalid/ok');
      },
      submit: (_req: ProviderRequest, budget: CallBudget): Promise<{ attempts: Attempt[] }> => {
        budget.take();
        return Promise.resolve({
          attempts: [
            { outcome: 'ok', accepted: true, bytes: makePng(2), billableUnits: 1, ms: 1, error: null },
          ] satisfies Attempt[],
        });
      },
    };

    const { summary } = await invoke(studyDir, config, provider);

    // Exactly two uploads, and the counts pin *both* halves of the rule: the
    // memo is real (six cells, two uploads, not six) **and** the rejected entry
    // was deleted rather than cached (a second upload happened at all). The
    // first four cells share the in-flight upload and fail with it; cells five
    // and six find the entry gone and upload again.
    expect(uploads).toEqual(['a.png', 'a.png']);
    expect(summary.failed).toBe(4);
    expect(summary.generated).toBe(2);
  });
});

describe('an oversize record', () => {
  it('is reduced, never elided, and keeps every accounting field honest (R-M3)', async () => {
    const studyDir = makeStudy();
    // A prompt past contract §6's 64 KB ceiling. §6 (R-M3): the row is
    // **reduced** — only `prompt`, `params` and `referenceHashes` may go — and
    // `reducedFields` names what went. Eliding the row is the one unacceptable
    // outcome: "a paid cell with no row is invisible to `sheet`, to the fold, to
    // the exit status and to `show`".
    const config = makeConfig({ prompt: (): string => 'x'.repeat(70_000) });

    const fake = createFakeProvider();
    const { summary } = await invoke(studyDir, config, fake.provider);

    expect(objectsIn(studyDir)).toHaveLength(1);
    const rows = recordsIn(studyDir, summary.runId ?? '');
    expect(rows).toHaveLength(1);

    const [row] = rows;
    expect(row?.['reducedFields']).toContain('prompt');
    expect(row?.prompt).toBeUndefined();
    // Every identity and accounting field §6 lists is still there.
    for (const field of ['v', 'tool', 'gitSha', 'runId', 'requestKey', 'endpoint', 'armId',
      'subjectId', 'replicate', 'seed', 'file', 'billableUnits', 'costUsd', 'ms', 'attempts',
      'refusalExhausted', 'outcome', 'at'] as const) {
      expect(row?.[field]).toBeDefined();
    }
    expect(row?.outcome).toBe('ok');
    // The row wins contract §6's last-wins fold, so it must not lie about what
    // the cell cost. `attempts: 0` with null cost is the shape §6 reserves for
    // a cache hit; recording it here would make `show` report a paid cell as
    // free and attempt-less — the provenance destruction §6's second fold
    // exception exists to prevent, arriving through a row it does not cover.
    expect(row?.attempts).toBe(1);
    expect(row?.billableUnits).toBe(2);
    expect(row?.costUsd).toBeCloseTo(0.01, 10);
    expect(row?.['accepted']).toBe(true);
    expect(summary.unrecordedFailures).toBe(0);
    expect(summary.failed).toBe(0);
  });

  it('bounds a vendor error at the source and never names it in reducedFields (§6)', async () => {
    const studyDir = makeStudy();
    // A provider fault carrying a >64 KB message. `error` is **not** one of the
    // three fields §6 lets a reduction drop, and §6's droppable list is now
    // declared **exhaustive** — so `reducedFields` may never carry `error`, and
    // the only lawful defence is to bound what goes *into* the field.
    const shout = `provider exploded: ${'y'.repeat(70_000)}`;
    const provider: Provider = {
      upload: (): Promise<string> => Promise.resolve('https://fake.invalid/1'),
      submit: (): Promise<{ attempts: Attempt[] }> => Promise.reject(new Error(shout)),
    };

    const { summary } = await invoke(studyDir, makeConfig(), provider);

    const rows = recordsIn(studyDir, summary.runId ?? '');
    expect(rows).toHaveLength(1);
    const [row] = rows;

    // The row landed rather than being lost: R-M3's whole point. And it landed
    // on the *first* write, because the record was never oversize — no retry,
    // no second syscall.
    expect(writes.calls).toBe(1);
    expect(summary.unrecordedFailures).toBe(0);
    expect(summary.failed).toBe(1);
    expect(row?.outcome).toBe('error');

    // The message is bounded, and still identifies the fault.
    const recorded = String(row?.['error']);
    expect(recorded).toContain('provider exploded');
    expect(Buffer.byteLength(recorded, 'utf8')).toBeLessThanOrEqual(512);
    expect(recorded.endsWith('…')).toBe(true);
    expect(recorded.match(/…/gu)).toHaveLength(1);

    // The binding half of the ruling: `reducedFields` is exhaustively
    // `prompt`/`params`/`referenceHashes`, so a bounded `error` is named
    // **nowhere** in it — and here nothing was reduced at all.
    expect((row?.['reducedFields'] as string[] | undefined) ?? []).not.toContain('error');
    expect(row?.['reducedFields']).toBeUndefined();

    // Every identity and accounting field survives, and says what is true: this
    // cell threw before any attempt row, so 0 attempts and no money is honest.
    for (const field of ['v', 'tool', 'gitSha', 'runId', 'requestKey', 'endpoint', 'armId',
      'subjectId', 'replicate', 'seed', 'file', 'ms', 'refusalExhausted', 'outcome', 'at'] as const) {
      expect(row?.[field]).toBeDefined();
    }
    expect(row?.attempts).toBe(0);
    expect(row?.billableUnits).toBeNull();
    expect(row?.costUsd).toBeNull();
    expect(row?.['accepted']).toBe(false);
  });

  it('bounds a vendor error that arrives on an ordinary attempt row too (§6)', async () => {
    const studyDir = makeStudy();
    // The gap §6's "cannot arise" argument misses is not the runner's own
    // messages — it is the vendor's. `Attempt.error` is copied straight onto a
    // record, so an un-bounded one puts a 70 KB field a reduction may not drop
    // into a 64 KB record. This is the ordinary failure path, not a catch-all.
    const fake = createFakeProvider({
      plan: () => ['error'],
      billableUnits: () => 5,
    });
    const shouting: Provider = {
      upload: (bytes: Uint8Array, filename: string): Promise<string> =>
        fake.provider.upload(bytes, filename),
      submit: async (req: ProviderRequest, budget: CallBudget) => {
        const result = await fake.provider.submit(req, budget);
        return {
          attempts: result.attempts.map((attempt) => ({
            ...attempt,
            error: `vendor said: ${'z'.repeat(70_000)}`,
          })),
        };
      },
    };

    const { summary } = await invoke(studyDir, makeConfig(), shouting);

    const rows = recordsIn(studyDir, summary.runId ?? '');
    expect(rows).toHaveLength(1);
    expect(String(rows[0]?.['error'])).toContain('vendor said');
    const recorded = String(rows[0]?.['error']);
    expect(Buffer.byteLength(recorded, 'utf8')).toBeLessThanOrEqual(512);
    expect(recorded.endsWith('…')).toBe(true);
    expect(rows[0]?.['reducedFields']).toBeUndefined();
    // The billed units survive: bounding the message never touches the money.
    expect(rows[0]?.billableUnits).toBe(5);
    expect(summary.failed).toBe(1);
  });

  it('bounds multibyte error text to 512 UTF-8 bytes without splitting a code point', async () => {
    const studyDir = makeStudy();
    const provider: Provider = {
      upload: (): Promise<string> => Promise.resolve('https://fake.invalid/1'),
      submit: (): Promise<{ attempts: Attempt[] }> =>
        Promise.reject(new Error(`emoji failure: ${'🫠'.repeat(1000)}`)),
    };

    const { summary } = await invoke(studyDir, makeConfig(), provider);
    const recorded = String(recordsIn(studyDir, summary.runId ?? '')[0]?.['error']);
    expect(Buffer.byteLength(recorded, 'utf8')).toBeLessThanOrEqual(512);
    expect(recorded.endsWith('…')).toBe(true);
    expect(recorded).not.toContain('�');
  });

  it('reports an I/O fault on the fallback write rather than retrying it', async () => {
    const studyDir = makeStudy();
    // Call 1 is the attempt row and call 2 the fallback row; both meet an
    // `ENOSPC`, which no rewrite answers. Retrying would cost a third failed
    // syscall and — on the short-write path — append after `output.ts` has
    // already re-seated the torn line. The count is the assertion: **two**
    // writes attempted, never three.
    writes.failOn = [1, 2];
    const fake = createFakeProvider();

    const { summary, lines } = await invoke(studyDir, makeConfig(), fake.provider);

    expect(writes.calls).toBe(2);
    expect(summary.unrecordedFailures).toBe(1);
    expect(summary.failed).toBe(1);
    expect(printed(lines, 'UNRECORDED FAILURE')).toBe(true);
  });

  it('reclassifies the fallback row as error when only the record failed, and the run now fails (§6)', async () => {
    const studyDir = makeStudy();
    // Attempt 1 fails and records; attempt 2 succeeds, its object is written,
    // and only its manifest row hits the fault. `markProgress` runs before the
    // write, so the catch-all knows the object is on disk.
    //
    // This branch used to write that row as an `ok` carrying an explanatory
    // `error`, which turned a would-be exit 1 into exit 0. §6 (amended
    // 2026-08-16) rules it out: "`error` is `null` on every `ok` and every
    // `cached` row, without exception … a row that needs to explain itself is
    // not an `ok` row; reclassify it rather than annotating it." §1 and §9 name
    // what it becomes — a mid-run I/O fault is "that cell's `error` outcome
    // (§9) … through §1's ordinary fold, which is exit 1".
    writes.failOn = [2];
    const fake = createFakeProvider({ plan: () => ['error', 'ok'] });

    const { summary } = await invoke(studyDir, makeConfig(), fake.provider);

    // The image really is in the store; the row is honest about the *record*
    // having failed, not about the image.
    expect(objectsIn(studyDir)).toHaveLength(1);

    const rows = recordsIn(studyDir, summary.runId ?? '');
    expect(rows).toHaveLength(2);
    const fallback = rows.at(-1);
    expect(fallback?.outcome).toBe('error');
    expect(String(fallback?.['error'])).toContain('did reach the object store');
    // The real accounting, carried out of the throw site — never `attempts: 0`.
    expect(fallback?.attempts).toBe(2);
    expect(fallback?.billableUnits).toBe(2);
    expect(fallback?.costUsd).toBeCloseTo(0.01, 10);
    expect(fallback?.['accepted']).toBe(true);

    // **The consequence of the ruling**, and the reason it is tested rather than
    // noted: the run no longer reports success. `error !== null` is now a usable
    // failure predicate for Phases 4 and 5, and this row answers it truthfully.
    expect(summary.failed).toBe(1);
    expect(summary.generated).toBe(0);
    expect(summary.unrecordedFailures).toBe(0);

    // The image is not lost: the next run's §5 predicate serves it and pays
    // nothing. §6's second fold exception keeps the `error` row winning the
    // cross-run fold, so `show` reports the recording failure rather than a free
    // row for a paid image.
    const second = createFakeProvider();
    const two = await invoke(studyDir, makeConfig(), second.provider);
    expect(second.submits).toHaveLength(0);
    expect(two.summary.cached).toBe(1);
  });

  it('treats §6’s residual ceiling refusal as the loud path, never as a retry (§6)', async () => {
    const studyDir = makeStudy();
    // `ManifestRecordTooLargeError` is what §6 calls "a loud refusal reaching
    // exit 1 through the per-cell catch … [that] should never fire" — and with
    // §2's 64-character id caps, `output.ts`'s reduction and `run.ts`'s bounded
    // errors, no record content can still produce it. Injected, therefore, to
    // prove the runner treats it like any other write fault: reported once, with
    // **no** second write attempting a shortened message and no `reducedFields`
    // entry invented to describe one.
    writes.failWith = 'too-large';
    writes.failOn = [1, 2];
    const fake = createFakeProvider();

    const { summary, lines } = await invoke(studyDir, makeConfig(), fake.provider);

    expect(writes.calls).toBe(2);
    // The object is in the store with no provenance anywhere — the residual §6
    // names, counted rather than hidden.
    expect(objectsIn(studyDir)).toHaveLength(1);
    expect(recordsIn(studyDir, summary.runId ?? '')).toHaveLength(0);
    expect(summary.unrecordedFailures).toBe(1);
    // The binding requirement: an unrecorded failure reaches the exit status.
    // It is counted inside `failed`, so `failed > 0` — the check any CLI makes
    // — is correct without a second field anyone could forget.
    expect(summary.failed).toBe(1);
    expect(printed(lines, 'UNRECORDED FAILURE')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Startup: the scratch sweep, and the manifest's parseability
// ---------------------------------------------------------------------------

describe('run startup', () => {
  it('sweeps stale partials and prints the count', async () => {
    const studyDir = makeStudy();
    const scratch = path.join(studyDir, ...TMP_DIR);
    mkdirSync(scratch, { recursive: true });
    writeFileSync(path.join(scratch, 'abc.png.partial'), 'torn');
    writeFileSync(path.join(scratch, 'def.png.partial'), 'torn');

    const fake = createFakeProvider();
    const { summary, lines } = await invoke(studyDir, makeConfig(), fake.provider);

    expect(summary.sweptPartials).toBe(2);
    expect(printed(lines, 'swept 2')).toBe(true);
    expect(readdirSync(scratch)).toHaveLength(0);
  });

  it('a dry run reports what would be swept and deletes nothing', async () => {
    const studyDir = makeStudy();
    const scratch = path.join(studyDir, ...TMP_DIR);
    mkdirSync(scratch, { recursive: true });
    writeFileSync(path.join(scratch, 'abc.png.partial'), 'in flight');

    const fake = createFakeProvider();
    const { summary, lines } = await invoke(studyDir, makeConfig(), fake.provider, {
      dryRun: true,
    });

    expect(printed(lines, 'would sweep 1')).toBe(true);
    expect(summary.sweptPartials).toBe(0);
    // A dry run issued beside a live run must not delete that run's partials.
    expect(readdirSync(scratch)).toEqual(['abc.png.partial']);
  });

  it('fails before spend when dry-run scratch state raises ENOTDIR', async () => {
    const studyDir = makeStudy();
    writeFileSync(path.join(studyDir, 'out'), 'not a directory', 'utf8');
    const fake = createFakeProvider();

    const error = await invoke(studyDir, makeConfig(), fake.provider, { dryRun: true }).catch(
      (cause: unknown) => cause,
    );

    expect((error as NodeJS.ErrnoException).code).toBe('ENOTDIR');
    expect(fake.submits).toHaveLength(0);
    expect(fake.uploads).toHaveLength(0);
  });

  it('leaves a manifest every line of which parses, and serves the completed keys on re-run', async () => {
    const studyDir = makeStudy();
    const config = makeConfig({ replicates: 5 });
    const fake = createFakeProvider({ plan: (_req, index) => (index % 2 === 0 ? ['ok'] : ['error']) });

    const { summary } = await invoke(studyDir, config, fake.provider);
    const manifest = readFileSync(
      path.join(studyDir, 'out', summary.runId ?? '', 'manifest.jsonl'),
      'utf8',
    );
    for (const line of manifest.split('\n').filter((entry) => entry.trim() !== '')) {
      expect(() => JSON.parse(line) as unknown).not.toThrow();
    }
    expect(summary.failed).toBeGreaterThan(0);

    const second = createFakeProvider();
    const two = await invoke(studyDir, config, second.provider);
    expect(two.summary.cached).toBe(summary.generated);
  });
});

// ---------------------------------------------------------------------------
// The load-time pricing warning (contract §8, amended 2026-08-16)
// ---------------------------------------------------------------------------

/**
 * §8: "a missing pricing input yields `costUsd: null`, which §6 already
 * supports. **But it must not be silent.** `run` emits a load-time warning
 * naming the arm and the missing param — an arm whose whole cost column will
 * read blank is something to learn before spending, not after."
 *
 * This was a real defect at the point implementers copy from: §2's example arm
 * carried `{ quality: 'high' }` alone, and therefore priced `null` on every row
 * of every run made from it.
 *
 * Every case here runs under `--dry-run`, because the property is that the
 * warning arrives **before anything is sent** — a dry run sends nothing at all,
 * so a warning observed there provably preceded the spend.
 */
describe('the load-time pricing warning (contract §8)', () => {
  const PRICED_BY_RESOLUTION = 'openai/gpt-image-2/edit';

  async function dryRun(config: RunConfig, overrides: Partial<RunOptions> = {}): Promise<string[]> {
    const studyDir = makeStudy();
    const { lines } = await invoke(studyDir, config, createFakeProvider().provider, {
      dryRun: true,
      ...overrides,
    });
    return lines;
  }

  it('names the arm and the missing param when an arm cannot price', async () => {
    const lines = await dryRun(
      makeConfig({ arms: [{ id: 'A', endpoint: PRICED_BY_RESOLUTION, params: { quality: 'high' } }] }),
    );

    const warning = lines.find((line) => line.includes('W_NO_PRICING_INPUT'));
    expect(warning).toBeDefined();
    expect(warning).toContain("arm 'A'");
    expect(warning).toContain(PRICED_BY_RESOLUTION);
    expect(warning).toContain("'image_size'");
    // And it says the run is proceeding — §8 makes this a warning, never a refusal.
    expect(warning).toMatch(/proceeds|null/u);
  });

  it('does not change the outcome — a dry run with the warning still resolves and returns', async () => {
    const studyDir = makeStudy();
    const { summary, lines } = await invoke(
      studyDir,
      makeConfig({ arms: [{ id: 'A', endpoint: PRICED_BY_RESOLUTION }] }),
      createFakeProvider().provider,
      { dryRun: true },
    );

    expect(printed(lines, 'W_NO_PRICING_INPUT')).toBe(true);
    expect(summary.failed).toBe(0);
    expect(summary.dryRun).toBe(true);
  });

  it('says nothing when the arm supplies the param', async () => {
    const lines = await dryRun(
      makeConfig({
        arms: [{ id: 'A', endpoint: PRICED_BY_RESOLUTION, params: { image_size: '1024x1024' } }],
      }),
    );

    expect(printed(lines, 'W_NO_PRICING_INPUT')).toBe(false);
  });

  it('says nothing when a NAMED PRESET supplies it — the warning follows price(), not one spelling', async () => {
    const lines = await dryRun(
      makeConfig({
        arms: [{ id: 'A', endpoint: PRICED_BY_RESOLUTION, params: { image_size: 'square_hd' } }],
      }),
    );

    expect(printed(lines, 'W_NO_PRICING_INPUT')).toBe(false);
  });

  it('says nothing when the SUBJECT supplies it — params are composed, subject last (contract §2)', async () => {
    const lines = await dryRun(
      makeConfig({
        arms: [{ id: 'A', endpoint: PRICED_BY_RESOLUTION }],
        subjects: [
          {
            id: 'S1',
            references: [{ file: 'in/a.png', role: 'photo', order: 1 }],
            params: { image_size: '1024x1024' },
          },
        ],
      }),
    );

    expect(printed(lines, 'W_NO_PRICING_INPUT')).toBe(false);
  });

  it('never fires for an arm that prices fine — flux-2/flash prices off billed units', async () => {
    const lines = await dryRun(makeConfig({ arms: [{ id: 'A', endpoint: KNOWN_ENDPOINT }] }));

    expect(printed(lines, 'W_NO_PRICING_INPUT')).toBe(false);
  });

  it('warns once per arm and param, not once per subject', async () => {
    const studyDir = makeStudy(['in/a.png', 'in/b.png', 'in/c.png']);
    const { lines } = await invoke(
      studyDir,
      makeConfig({
        arms: [{ id: 'A', endpoint: PRICED_BY_RESOLUTION }],
        subjects: [
          { id: 'S1', references: [{ file: 'in/a.png', role: 'photo', order: 1 }] },
          { id: 'S2', references: [{ file: 'in/b.png', role: 'photo', order: 1 }] },
          { id: 'S3', references: [{ file: 'in/c.png', role: 'photo', order: 1 }] },
        ],
      }),
      createFakeProvider().provider,
      { dryRun: true },
    );

    expect(lines.filter((line) => line.includes('W_NO_PRICING_INPUT'))).toHaveLength(1);
  });

  it('names the subjects when only some of them are missing it', async () => {
    const studyDir = makeStudy(['in/a.png', 'in/b.png']);
    const { lines } = await invoke(
      studyDir,
      makeConfig({
        arms: [{ id: 'A', endpoint: PRICED_BY_RESOLUTION }],
        subjects: [
          {
            id: 'S1',
            references: [{ file: 'in/a.png', role: 'photo', order: 1 }],
            params: { image_size: '1024x1024' },
          },
          { id: 'S2', references: [{ file: 'in/b.png', role: 'photo', order: 1 }] },
        ],
      }),
      createFakeProvider().provider,
      { dryRun: true },
    );

    const warning = lines.find((line) => line.includes('W_NO_PRICING_INPUT'));
    expect(warning).toContain("'S2'");
    expect(warning).not.toContain("'S1'");
  });

  it('speaks only about the arms this invocation runs — --arm filters it too', async () => {
    const lines = await dryRun(
      makeConfig({
        arms: [
          { id: 'PRICED', endpoint: KNOWN_ENDPOINT },
          { id: 'BLANK', endpoint: PRICED_BY_RESOLUTION },
        ],
      }),
      { arms: ['PRICED'] },
    );

    expect(printed(lines, 'W_NO_PRICING_INPUT')).toBe(false);
  });
});
