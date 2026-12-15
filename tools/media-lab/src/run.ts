/**
 * The runner: `runId`, the cross-product and its whole-product validation,
 * `-n`/`+N`, bounded concurrency with the `CallBudget` and `--dry-run`.
 *
 * This module binds every prior piece together, and almost everything in it is
 * a rule about **money** or about **not losing what money bought**:
 *
 * 1. **One `requestKey` per cell, computed once.** It is the collision check's
 *    subject, the cache predicate's subject, the seed's input and the object's
 *    filename. Deriving it in four places is four chances to drift, and a drift
 *    is either a permanent cache miss (re-paying for the whole study) or a
 *    silent collision (two arms sharing one image).
 * 2. **The cache predicate is evaluated first, the budget second**. A hit
 *    is always recorded as a `cached` row and never skipped; only a miss
 *    consults `remaining()`. Otherwise an exhaustion landing mid-run — routine,
 *    since retries consume budget — would skip the cache-hit cells still ahead
 *    and split the study across sheets that can never be seen together.
 * 3. **`remaining()` is checked before a cell is *prepared***, so the run
 *    does not pay to upload references for a cell it will refuse to dispatch.
 * 4. **Every cell is wrapped in a catch-all.** A mid-run I/O fault after a paid
 *    call — a failed rename, a full disk, a manifest record over the ceiling —
 *    is that cell's `error` outcome reaching exit 1 through the ordinary fold,
 *    never an uncaught throw that loses the whole run. This
 *    is *not* an exit-3 condition: exit 3 means refused to start.
 * 5. **Bytes are stripped before they reach the object writer**. Writing
 *    first would let the size-and-magic predicate certify — and the cache
 *    serve — an unstripped object, while a byte-level test still passed.
 *
 * Nothing here calls `process.exit`. Refusals are `MediaLabError`s carrying one
 * of the **thirteen** closed named codes; the CLI turns one into a status. The
 * table being closed is load-bearing: a condition without a row is a
 * gap to report, never a code to invent.
 *
 * The rules about what a run extends, records and counts:
 *
 * - **The frontier** — `+N` extends from a **single global frontier**, never a
 *   per-cell probe, and never backfills a hole ({@link resolveReplicates}). The
 *   probe is bounded at `config.replicates + N`, and `-n N` together with
 *   `+N` is a **usage error** owned by `cli.ts`, so nothing here handles the
 *   combination.
 * - **The skip row** — a key skipped for `refusalExhausted` gets its **own record**, and
 *   the run therefore folds to a failure ({@link refusalExhaustedRecord}).
 * - **The cost rule** — `costUsd` is `null` on any non-`ok` attempt unless
 *   `billableUnits` is present ({@link recordAttempts}).
 * - **The two counts** — the **in-run ladder** counts only
 *   `accepted: false` refusals and stays `fal.ts`'s `isRefusalExhausted`; the
 *   **cross-run skip marker** counts *every* refusal for the key across every
 *   run, read from the manifests, and is what decides a skip
 *   ({@link refusalSkip}, {@link recordAttempts}).
 * - **The `error` rule** — an oversize record is **reduced, never
 *   elided**, `reducedFields` is exhaustively `prompt`/`params`/
 *   `referenceHashes`, and `error` is `null` on every `ok` and every `cached`
 *   row *without exception* — so a cell that could not record itself is an
 *   `error` row, never an annotated `ok` ({@link recordCellFailure}).
 * - **The stripping rule** — a stripping failure **discards** the bytes; nothing unstripped is
 *   retained anywhere under `out/` ({@link storeObject}).
 *
 * One bound is **open by design**: the upload-boundary `remaining()`
 * re-check narrows but cannot close the over-upload window at concurrency 4, and no
 * reservation primitive may be added.
 *
 * The last irreducible-record hole is closed by bounding vendor-supplied
 * `error` at 512 UTF-8 bytes with a visible trailing ellipsis. That is a bound
 * on the field at construction, not record reduction: `error` remains outside
 * the exhaustive `reducedFields` vocabulary.
 */

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import path from 'node:path';

import {
  OBJECTS_DIR,
  TMP_DIR,
  checkReferenceInput,
  checkTextInput,
  probeObject,
  sweepStalePartials,
  writeObject,
} from './cache.js';
import { loadRunConfig, resolveParams } from './config.js';
import type { ConfigReference, ResolvedArm, ResolvedRunConfig, SubjectConfig } from './config.js';
import { missingPricingParams, resolveReferences } from './endpoints.js';
import { ExitCode, MediaLabError } from './errors.js';
import { ATTEMPT_CEILINGS, isRefusalExhausted } from './fal.js';
import { isAbsent } from './internal.js';
import { deriveSeed, hashReferenceBytes, requestKey } from './key.js';
import {
  MANIFEST_VERSION,
  appendManifestRecord,
  foldManifest,
  readManifest,
  stripMetadata,
} from './output.js';
import type { ManifestRecord } from './output.js';
import type {
  Attempt,
  CallBudget,
  EndpointDescriptor,
  Outcome,
  OutputExt,
  Provider,
  ProviderRequest,
  ProviderResult,
} from './types.js';

// ---------------------------------------------------------------------------
// `runId`
// ---------------------------------------------------------------------------

/**
 * A fresh `runId`: UTC, sortable, and carrying **nothing
 * configuration-derived** — it is a path segment and therefore a blinding
 * surface, so no arm, model or subject may reach it.
 *
 * The six hex characters are random rather than a counter, which is what makes
 * two runs in the same second differ. The clock is injectable so a test can
 * assert both halves of that sentence.
 *
 * The shape itself is `RUN_ID_PATTERN` in `types.ts`, declared once for both
 * sides — this writer and `output.ts`'s run enumeration.
 */
export function generateRunId(now: () => Date = (): Date => new Date()): string {
  const stamp = now().toISOString().replaceAll('-', '').replaceAll(':', '').replace('T', '-');
  return `${stamp.slice(0, 15)}-${randomBytes(3).toString('hex')}`;
}

// ---------------------------------------------------------------------------
// The budget
// ---------------------------------------------------------------------------

/** The default `--max-calls`. An unbounded default protects nothing. */
export const DEFAULT_MAX_CALLS = 24;

/** Concurrency is **4, a constant, not a flag**. */
export const CONCURRENCY = 4;

/**
 * The `--max-calls` ceiling. The runner owns it and the provider
 * spends it — one unit per *generation* request, retries included, so a ceiling
 * a retry storm can quietly triple is not a ceiling.
 *
 * `remaining()` is deliberately **non-consuming**: the runner pre-checks it
 * before preparing a cell so an exhausted budget costs no reference uploads.
 * With concurrency 4 that check can pass for up to four cells against a
 * remainder of one — which is why a refused `take()` must also be handled, and
 * why a cell counted as skipped by the pre-check is never counted again.
 */
export function createCallBudget(maxCalls: number): CallBudget {
  let spent = 0;
  return {
    remaining: (): number => Math.max(0, maxCalls - spent),
    take: (): boolean => {
      if (spent >= maxCalls) return false;
      spent += 1;
      return true;
    },
  };
}

// ---------------------------------------------------------------------------
// The cross-product
// ---------------------------------------------------------------------------

/** One (subject, arm) pair with the replicate indices this invocation wants. */
export interface ReplicatedPair {
  subjectIndex: number;
  armIndex: number;
  replicates: readonly number[];
}

/** One cell's position in the cross-product: a pair plus a replicate index. */
export interface CrossProductSlot<T extends ReplicatedPair> {
  pair: T;
  replicate: number;
}

/**
 * The iteration order: **subject → replicate → arm, arms innermost**.
 *
 * Arms innermost is the load-bearing part. A run truncated by `--max-calls`
 * stops at a point in *this* sequence, so the cells that landed are a prefix of
 * it: every replicate before the truncation point holds every arm, and only the
 * replicate the truncation landed in is incomplete. With replicates innermost,
 * a truncation inside a subject's first arm would give that subject a single
 * column — one arm's results with nothing to compare them against, which is not
 * a study.
 *
 * With A arms a truncation inside a replicate leaves it short by up to A−1; "at
 * most one arm short" holds only for two. The three-arm test asserts the general
 * property.
 *
 * Replicate indices are still taken **per pair** because this helper is general;
 * the runner itself now hands every pair the *same* set, since `+N` extends from
 * one global frontier ({@link resolveReplicates}). Keeping the parameter
 * per pair costs nothing and keeps the helper honest about what it
 * accepts rather than about what one caller happens to pass.
 */
export function buildCrossProduct<T extends ReplicatedPair>(
  pairs: readonly T[],
): CrossProductSlot<T>[] {
  const subjectIndices = [...new Set(pairs.map((pair) => pair.subjectIndex))].sort(
    (left, right) => left - right,
  );

  const slots: CrossProductSlot<T>[] = [];
  for (const subjectIndex of subjectIndices) {
    const ofSubject = pairs
      .filter((pair) => pair.subjectIndex === subjectIndex)
      .sort((left, right) => left.armIndex - right.armIndex);

    const replicates = [...new Set(ofSubject.flatMap((pair) => [...pair.replicates]))].sort(
      (left, right) => left - right,
    );

    for (const replicate of replicates) {
      for (const pair of ofSubject) {
        if (pair.replicates.includes(replicate)) slots.push({ pair, replicate });
      }
    }
  }

  return slots;
}

// ---------------------------------------------------------------------------
// The runner's surface
// ---------------------------------------------------------------------------

/** Where the runner's prose goes. Injectable so a test reads it as data. */
export interface RunLogger {
  log: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
}

const consoleLogger: RunLogger = {
  log: (message: string): void => {
    console.log(message);
  },
  warn: (message: string): void => {
    console.warn(message);
  },
  error: (message: string): void => {
    console.error(message);
  },
};

/**
 * A usage error — the **exit 2**, "unknown flag, missing argument".
 *
 * It is deliberately **not** a `MediaLabError`: the named-code table belongs to
 * exit 3 and is closed at thirteen, so an exit-2 condition has no code to carry
 * and none may be invented. The `exitCode` field is what `cli.ts` reads.
 *
 * The one exit-2 condition this module can detect is an unknown `--arm` id,
 * which must be caught **before the cross-product is built**.
 */
export class UsageError extends Error {
  readonly exitCode = ExitCode.Usage;

  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/** Everything one `run` invocation is parameterised by (the flags). */
export interface RunOptions {
  /** The resolved study directory — the `--study` → `$MEDIA_LAB_STUDY` → cwd order is the CLI's. */
  studyDir: string;
  /** The `Provider` seam. The whole runner is testable against a fake. */
  provider: Provider;
  /** `-n N` — ensure replicates 0…N-1 exist. Overrides `config.replicates` for this invocation only. */
  replicates?: number;
  /** `+N` — add N replicates beyond the existing run. */
  addReplicates?: number;
  /** `--arm a,b` — restrict to these `armId`s, applied **before** validation. */
  arms?: readonly string[];
  /** `--max-calls N`, defaulting to 24. */
  maxCalls?: number;
  /** `--dry-run` — resolve and print, send nothing, write no manifest and no `runId`. */
  dryRun?: boolean;
  /** `--retry-refused` — re-attempt keys marked `refusalExhausted`. */
  retryRefused?: boolean;
  /** Injected for tests; defaults to `new Date()`. Feeds the `runId` and `at`. */
  now?: () => Date;
  /** Injected for tests; defaults to the console. */
  logger?: RunLogger;
  /** Injected for tests; forwarded to `loadRunConfig` in place of the `tsx` importer. */
  importModule?: (url: string) => Promise<unknown>;
}

/**
 * What the run did — enough for `cli.ts` to decide the exit status without
 * re-deriving anything, and without this module ever calling `process.exit`.
 *
 * The status rule is *decided on the fold, not the attempt log*, so
 * `failed` is folded per `requestKey` here: a cell that failed once and
 * succeeded on retry is a success, and a truncation alone is exit 0.
 */
export interface RunSummary {
  /** `null` under `--dry-run`: a run that writes nothing gets no `runId`. */
  runId: string | null;
  dryRun: boolean;
  /** Cells whose object was already in the store when the run started. */
  present: number;
  /** Cells that needed a call when the run started — the `M to generate`. */
  toGenerate: number;
  /** Folded `ok` cells. */
  generated: number;
  /** Folded `cached` cells — one row per cell resolved from the store. */
  cached: number;
  /**
   * How many cells failed — and therefore, whether the run
   * exits 1. **Non-zero means exit 1; zero means the run did not fail.**
   *
   * It counts folded `refused` / `rate-limited` / `error` cells **and** cells
   * whose failure could not be written to the manifest at all
   * ({@link RunSummary.unrecordedFailures}), **per key, so no cell is counted
   * twice** — a cell can leave a failing row behind *and* fail to record a
   * later attempt, and two independent counts would report one cell as two
   * failures. An unrecorded failure is invisible to the fold, so a `failed`
   * that counted only folded rows would let a **billed** cell leave the run
   * reporting success — the exact loss the rule "nothing paid for is lost to an
   * uncaught throw" exists to prevent, surviving to the last step.
   *
   * Folding it in here rather than exposing a derived `exitStatus`/`hasFailure`
   * field is a design choice, not a concession: a derived boolean stored on a
   * data record is a second source of truth that can silently disagree with the
   * number it came from, and a caller cannot forget a field that does not
   * exist. Every `failed > 0` check is then correct by construction.
   *
   * The other statuses never reach here: a truncation alone is exit 0 (and is
   * reported by {@link RunSummary.truncated}), while exits 2 and 3 are thrown
   * ({@link UsageError}, `MediaLabError`) instead of summarised.
   */
  failed: number;
  /** Cells not generated because the ceiling was reached — the printed remainder. */
  remaining: number;
  /** Whether the ceiling truncated the run. A truncation **alone** is still exit 0. */
  truncated: boolean;
  /**
   * Keys skipped because a previous run exhausted their refusal ceiling.
   *
   * Each one **also writes a `refused` row**, so it is counted in
   * {@link RunSummary.failed} too and the run exits 1. That is the
   * point: a study every cell of which is permanently refusing must not write an
   * empty manifest, render an empty sheet and exit 0.
   */
  skippedRefusalExhausted: number;
  /** Stale `out/.tmp/` entries removed at startup. */
  sweptPartials: number;
  /**
   * Cells whose failure could not even be **recorded** — the second write threw
   * too. Surfaced loudly rather than swallowed; see {@link recordCellFailure}.
   *
   * **Binding: `unrecordedFailures > 0` means the run failed.** Such a cell may
   * have been billed and left no row at all, so it is invisible to `failed`,
   * which folds over what was written. A run that reported exit 0 here would be
   * the exact loss the rule "nothing paid for is lost to an uncaught
   * throw" exists to prevent, surviving to the last step. It is therefore
   * **counted inside {@link RunSummary.failed}** as well as reported here, so
   * an exit status derived from `failed` alone is already correct.
   */
  unrecordedFailures: number;
}

// ---------------------------------------------------------------------------
// Internal shapes
// ---------------------------------------------------------------------------

/** One (subject, arm) pair, resolved as far as anything replicate-independent goes. */
interface PreparedPair extends ReplicatedPair {
  arm: ResolvedArm;
  subject: SubjectConfig;
  descriptor: EndpointDescriptor;
  prompt: string;
  params: Record<string, unknown>;
  /** Ordered as sent: the `order` merge of the subject's and the shared references. */
  references: readonly ConfigReference[];
  /** `sha256(bytes)` per reference, ordered as sent. */
  referenceHashes: string[];
  replicates: number[];
  /** Memoised per replicate — obligation 1: one key per cell, computed once. */
  keys: Map<number, string>;
}

/** One cell of the cross-product, with its single `requestKey` and its probe. */
interface Cell {
  pair: PreparedPair;
  replicate: number;
  requestKey: string;
  ext: OutputExt;
  seed: number | null;
  /** The predicate, evaluated once at planning time and reused. */
  hit: boolean;
  reason: string;
}

// ---------------------------------------------------------------------------
// `run`
// ---------------------------------------------------------------------------

/**
 * One `run` invocation, end to end.
 *
 * The order of the phases below is fixed, not preference:
 *
 * 1. Sweep `out/.tmp/` (the call belongs to `run`).
 * 2. Load and validate the config (the load-time refusals).
 * 3. Apply `--arm` — **before** validation, so filtering to the runnable arms
 *    is how a study works around an unusable one.
 * 4. Prepare every pair: check inputs, hash reference bytes, merge by
 *    `order` and enforce the reference cap.
 * 5. Resolve replicate indices per pair — `-n` or `+N`.
 * 6. Build the cross-product and validate it **whole, before any call**:
 *    `E_KEY_COLLISION` over distinct triples.
 * 7. Print `N present, M to generate`.
 * 8. Dispatch, or print the dry run.
 */
export async function run(options: RunOptions): Promise<RunSummary> {
  const logger = options.logger ?? consoleLogger;
  const { studyDir } = options;
  const now = options.now ?? ((): Date => new Date());

  // `run` deletes stale `out/.tmp/` entries at startup. Ctrl-C
  // runs no `finally`, so orphaned partials are routine rather than
  // exceptional, and one left inside `out/objects/` would be swept into a
  // permanent LFS object by the next `keep`.
  //
  // **A dry run lists rather than sweeps.** "`run` sweeps stale `out/.tmp/`
  // entries at startup — except under `--dry-run`, which lists them instead",
  // because deleting is not "sending nothing" and a dry run fired while a real
  // run is in flight would delete that run's live partials.
  const dryRun = options.dryRun === true;
  const stale = dryRun ? listStalePartials(studyDir) : sweepStalePartials(studyDir);
  logger.log(
    dryRun
      ? `out/.tmp: would sweep ${String(stale.length)} stale partial(s) — a dry run deletes nothing`
      : `out/.tmp: swept ${String(stale.length)} stale partial(s)`,
  );

  const resolved = await loadRunConfig(
    studyDir,
    options.importModule === undefined ? {} : { importModule: options.importModule },
  );

  const arms = selectArms(resolved, options.arms);
  // An arm whose whole cost column will read blank is something to
  // learn **before** spending. This runs after `--arm` selection so it speaks
  // only about the arms this invocation will actually run, and before anything
  // is prepared or sent.
  warnMissingPricingInputs({ resolved, arms, logger });
  const pairs = preparePairs({ studyDir, resolved, arms });

  // One set of replicate indices for the whole cross-product, so two
  // arms of one subject can never land on different indices.
  const wanted = resolveReplicates({
    studyDir,
    pairs,
    // The `+N` probe is bounded at `config.replicates + N`. `-n` and `+N`
    // together are a usage error `cli.ts` refuses, so whenever `+N` is in
    // play this value **is** `config.replicates`.
    replicateCount: options.replicates ?? resolved.config.replicates,
    addReplicates: options.addReplicates ?? 0,
  });
  for (const pair of pairs) {
    pair.replicates = [...wanted];
  }

  const cells = buildCrossProduct(pairs).map((slot) => makeCell(studyDir, slot.pair, slot.replicate));
  assertNoKeyCollision(cells);

  const present = cells.filter((cell) => cell.hit).length;
  const toGenerate = cells.length - present;
  logger.log(`${String(present)} present, ${String(toGenerate)} to generate`);

  if (dryRun) {
    printDryRun(cells, logger);
    return emptySummary({ dryRun: true, present, toGenerate, swept: 0 });
  }

  // When there is nothing to generate it adds `use +N for more` and exits 0 —
  // **but it still records a `cached` row per cell first.** The early exit is
  // a shortcut past *calling*, never past the manifest. So the message is
  // printed and `dispatch` runs anyway, writing the full manifest of `cached`
  // rows: a run that wrote no rows would leave the sheet unable to render the
  // study.
  if (toGenerate === 0) logger.log('use +N for more');

  return await dispatch({ options, logger, now, cells, present, toGenerate, swept: stale.length });
}

// ---------------------------------------------------------------------------
// `--arm`
// ---------------------------------------------------------------------------

/**
 * The `--arm a,b`: restrict the cross-product to the named `armId`s,
 * **applied before validation**, so filtering to the runnable arms is how a
 * study works around an arm whose cap is unpublished. An unknown id is a usage
 * error (exit 2) raised before the cross-product exists.
 */
export function selectArms(
  resolved: ResolvedRunConfig,
  armIds: readonly string[] | undefined,
): readonly ResolvedArm[] {
  if (armIds === undefined || armIds.length === 0) return resolved.arms;

  const known = new Set(resolved.arms.map((entry) => entry.arm.id));
  const unknown = armIds.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new UsageError(
      `--arm names ${unknown.map((id) => `'${id}'`).join(', ')}, which no arm in run.config.ts ` +
        `carries. Known arms: ${[...known].join(', ')}.`,
    );
  }

  return resolved.arms.filter((entry) => armIds.includes(entry.arm.id));
}

// ---------------------------------------------------------------------------
// Load-time pricing warning
// ---------------------------------------------------------------------------

/** What {@link warnMissingPricingInputs} is handed. */
interface PricingWarningInput {
  resolved: ResolvedRunConfig;
  /** The arms this invocation will run — after `--arm` selection. */
  arms: readonly ResolvedArm[];
  logger: RunLogger;
}

/**
 * Warns, **before any call**, about an arm whose cost column will read blank
 * because a pricing input its endpoint requires is not on the request.
 *
 * "A missing pricing input yields `costUsd: null` … **But it must
 * not be silent.** `run` emits `W_NO_PRICING_INPUT` at load time, naming the arm
 * and the missing param — an arm whose whole cost column will read blank is
 * something to learn before spending, not after."
 *
 * Every warning is `W_`-prefixed, names a condition rather than an exit, and
 * never ends a run — which is what keeps warnings outside the closed
 * exit-code table. The lenient read has three of its own; an undeclared `W_`
 * code is a gap to report exactly as an undeclared `E_` code is.
 *
 * Three properties are deliberate:
 *
 * - **It is a warning, not a refusal.** It returns nothing, changes no exit
 *   code and stops nothing; a study may legitimately accept a blank cost
 *   column, and `costUsd: null` stays a supported manifest value.
 * - **It reads the *composed* params**, `{...arm.params, ...subject.params}`, because a
 *   subject may be what supplies the resolution — warning off `arm.params` alone would
 *   fire on a study that prices perfectly well.
 * - **It fires only for a declared, missing pricing input**, so an arm that
 *   prices fine is never mentioned. `price()` returning `null` is not a usable
 *   signal here: it cannot be told apart from "the vendor did not bill", which
 *   is why the requirement is declared on the descriptor instead.
 *
 * One line per (arm, param) rather than per (arm, subject, param): a study with
 * nine subjects would otherwise print nine identical warnings, and a warning
 * printed nine times is one nobody reads. Where only some subjects are missing
 * it, the line says so and names them.
 */
function warnMissingPricingInputs(input: PricingWarningInput): void {
  const { resolved, arms, logger } = input;
  const subjects = resolved.config.subjects;

  for (const { arm, descriptor } of arms) {
    /** Subject ids missing this param, per param, in declaration order. */
    const missing = new Map<string, string[]>();
    for (const subject of subjects) {
      for (const name of missingPricingParams(descriptor, resolveParams(arm, subject))) {
        missing.set(name, [...(missing.get(name) ?? []), subject.id]);
      }
    }

    for (const [name, subjectIds] of missing) {
      const where =
        subjectIds.length === subjects.length
          ? 'every row of this arm'
          : `the rows for subject(s) ${subjectIds.map((id) => `'${id}'`).join(', ')}`;
      logger.warn(
        `W_NO_PRICING_INPUT: arm '${arm.id}' (${descriptor.id}) sets no '${name}' in params, and ` +
          `this endpoint's price() needs it — costUsd will be null for ${where}. The run proceeds: ` +
          'a blank cost column is a supported outcome, not a failure. Set it in the arm (or the ' +
          'subject) params to price the run.',
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Preparation — inputs, hashes, the `order` merge and the cap
// ---------------------------------------------------------------------------

interface PrepareInput {
  studyDir: string;
  resolved: ResolvedRunConfig;
  arms: readonly ResolvedArm[];
}

/**
 * Everything about a cell that does not depend on its replicate index: the
 * prompt, the composed `params`, the reference sequence and its hashes.
 *
 * The input checks and the cap check both run **here**, over every pair,
 * before a single call. Cap and collision validation cover the whole resolved
 * cross-product so one bad arm aborts the run rather than failing a cell
 * mid-flight, and every input is checked before it is used, because an LFS
 * pointer would silently produce a wrong key for every cell and generate a
 * whole study from pointer text.
 *
 * Reference **hashes are memoised per file**, so a study whose nine references
 * are shared across subjects hashes each file once rather than once per cell.
 */
function preparePairs(input: PrepareInput): PreparedPair[] {
  const { studyDir, resolved, arms } = input;
  const hashes = new Map<string, string>();
  const pairs: PreparedPair[] = [];

  // The *text* input check, before the first `prompt()` call below.
  // The reason is a whole-study money path: the style anchor
  // is concatenated into `prompt`, `prompt` is inside `requestKey`, so an
  // LFS-pointer anchor "would silently produce a wrong key for every cell and
  // generate 48 paid objects from pointer text, with nothing in the design
  // detecting it".
  checkTextInputs(studyDir);

  for (const [subjectIndex, subject] of resolved.config.subjects.entries()) {
    for (const [armIndex, arm] of arms.entries()) {
      // `resolveReferences` does the `order` merge **and** enforces the cap,
      // raising `E_CAP_UNKNOWN` / `E_CAP_EXCEEDED` before anything is sent.
      const references = resolveReferences<ConfigReference>({
        descriptor: arm.descriptor,
        subjectReferences: subject.references,
        sharedReferences: resolved.config.sharedReferences,
        referenceCapOverride: arm.arm.referenceCapOverride,
        armId: arm.arm.id,
        subjectId: subject.id,
      });

      pairs.push({
        subjectIndex,
        armIndex,
        arm,
        subject,
        descriptor: arm.descriptor,
        prompt: resolved.config.prompt(subject, arm.arm),
        params: resolveParams(arm.arm, subject),
        references,
        referenceHashes: references.map((reference) =>
          hashReference(studyDir, reference.file, hashes),
        ),
        replicates: [],
        keys: new Map<number, string>(),
      });
    }
  }

  return pairs;
}

/**
 * The text-input check over the study's text inputs.
 *
 * **`in/**\/*.txt` is the sanctioned over-approximation.**
 * The check is for text inputs the config reads, and which files an
 * arbitrary `prompt` closure reads is undecidable — the closure is ordinary
 * TypeScript. So this walk is a deliberate over-approximation matching the `.gitattributes`
 * exclusion: the same extension rule governs both, so a file that is
 * LFS-excluded is a file that is pointer-checked.
 *
 * The consequence is the reason the `.txt` requirement is
 * load-bearing rather than tidiness: **a `.md` anchor is missed by both** — it
 * stays LFS-tracked *and* this walk never looks at it. The check therefore
 * covers every `.txt` input and nothing else, by design, and a study
 * that ignores the extension rule is back on the whole-study money path
 * with this check green.
 *
 * A missing `in/` is not a failure: the minimum axis lengths admit a
 * study with one subject carrying no references at all. **Every other
 * `readdir` failure rethrows.** A bare `catch` here would be far worse than it
 * looks: `readdirSync(dir, {recursive: true})` throws `EACCES` for the *whole
 * call* when a single subdirectory is unreadable, so one bad directory would
 * silently disable this check for the entire study — and then an LFS-pointer
 * anchor produces "a wrong key for every cell and 48 paid objects from pointer
 * text", which is why the check exists.
 */
function checkTextInputs(studyDir: string): void {
  const inputs = path.join(studyDir, 'in');

  let entries: Dirent[];
  try {
    entries = readdirSync(inputs, { recursive: true, withFileTypes: true });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException | null)?.code === 'ENOENT') return;
    throw cause;
  }

  for (const entry of entries) {
    // Directories are listed too, and a directory named `notes.txt` would
    // otherwise be refused at exit 3 with "it does not exist, or is not a
    // regular file" — a false statement about something that plainly exists.
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.txt')) continue;
    checkTextInput(path.join(entry.parentPath, entry.name));
  }
}

/**
 * What `out/.tmp/` holds, without deleting it — the dry run's half of the
 * startup sweep. Mirrors `sweepStalePartials`'s own tolerance of an absent
 * directory: a study that has never run has no scratch.
 */
function listStalePartials(studyDir: string): string[] {
  try {
    return readdirSync(path.join(studyDir, ...TMP_DIR));
  } catch (error) {
    if (isAbsent(error)) return [];
    throw error;
  }
}

/**
 * One reference file's `sha256(bytes)`, checked before it is
 * hashed. The bytes, never the path or the role — a study that renames a file
 * must still hit the cache.
 */
function hashReference(studyDir: string, file: string, memo: Map<string, string>): string {
  const absolute = path.join(studyDir, file);
  const cached = memo.get(absolute);
  if (cached !== undefined) return cached;

  checkReferenceInput(absolute);
  const hash = hashReferenceBytes(readFileSync(absolute));
  memo.set(absolute, hash);
  return hash;
}

// ---------------------------------------------------------------------------
// `-n` and `+N`
// ---------------------------------------------------------------------------

interface ReplicateInput {
  studyDir: string;
  pairs: readonly PreparedPair[];
  /**
   * `-n N` when it was passed, else `config.replicates` — the range `-n`
   * ensures exists, and the value the frontier bound reads.
   *
   * Those are one field rather than two because **`-n N` and `+N` together
   * are a usage error, exit 2**, owned by `cli.ts`. Whenever `+N` is in play
   * this therefore *is* `config.replicates`, which is what the
   * `config.replicates + N` says literally.
   */
  replicateCount: number;
  addReplicates: number;
}

/**
 * The replicate indices **every** cell wants. Indices start at 0.
 *
 * `-n N` means *ensure replicates 0…N-1 exist* — the whole range is emitted and
 * the cache predicate decides which of them cost anything, which is what
 * refills a deleted middle replicate.
 *
 * `+N` means *add N beyond the existing run*, from **a single global
 * frontier**, not a per-cell probe. The frontier `F` is one past the highest
 * replicate index present for **any** cell in the resolved cross-product,
 * probed upward from 0 and bounded at `config.replicates + N`; `+N` then
 * generates `F … F+N-1` for **every** cell, at a cost of N calls per cell.
 *
 * The frontier is global because a per-cell probe puts two arms of one subject
 * on **different replicate indices** whenever one of them has a hole, and both
 * the matched-pairs guarantee and the sheet's row-and-column layout assume a
 * cell's replicates line up across arms.
 *
 * **There is no backfill.** The probe walks the whole bounded range and takes
 * *one past the highest present index*, rather than stopping at the first absent
 * one: with a hole at 0 and 1–3 present, `F` is 4 and `+1` generates 4, leaving
 * the hole where it is. A deleted middle replicate is refilled by `-n`, which is
 * the command for it.
 *
 * **`-n` and `+N` together never reach here.** The pair is a **usage error,
 * exit 2**, refused by `cli.ts` before the runner is called — "one is a
 * target and the other a delta … letting one silently win is precisely the
 * class of ambiguity" to remove. So the frontier's bound is `replicateCount +
 * addReplicates`, which is the `config.replicates + N` literally.
 */
function resolveReplicates(input: ReplicateInput): number[] {
  const { replicateCount, addReplicates } = input;
  if (addReplicates <= 0) {
    return Array.from({ length: replicateCount }, (_unused, index) => index);
  }

  const start = globalFrontier(input);
  return Array.from({ length: addReplicates }, (_unused, index) => start + index);
}

/**
 * The frontier `F`: one past the highest replicate index present for
 * **any** cell, probing upward from 0 and bounded at `config.replicates + N`.
 *
 * `some` short-circuits per index, so one present cell settles that index — the
 * frontier is a property of the cross-product, never of the cell that happens to
 * be probed first.
 */
function globalFrontier(input: ReplicateInput): number {
  const bound = input.replicateCount + input.addReplicates;
  let frontier = 0;
  for (let index = 0; index < bound; index += 1) {
    if (input.pairs.some((pair) => probeCell(input.studyDir, pair, index).hit)) {
      frontier = index + 1;
    }
  }
  return frontier;
}

// ---------------------------------------------------------------------------
// Cells, keys and the collision check
// ---------------------------------------------------------------------------

/**
 * One cell's `requestKey`, memoised on the pair — **obligation 1**: the key is
 * computed once and reused by the collision check, the cache probe,
 * `deriveSeed` and the filename, rather than being derived in four places that
 * can drift.
 */
function cellKey(pair: PreparedPair, replicate: number): string {
  const memo = pair.keys.get(replicate);
  if (memo !== undefined) return memo;

  const key = requestKey({
    endpoint: pair.descriptor.id,
    prompt: pair.prompt,
    referenceHashes: pair.referenceHashes,
    params: pair.params,
    replicate,
  });
  pair.keys.set(replicate, key);
  return key;
}

/**
 * The predicate for one cell.
 *
 * It is deliberately **not** timed. A `cached` row's `ms` is **0**: "a cache
 * hit's real cost is the disk read, and recording it would put noise in a field
 * whose purpose is comparing generation latency".
 */
function probeCell(
  studyDir: string,
  pair: PreparedPair,
  replicate: number,
): { hit: boolean; reason: string } {
  const probe = probeObject({
    studyDir,
    requestKey: cellKey(pair, replicate),
    ext: pair.descriptor.outputExt,
  });
  return { hit: probe.hit, reason: probe.reason };
}

function makeCell(studyDir: string, pair: PreparedPair, replicate: number): Cell {
  const key = cellKey(pair, replicate);
  const probe = probeCell(studyDir, pair, replicate);

  return {
    pair,
    replicate,
    requestKey: key,
    ext: pair.descriptor.outputExt,
    // The seed derives from the key, which is why the key excludes it. `null` where the
    // descriptor cannot carry one.
    seed: pair.descriptor.supportsSeed ? deriveSeed(key) : null,
    hit: probe.hit,
    reason: probe.reason,
  };
}

/**
 * The collision rule, run **after the cross-product and before any
 * call**: two *distinct* `(armId, subjectId, replicate)` triples producing the
 * same `requestKey` fail with `E_KEY_COLLISION`, naming both.
 *
 * Two arms differing only by label would otherwise share one cache entry and
 * render the same image in two columns — the failure the key design exists to
 * prevent. (Two arms sharing an *id* produce equal triples and are caught
 * earlier, at load, by `E_CONFIG_INVALID`.)
 */
function assertNoKeyCollision(cells: readonly Cell[]): void {
  const seen = new Map<string, Cell>();

  for (const cell of cells) {
    const existing = seen.get(cell.requestKey);
    if (existing === undefined) {
      seen.set(cell.requestKey, cell);
      continue;
    }
    throw new MediaLabError(
      'E_KEY_COLLISION',
      `${describeCell(existing)} and ${describeCell(cell)} hash to the same requestKey ` +
        `${cell.requestKey}. Labels are excluded from the key by design, so two arms differing only by ` +
        'id would share one cache entry and render one image in two columns. Change what the arms ' +
        'actually send — the endpoint, the params or the prompt — or drop one.',
    );
  }
}

function describeCell(cell: Cell): string {
  return `arm '${cell.pair.arm.arm.id}', subject '${cell.pair.subject.id}', replicate ${String(cell.replicate)}`;
}

// ---------------------------------------------------------------------------
// `--dry-run`
// ---------------------------------------------------------------------------

/**
 * Resolve, hash references, print every request with its cache
 * status, send nothing, and write **no manifest and no `runId`**.
 *
 * "One `run` invocation produces exactly one `runId`, **except `--dry-run`,
 * which produces none** — it writes no manifest and no run directory, so
 * there is nothing for a `runId` to name". Nothing here writes to `out/`.
 *
 * Roles are printed because `--dry-run` output is one of the
 * two places the role enum is used — the other being the config itself.
 */
function printDryRun(cells: readonly Cell[], logger: RunLogger): void {
  for (const cell of cells) {
    const status = cell.hit ? 'hit' : `miss (${cell.reason})`;
    logger.log(
      `[dry-run] ${describeCell(cell)} — ${cell.pair.descriptor.id} — cache ${status} — ` +
        `key ${cell.requestKey} — seed ${cell.seed === null ? 'n/a' : String(cell.seed)}`,
    );
    for (const [index, reference] of cell.pair.references.entries()) {
      logger.log(
        `            reference ${String(index + 1)}: ${reference.file} [${reference.role}] ` +
          `order ${String(reference.order)} sha256 ${cell.pair.referenceHashes[index] ?? '?'}`,
      );
    }
    logger.log(`            params: ${JSON.stringify(cell.pair.params)}`);
    logger.log(`            prompt: ${cell.pair.prompt}`);
  }
  logger.log('[dry-run] nothing was sent and no runId was allocated.');
}

// ---------------------------------------------------------------------------
// Dispatch — the cell loop
// ---------------------------------------------------------------------------

interface DispatchInput {
  options: RunOptions;
  logger: RunLogger;
  now: () => Date;
  cells: readonly Cell[];
  present: number;
  toGenerate: number;
  swept: number;
}

/**
 * The cell loop, at the constant concurrency of 4.
 *
 * Per cell, in this order and for these reasons:
 *
 * 1. **The cache predicate**, always first. A hit is recorded as a
 *    `cached` row and never skipped, even when the budget is long exhausted —
 *    otherwise a truncation splits the study across sheets.
 * 2. **`refusalExhausted`**: a key whose refusal ceiling was reached in an
 *    earlier run is skipped unless `--retry-refused`, or a permanently-refusing
 *    cell re-pays the full ceiling on every run, forever. The skip **writes a
 *    row** so the study stays visible and the run exits 1.
 * 3. **`remaining()`**, non-consuming, before the cell is *prepared*, so
 *    an exhausted budget costs no reference uploads.
 * 4. **Upload, memoised per (file, run)** — 54 uploads for the first
 *    study rather than 432.
 * 5. **Submit**, which spends the budget itself and owns the retry ladders.
 */
async function dispatch(input: DispatchInput): Promise<RunSummary> {
  const { options, logger, now, cells } = input;
  const { studyDir } = options;
  const runId = generateRunId(now);
  const budget = createCallBudget(options.maxCalls ?? DEFAULT_MAX_CALLS);
  const uploads = new Map<string, Promise<string>>();
  const written: ManifestRecord[] = [];
  const provenance = readProvenance(studyDir);
  // The two counts. The cross-run one is read **once, before any
  // dispatch**, so this run's own rows can never be counted into the total it
  // is compared against — that is the double-count the split exists to avoid.
  // `--retry-refused` overrides the skip, never the count.
  const crossRun = refusalSkip(studyDir, logger);
  const skipKeys = options.retryRefused === true ? new Set<string>() : crossRun.keys;

  let remaining = 0;
  let skippedRefusalExhausted = 0;
  let unrecordedFailures = 0;
  /**
   * The keys whose failure could not be recorded. Kept as a **set of keys**
   * rather than counted alongside the fold, so `failed` counts each cell at
   * most once: a cell can both leave a failing row behind (attempt 1 written)
   * and then fail to record attempt 2 — `ENOSPC` arriving between two appends
   * is the ordinary way — and adding two independent counts would report one
   * cell as two failures.
   */
  const unrecordedKeys = new Set<string>();

  const write = (record: ManifestRecord): void => {
    appendManifestRecord({ studyDir, runId, record });
    written.push(record);
  };

  const submissionOrder = createSubmissionOrder(cells.length);
  const processCell = async (
    cell: Cell,
    index: number,
    markProgress: (progress: CellProgress) => void,
  ): Promise<void> => {
    if (cell.hit) {
      write(cachedRecord({ cell, runId, provenance, at: now() }));
      submissionOrder.skip(index);
      return;
    }

    if (skipKeys.has(cell.requestKey)) {
      // A key skipped for `refusalExhausted` **gets its own record** —
      // `outcome: "refused"`, `attempts: 0`, `refusalExhausted: true`,
      // `costUsd: null`. Without the row, a study every cell of which is
      // permanently refusing writes an empty manifest, renders an empty sheet
      // and exits 0. It **is not a `cached` row and must not fold as one**,
      // so it folds as the failure it is and the run exits 1.
      skippedRefusalExhausted += 1;
      write(refusalExhaustedRecord({ cell, runId, provenance, at: now() }));
      logger.warn(
        `skipped ${describeCell(cell)}: a previous run exhausted its refusal ceiling. ` +
          'Pass --retry-refused to attempt it again.',
      );
      submissionOrder.skip(index);
      return;
    }

    if (budget.remaining() === 0) {
      remaining += 1;
      submissionOrder.skip(index);
      return;
    }

    const dispatched = await submitCell({
      cell,
      provider: options.provider,
      budget,
      studyDir,
      uploads,
      index,
      submissionOrder,
    });
    if (dispatched === null || dispatched.result.attempts.length === 0) {
      // Two ways to arrive here, both expected:
      //
      // - `submitCell` re-checked `remaining()` at the upload boundary and
      //   found it spent, so nothing was uploaded.
      // - The budget refused the first `take()`, so no call was made.
      //
      // Either way: no manifest record, counted once in the remainder, and
      // **never** marked `refusalExhausted` — the next run must not skip a key
      // that was never really tried.
      remaining += 1;
      return;
    }

    recordAttempts({
      cell,
      dispatched,
      runId,
      provenance,
      now,
      write,
      studyDir,
      markProgress,
      priorRefusals: crossRun.priorRefusals.get(cell.requestKey) ?? 0,
    });
  };

  await inParallel(cells, async (cell, index) => {
    // Obligation 4 — the top-level per-cell catch. A mid-run I/O fault *after a
    // paid call* must reach the fold as that cell's `error` outcome rather
    // than losing the whole run to an uncaught throw. This is not
    // an exit-3 condition; exit 3 means refused to start.
    //
    // The cell's progress travels out of `processCell` so the fallback record
    // can say what is true rather than what is convenient. Two things ride on
    // it: when the object reached the store and only the *record* failed, the
    // cell is an `ok` — writing `error` would fold a run to exit 1 over a cell
    // whose image is on disk and serves from cache next run; and the row must
    // carry the real `attempts`, `billableUnits` and `costUsd`, because an
    // `ok` row wins the fold and a lying one is worse than no row at all.
    let progress: CellProgress | null = null;
    try {
      await processCell(cell, index, (fact) => {
        progress = fact;
      });
    } catch (cause) {
      submissionOrder.skip(index);
      const failed = recordCellFailure({
        cell,
        cause,
        progress,
        runId,
        provenance,
        at: now(),
        write,
        logger,
      });
      unrecordedFailures += failed;
      if (failed > 0) unrecordedKeys.add(cell.requestKey);
    }
  });

  const folded = [...foldManifest(written).values()];
  const failed =
    folded.filter(
      (record) =>
        FAILURE_OUTCOMES.includes(record.outcome) && !unrecordedKeys.has(record.requestKey),
    ).length + unrecordedKeys.size;

  if (remaining > 0) {
    logger.log(
      `--max-calls reached: ${String(remaining)} request(s) not started. ` +
        'In-flight calls completed and were recorded; re-run to continue.',
    );
  }
  if (skippedRefusalExhausted > 0) {
    logger.log(
      `${String(skippedRefusalExhausted)} key(s) skipped as refusalExhausted; ` +
        'pass --retry-refused to attempt them.',
    );
  }

  if (unrecordedFailures > 0) {
    logger.error(
      `${String(unrecordedFailures)} cell(s) failed with no manifest record at all. The run is a ` +
        'failure and anything billed for those cells has no provenance.',
    );
  }

  return {
    runId,
    dryRun: false,
    present: input.present,
    toGenerate: input.toGenerate,
    generated: folded.filter((record) => record.outcome === 'ok').length,
    cached: folded.filter((record) => record.outcome === 'cached').length,
    failed,
    remaining,
    truncated: remaining > 0,
    skippedRefusalExhausted,
    sweptPartials: input.swept,
    unrecordedFailures,
  };
}

/** The failing folded outcomes — the ones that make a run exit 1. */
const FAILURE_OUTCOMES: readonly Outcome[] = ['refused', 'rate-limited', 'error'];

/**
 * Runs `worker` over `cells` at the constant concurrency, **in
 * order**: each worker takes the next unclaimed cell.
 *
 * Order is what makes the truncation property hold. `remaining()` decreases
 * monotonically, so once a cell is skipped for an exhausted budget every later
 * cell is too — the cells that landed are a prefix of the subject → replicate
 * → arm sequence, and every replicate before the truncation point is whole.
 */
async function inParallel(
  cells: readonly Cell[],
  worker: (cell: Cell, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const take = async (): Promise<void> => {
    while (next < cells.length) {
      const index = next;
      const cell = cells[index];
      next += 1;
      if (cell !== undefined) await worker(cell, index);
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, cells.length) }, take));
}

interface SubmitInput {
  cell: Cell;
  provider: Provider;
  budget: CallBudget;
  studyDir: string;
  uploads: Map<string, Promise<string>>;
  index: number;
  submissionOrder: SubmissionOrder;
}

interface SubmissionOrder {
  acquire: (index: number) => Promise<void>;
  release: (index: number) => void;
  skip: (index: number) => void;
}

/**
 * Serialises only the instant a prepared cell enters `Provider.submit`.
 * Uploads and accepted generations remain concurrent; the gate exists solely
 * so asynchronous preparation cannot let a later cell consume `--max-calls`
 * before an earlier cell in the cross-product.
 */
function createSubmissionOrder(size: number): SubmissionOrder {
  let next = 0;
  const completed = new Set<number>();
  const waiting = new Map<number, () => void>();

  const advance = (): void => {
    while (next < size && completed.has(next)) {
      completed.delete(next);
      next += 1;
    }
    waiting.get(next)?.();
  };

  const release = (index: number): void => {
    if (index < next || completed.has(index)) return;
    waiting.delete(index);
    completed.add(index);
    advance();
  };

  return {
    acquire: async (index): Promise<void> => {
      if (index < next) return;
      await new Promise<void>((resolve) => {
        waiting.set(index, resolve);
        advance();
      });
    },
    release,
    skip: release,
  };
}

/**
 * How far one cell got before a throw — what the fallback record must say to be
 * true rather than merely present.
 *
 * It is reported **immediately before each attempt row is written**, so it
 * survives a failure of that very write. Without it the fallback row carried
 * `attempts: 0` and null cost, which is reserved for the cache-hit row,
 * alongside `billableUnits: null, costUsd: null` — and once the row also
 * carries `outcome: 'ok'` it *wins* the last-wins fold, so `show` would report
 * a paid cell as free and attempt-less. That is precisely the provenance
 * destruction the second fold exception exists to prevent, arriving through a
 * row type the exception does not cover. So the reduced row must carry the
 * real `attempts`, `billableUnits`, `costUsd` and `accepted`, and never
 * `attempts: 0`.
 */
interface CellProgress {
  /** The cumulative count — the attempt whose row was being written. */
  attempts: number;
  billableUnits: number | null;
  costUsd: number | null;
  /** The cumulative wall-clock for the key in this run, upload included. */
  ms: number;
  /** Did fal accept the request into the queue, and therefore bill it? */
  accepted: boolean;
  /**
   * Did the object reach the store?
   *
   * It no longer decides the *outcome* — an `ok` row never carries an `error`, so
   * a cell that could not record itself is an `error` row whatever became of its
   * bytes. It decides what the row **says**: an operator needs to know the image
   * is on disk and will serve from cache.
   */
  stored: boolean;
}

/** What one dispatched cell produced — the request **as sent**, and the result. */
interface DispatchedCell {
  /**
   * The request the provider was actually handed. It is carried out rather than
   * rebuilt because `descriptor.price()` reads `referenceUrls.length`: two of
   * the five descriptors bill per input, so pricing a *reconstructed* request
   * with an empty reference array understates the bill by a real amount.
   */
  request: ProviderRequest;
  result: ProviderResult;
  /** Wall-clock spent uploading, which the `ms` explicitly includes. */
  uploadMs: number;
}

/**
 * Prepares and submits one cell: uploads its references (memoised per file for
 * the whole run) and hands the provider the request. Returns
 * `null` when the budget was spent before the upload began.
 *
 * `upload()` takes no budget — the ceiling counts *generation* requests, and
 * nine reference uploads per subject would otherwise exhaust it before a single
 * image. The provider spends the budget itself, once per generation request
 * including retries, and owns the retry ladders (`fal.ts`).
 *
 * **`remaining()` is re-checked here, immediately before the upload loop, and
 * that is where it stops.** The caller already pre-checked it, but the check is
 * non-consuming, so between that check and this line up to `CONCURRENCY - 1`
 * other cells can have spent the budget. Re-checking at the last statement
 * before the money-adjacent work shrinks the window to the await boundary; it
 * **cannot** close it.
 *
 * No amount of care closes it, and **no reservation primitive may be added**
 * — one would reopen the seam for a bounded waste of *free* uploads, and
 * uploads do not count against the ceiling by deliberate design (nine per
 * subject would otherwise exhaust it before a single image). The residual is
 * accepted rather than outstanding.
 */
async function submitCell(input: SubmitInput): Promise<DispatchedCell | null> {
  const { cell, studyDir, uploads } = input;
  if (input.budget.remaining() === 0) return null;

  const uploadStarted = Date.now();
  const referenceUrls = await Promise.all(
    cell.pair.references.map(async (reference) => {
      const absolute = path.join(studyDir, reference.file);
      const memo = uploads.get(absolute);
      if (memo !== undefined) return await memo;

      // A rejection is **not** memoised: the uploaded URL is,
      // and caching the failure instead would make one transient fault on a
      // shared reference fail every later cell that uses it — in the first
      // study, nine shared references means one flaky upload records the whole
      // 48-cell run as `error`, with no ladder in `fal.ts`'s `upload` to
      // recover. Deleting the entry lets a later cell try again.
      const pending = input.provider
        .upload(readFileSync(absolute), path.basename(absolute))
        .catch((cause: unknown) => {
          uploads.delete(absolute);
          throw cause instanceof Error ? cause : new Error(String(cause));
        });
      uploads.set(absolute, pending);
      return await pending;
    }),
  );

  const request: ProviderRequest = {
    descriptor: cell.pair.descriptor,
    prompt: cell.pair.prompt,
    referenceUrls,
    params: cell.pair.params,
    seed: cell.seed,
  };

  const uploadMs = Date.now() - uploadStarted;
  await input.submissionOrder.acquire(input.index);
  if (input.budget.remaining() === 0) {
    input.submissionOrder.release(input.index);
    return null;
  }

  let pending: Promise<ProviderResult>;
  try {
    // Calling the provider starts its synchronous `budget.take()` prelude. The
    // next cell is released immediately afterwards, so generation and polling
    // stay concurrent while the first budget spend remains in cell order.
    pending = input.provider.submit(request, input.budget);
  } finally {
    input.submissionOrder.release(input.index);
  }
  return { request, result: await pending, uploadMs };
}

// ---------------------------------------------------------------------------
// The records
// ---------------------------------------------------------------------------

/** The two provenance fields every record carries. */
interface Provenance {
  /** `media-lab@<gitSha of the tool checkout>`. */
  tool: string;
  /** The sha of the study repo at run time. */
  gitSha: string;
}

function readProvenance(studyDir: string): Provenance {
  return {
    tool: `media-lab@${gitSha(path.resolve(import.meta.dirname, '..'))}`,
    gitSha: gitSha(studyDir),
  };
}

/**
 * The `HEAD` sha of the repository containing `dir`, or `unknown`.
 *
 * It degrades rather than refusing: a study directory outside a repository is a
 * provenance gap, not a precondition failure, and the exit-3 table is
 * closed at thirteen codes with no row for it. Refusing to run — or throwing
 * mid-run — over a missing sha would discard paid calls for a field nothing
 * downstream joins on (`log` joins on the `Run:` trailers, not `gitSha`).
 */
function gitSha(dir: string): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

interface RecordBase {
  cell: Cell;
  runId: string;
  provenance: Provenance;
  at: Date;
}

/**
 * The fields every record of one cell shares, with the outcome supplied by
 * the caller. The outcome is a parameter rather than something the caller
 * spreads over afterwards because `ManifestRecord` carries the unknown-field
 * index signature, and `Omit`-ing a single key from an index-signature type
 * erases every named field with it — a spread of that would type-check as
 * `{[k: string]: unknown}` and silently stop asserting that a record carries
 * the declared fields.
 */
function baseRecord(input: RecordBase, outcome: Outcome): ManifestRecord {
  const { cell } = input;
  return {
    outcome,
    // The `v`, taken from `output.ts`'s single declaration rather than
    // restated here: the reader that warns `W_UNKNOWN_VERSION` and the writer
    // that stamps the field must not be able to disagree. It became 2
    // when `accepted` and `error` were added, and `output.ts` owns
    // that constant.
    v: MANIFEST_VERSION,
    tool: input.provenance.tool,
    gitSha: input.provenance.gitSha,
    runId: input.runId,
    requestKey: cell.requestKey,
    endpoint: cell.pair.descriptor.id,
    armId: cell.pair.arm.arm.id,
    subjectId: cell.pair.subject.id,
    replicate: cell.replicate,
    prompt: cell.pair.prompt,
    params: cell.pair.params,
    referenceHashes: [...cell.pair.referenceHashes],
    seed: cell.seed,
    file: `${OBJECTS_DIR.join('/')}/${cell.requestKey}.${cell.ext}`,
    billableUnits: null,
    costUsd: null,
    ms: 0,
    attempts: 0,
    refusalExhausted: false,
    // `accepted` answers "did fal accept this request into the queue, and
    // therefore bill it". The base is `false` because the base is the shape of a
    // row for which **no request was made** — a `cached` row and the
    // `refusalExhausted` skip row. `output.ts`'s cost summary classifies on it,
    // so a default of `true` would report every free row as billed-with-unknown-
    // cost. Every attempt row overrides it from `attempt.accepted`.
    accepted: false,
    // `null` on `ok` and on `cached`.
    error: null,
    at: input.at.toISOString(),
  };
}

/**
 * The cache-hit row: `outcome: "cached"`, `attempts: 0`, `billableUnits:
 * null`, `costUsd: null` — and **`accepted: false`, `ms: 0` and `error:
 * null`**, every one of which {@link baseRecord} already carries. The
 * predicate probe's wall-clock is not recorded as `ms`: *"`ms: 0` is honest
 * rather than absent: a cache hit's real cost is the disk read, and recording
 * it would put noise in a field whose purpose is comparing generation
 * latency."*
 *
 * `refusalExhausted` stays `false`: a key resolved from the store exhausted
 * nothing in this run.
 */
function cachedRecord(input: RecordBase): ManifestRecord {
  return baseRecord(input, 'cached');
}

/**
 * The row for a key skipped because an earlier run exhausted
 * its refusal ceiling: `outcome: "refused"`, `attempts: 0`,
 * `refusalExhausted: true`, `costUsd: null` — every one of which `baseRecord`
 * already carries except the outcome and the flag.
 *
 * It exists "for the same reason a cache hit does": without it a study every
 * cell of which is permanently refusing writes an empty manifest, renders an
 * empty sheet and exits 0. It **is not a `cached` row and must not fold as
 * one** — so it carries `refused`, folds as a failure, and takes the run to
 * exit 1.
 *
 * **The row's synthetic fields are fixed**: *"A `cached` row and a
 * `refusalExhausted` skip row each carry `accepted: false`, `ms: 0` and
 * `error: null` — no request was made, so no wall-clock is attributable and
 * nothing was billed."* So there is no `error` string carrying the reason and
 * the `--retry-refused` escape hatch. The row is identified by `outcome:
 * 'refused'` with `attempts: 0` and `refusalExhausted: true`, which no
 * attempt row can produce; the operator learns the reason from the warning
 * `dispatch` logs beside it, which is prose for a human rather than a field a
 * fold has to interpret.
 *
 * `accepted: false` and `billableUnits: null` follow from the same sentence, and
 * the "unknown cost" definition then classifies the row as *unbilled* rather
 * than as unpriced spend — which is what keeps a run of cheap skips from reading
 * as a run of unknown money.
 */
function refusalExhaustedRecord(input: RecordBase): ManifestRecord {
  return { ...baseRecord(input, 'refused'), refusalExhausted: true };
}

interface RecordAttemptsInput {
  cell: Cell;
  dispatched: DispatchedCell;
  runId: string;
  provenance: Provenance;
  now: () => Date;
  write: (record: ManifestRecord) => void;
  studyDir: string;
  /** Called once per attempt, **before** that attempt's row is written. */
  markProgress: (progress: CellProgress) => void;
  /**
   * The cross-run refusal total for this key **before this run** —
   * every refusal, `accepted: true` ones included ({@link refusalSkip}).
   */
  priorRefusals: number;
}

/**
 * One record per attempt, plus the write ordering.
 *
 * `ms` is cumulative for the key within this run **including the upload**, so
 * the first record carries the upload's wall-clock plus the first attempt's
 * and each later one adds its own; `attempts` is cumulative and therefore 1
 * on the first record.
 *
 * `refusalExhausted` is `false` on every record but the last of an exhausted
 * key, and **it has two independent sufficient conditions** —
 * conflating them is what broke this twice:
 *
 * 1. **The in-run ladder**, `fal.ts`'s `isRefusalExhausted`: the full refusal
 *    attempt count of refusals with `accepted: false`, within this cell. It is
 *    imported rather than re-derived — one definition of the rule, not two — and
 *    is never true where `submit` returned early on an exhausted budget, because
 *    that path returns `{attempts: []}` and never reaches here.
 * 2. **The cross-run marker**: every refusal for this key across every run
 *    ({@link refusalSkip}) **plus this run's**, reaching the same ceiling. The
 *    prior half is read once before dispatch and this run's half is counted from
 *    the attempts in hand, so one run's refusals are never counted into both.
 *
 * Only (1) sees the in-run ladder, and only (2) can see a refusal that arrives
 * **after an accepted submit** — in a terminal status body or at the result
 * endpoint. It is `accepted: true`, and nothing re-submits it, so the ladder
 * terminates after a single attempt and can never reach a ceiling of 3. Without
 * (2) such a cell re-pays a real, billed generation *every run, forever*.
 *
 * The flag is set only on a **`refused`** last attempt. A later `ok` does not
 * erase cumulative refusal history, but it is not itself a refused row and its
 * object is served by the cache before skip evaluation. If that object is later
 * deleted, the cumulative marker again forbids a paid attempt.
 *
 * The provider ladder's ceiling over "refusals that were not accepted" cannot
 * be evaluated from an `Attempt` carrying only an outcome. That is why there
 * is an `Attempt.accepted`: so `isRefusalExhausted` counts only `accepted:
 * false` refusals while this runner's independent cumulative marker counts
 * every refused row. `accepted` also tells a billed failure from a free one
 * (the "unknown cost").
 *
 * The final `ok` attempt is where the money is: its bytes are stripped
 * and handed **already stripped** to the object writer, which never sees provider
 * bytes. A failure in either step reclassifies the cell as `error` while
 * keeping the attempt's `billableUnits` and `costUsd`, so the record still says
 * what the run was charged for.
 */
function recordAttempts(input: RecordAttemptsInput): void {
  const { cell } = input;
  const { request, result, uploadMs } = input.dispatched;
  // The two counts, both evaluated here and neither substituted for the other.
  const ladderExhausted = isRefusalExhausted(result);
  const refusalsThisRun = result.attempts.filter(
    (attempt) => attempt.outcome === 'refused',
  ).length;
  const crossRunExhausted = input.priorRefusals + refusalsThisRun >= REFUSAL_CEILING;

  let cumulativeMs = uploadMs;
  for (const [index, attempt] of result.attempts.entries()) {
    cumulativeMs += attempt.ms;
    const last = index === result.attempts.length - 1;

    let outcome: Outcome = attempt.outcome;
    // Bounded here because this string is the **vendor's**: `attempt.error`
    // carries whatever fal put in a response body. `error` is
    // un-droppable by record reduction and separately bounded at construction.
    let failure: string | null = attempt.error === null ? null : boundedError(attempt.error);

    if (last && attempt.outcome === 'ok') {
      const problem = storeObject(input.studyDir, cell, attempt);
      if (problem !== null) {
        outcome = 'error';
        failure = boundedError(problem);
      }
    }

    const record: ManifestRecord = {
      ...baseRecord(
        { cell, runId: input.runId, provenance: input.provenance, at: input.now() },
        outcome,
      ),
      billableUnits: attempt.billableUnits,
      // The field is `descriptor.price(request, billableUnits)` — and
      // *`request`* means the one that was sent. Two of the five descriptors
      // bill per input: `seedream` adds $0.0045 for every reference after the
      // first, and `flux-2/flash` with a null `billableUnits` (a supported
      // state) prices the input megapixels from the reference count. Pricing a
      // reconstructed request with an empty reference array silently deletes
      // that half of the bill, so the request as sent is threaded through from
      // `submitCell` rather than rebuilt.
      //
      // `costUsd` is `null` on any non-`ok` attempt **unless `billableUnits` is
      // present**. Two descriptors — `gpt-image-2` and `nano-banana-pro` —
      // price from request parameters alone, so pricing a failed attempt fal
      // never billed inflates the run total by roughly one image price *per
      // failed attempt*, and a refusal is the common case. Where fal did bill
      // for a failure the header says so, and that number is priced and kept.
      //
      // The test is `attempt.outcome`, never the possibly-reclassified
      // `outcome` above: a strip or write failure over an `ok` response is a
      // failure to *keep* an image fal already generated and billed, and
      // nulling its cost would hide real spend rather than stop imaginary
      // spend.
      costUsd:
        attempt.outcome === 'ok' || attempt.billableUnits !== null
          ? cell.pair.descriptor.price(request, attempt.billableUnits)
          : null,
      ms: cumulativeMs,
      attempts: index + 1,
      refusalExhausted:
        last && attempt.outcome === 'refused' && (ladderExhausted || crossRunExhausted),
      // Carried through from the seam, never re-derived. It is what makes
      // the "unknown cost" definition work — an `accepted: false` refusal cost
      // nothing and is not unpriced spend.
      accepted: attempt.accepted,
      // "The attempt's error message; null on ok and cached". Always written,
      // never spread in conditionally, so a reader never has to tell an
      // absent field from a null one.
      error: failure,
    };

    // Before the write, never after: a throw from `write` must leave the
    // catch-all knowing what this attempt cost.
    input.markProgress({
      attempts: record.attempts,
      billableUnits: record.billableUnits,
      costUsd: record.costUsd,
      ms: record.ms,
      accepted: attempt.accepted,
      stored: outcome === 'ok',
    });
    input.write(record);
  }
}

/**
 * Strips and stores one `ok` attempt's bytes. Returns `null` on
 * success, or the message for the cell's `error` outcome.
 *
 * **A stripping failure discards the bytes.** The unstripped provider bytes
 * are **not** retained for diagnosis, because retaining them anywhere under
 * `out/` would put an unstripped object inside the tree handed to a blind
 * grader — defeating the guarantee stripping exists to provide. The manifest
 * record and the container's own error are the diagnosis.
 *
 * This function holds that by construction and the tests assert it: the only
 * bytes that ever reach a filesystem call are `stripMetadata`'s **return
 * value**, so a throw from `stripMetadata` writes nothing at all, and a throw
 * from `writeObject` leaves at most an already-stripped `.partial` that the next
 * `run` sweeps. No quarantine directory is invented, and none may be.
 */
function storeObject(studyDir: string, cell: Cell, attempt: Attempt): string | null {
  if (attempt.bytes === null) {
    return 'the provider reported ok with no bytes; the response was already billed and nothing was stored.';
  }

  try {
    // Strip before write, always: stripping after the write would let the
    // size-and-magic predicate certify — and the cache serve — an unstripped
    // object, while a byte-level assertion still passed.
    const stripped = stripMetadata({ bytes: attempt.bytes, ext: cell.ext });
    writeObject({ studyDir, requestKey: cell.requestKey, ext: cell.ext, bytes: stripped });
    return null;
  } catch (cause) {
    return (
      `the response was already billed, but it could not be stored: ${errorMessage(cause)}. ` +
      'The unstripped bytes were discarded and are retained nowhere under out/, so ' +
      'nothing is in the object store for this key and a re-run will pay again.'
    );
  }
}

/**
 * How much of a fault's message any record this module writes may carry.
 *
 * **This is a bound on what goes *into* the field, not a reduction of the
 * record** — and the distinction is the whole point. The droppable list is
 * declared **exhaustive** (`prompt`, `params`, `referenceHashes`), so `error`
 * may never appear in `reducedFields`; an irreducible record "cannot arise"
 * because `arm.id`, `subject.id` and `endpoint` are capped at 64 UTF-8 bytes.
 *
 * The cap is measured after UTF-8 encoding, includes the marker, and never
 * splits a code point. That keeps ASCII and multibyte vendor errors under the
 * same on-disk ceiling.
 */
const MAX_RECORDED_ERROR_BYTES = 512;
const ERROR_ELLIPSIS = '…';

/**
 * One error string, bounded at the source (see {@link MAX_RECORDED_ERROR_BYTES}).
 *
 * The elision is **visible in the value itself** rather than in `reducedFields`:
 * the reduction vocabulary is closed and `error` is not part of it, so saying
 * so there would widen a list declared exhaustive. A reader sees
 * the marker in the field it belongs to, and every fold, cost summary and
 * failure predicate keeps working unchanged.
 */
function boundedError(message: string): string {
  const encoder = new TextEncoder();
  const encoded = encoder.encode(message);
  if (encoded.byteLength <= MAX_RECORDED_ERROR_BYTES) return message;

  const marker = encoder.encode(ERROR_ELLIPSIS);
  let end = MAX_RECORDED_ERROR_BYTES - marker.byteLength;
  while (end > 0 && (encoded[end] ?? 0) >= 0x80 && (encoded[end] ?? 0) < 0xc0) end -= 1;
  return `${new TextDecoder('utf8', { fatal: true }).decode(encoded.subarray(0, end))}${ERROR_ELLIPSIS}`;
}

interface CellFailureInput extends RecordBase {
  cause: unknown;
  /** How far the cell got, or `null` when it threw before its first attempt row. */
  progress: CellProgress | null;
  write: (record: ManifestRecord) => void;
  logger: RunLogger;
}

/**
 * Records a cell that threw — obligation 4's catch-all — and returns 1 when
 * even *that* could not be written.
 *
 * **The outcome is always `error`**, even when the object had already reached
 * the store: *"`error` is `null` on every `ok` and every `cached` row,
 * without exception. A row that needs to explain itself is not an `ok` row;
 * **reclassify it rather than annotating it**."* `outcome` is the failure
 * predicate, not `error`, and the reclassification is what makes `outcome`
 * right. A cell that could not be recorded failed on a mid-run I/O fault,
 * which is "that cell's `error` outcome … through the ordinary fold, which is
 * exit 1", explicitly not an exit-3 condition. So `error` it is — the outcome
 * for exactly this, carrying its message.
 *
 * **The consequence, which is now a tested property rather than a footnote:**
 * that branch used to turn a would-be exit 1 into exit 0, and no longer does. A
 * run whose object reached the store but whose manifest write threw is a
 * **failure**, and `dispatch` folds it into `failed`. The trade is
 * deliberate — the row is a true statement about the *record*, and the image on
 * disk is still served from cache by the next run's predicate, which is
 * where its `cached` row would come from were it not for the second fold
 * exception. That exception keeps this `error` row winning the cross-run fold
 * for the key, so `show` reports the recording failure rather than a free row
 * for a paid image; the object is not lost, only its provenance is honest about
 * having gone missing.
 *
 * **The record is never elided**: *"a paid cell with no row is invisible to
 * `sheet`, to the fold, to the exit status and to `show`."* The reduction is
 * exact — every identity and accounting field is **always** written, only
 * `prompt`, `params` and `referenceHashes` may be dropped, and
 * `reducedFields` names what went.
 *
 * **`output.ts` owns the reduction**; this function owns the honesty of the row
 * it hands over. So there is no local elision here: the record is built once,
 * carrying the real `attempts`, `billableUnits`, `costUsd` and `accepted` from
 * the throw site, and the writer reduces it if it must. `attempts: 0` is never
 * written for a cell that attempted — it is the shape reserved for the
 * synthetic rows, it wins the last-wins fold, and it would report a paid cell
 * as free.
 *
 * **There is no second write with a shorter message.** That retry existed to
 * answer `ManifestRecordTooLargeError` by truncating `error` and naming the
 * truncation in `reducedFields` — which is forbidden, since the droppable list
 * is declared exhaustive and `error` is not on it. The message is bounded at the
 * source instead ({@link boundedError}), so the retry would have re-written a
 * byte-identical record and thrown a byte-identical error. Every throw therefore
 * goes straight to the loud path.
 *
 * The residual, recorded rather than hidden: when the record cannot be written
 * at all the object may sit in the store with **no row**, and the *next* run
 * writes it a `cached` row with `attempts: 0` and null cost — a paid cell
 * reading as free, permanently. It is counted in `unrecordedFailures`, folded
 * into `failed`, and reported rather than papered over.
 */
function recordCellFailure(input: CellFailureInput): number {
  const message = boundedError(errorMessage(input.cause));
  const progress = input.progress;
  const record: ManifestRecord = {
    ...baseRecord(input, 'error'),
    // The `attempts` is "cumulative count including this attempt — so 1 on the
    // first record", and `attempts: 0` is reserved for the synthetic rows. The
    // real count and the real money are carried from the throw site; a cell
    // that threw before its first attempt row genuinely made no attempt, and
    // that case alone records 0.
    attempts: progress?.attempts ?? 0,
    billableUnits: progress?.billableUnits ?? null,
    costUsd: progress?.costUsd ?? null,
    ms: progress?.ms ?? 0,
    accepted: progress?.accepted ?? false,
    // The object's fate is stated in the message rather than in the outcome:
    // whether the image is on disk decides what an operator does next, and the
    // outcome enum has no room for "recorded badly, image fine".
    error: boundedError(
      progress?.stored === true
        ? `${message} — the object did reach the object store, so the next run serves it from cache; ` +
          'only this record failed to be written (a row that needs to explain itself is ' +
          'not an ok row).'
        : message,
    ),
  };

  try {
    input.write(record);
    return 0;
  } catch (cause) {
    return reportUnrecorded(input, message, cause);
  }
}

/**
 * The loud path: a cell that failed and whose failure could not be written at
 * all. Returns 1 so `dispatch` folds it into `failed` — a billed cell with no
 * row is invisible to every later surface, so it must not be invisible to the
 * exit status too.
 */
function reportUnrecorded(input: CellFailureInput, message: string, cause: unknown): number {
  input.logger.error(
    `UNRECORDED FAILURE: ${describeCell(input.cell)} failed with "${message}" and could not be ` +
      `written to the manifest either ("${errorMessage(cause)}"). If a call was made for this cell it ` +
      'was billed and there is no record of it.',
  );
  return 1;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

// ---------------------------------------------------------------------------
// `refusalExhausted`
// ---------------------------------------------------------------------------

/**
 * The **cross-run skip marker** — the second of the two counts, and
 * the one that decides whether a key is skipped **before it is dispatched**.
 *
 * *"The **in-run ladder** counts only `accepted: false` refusals, because
 * nothing is re-submitted after acceptance. The **cross-run skip marker**
 * counts **every** refusal for that key across every run, read from the
 * manifests via `readManifest()`, and sets `refusalExhausted` when that total
 * reaches the refusal ceiling."*
 *
 * The two are not interchangeable: a cell whose refusal always arrives
 * **after an accepted submit** is
 * `accepted: true`, so nothing re-submits it and the in-run ladder
 * terminates after **one** attempt — it can never reach an in-run ceiling of 3.
 * With only that count, such a cell **re-pays a real, billed generation every
 * run, forever**, which is verbatim the failure `refusalExhausted` exists to
 * prevent, arriving through the one refusal class the ladder cannot see. Three
 * runs now mark it and later runs skip it.
 *
 * Read with **no `runId`**, so it spans every run in the study,
 * in `runId` order.
 *
 * Three boundaries the count deliberately holds:
 *
 * - **A synthetic skip row is not a refusal.** The `refusalExhausted` skip row
 *   carries `attempts: 0` because no request was made; counting it would let the
 *   marker feed itself. Only rows with `attempts > 0` — a real attempt against
 *   the vendor — count.
 * - **A key the budget refused is never counted**, because the provider has
 *   `submit` return `{attempts: []}` and this module to write **no record**
 *   for it. "The next run must not skip a key that was never really tried" is
 *   held by there being nothing on disk to count.
 * - **A success or cache hit never erases refusal history.** The cache predicate
 *   still runs before this skip, so an object that remains present is served
 *   without spend. If that object is later deleted, the cumulative marker
 *   forbids another paid attempt once the refusal ceiling has been reached.
 */
interface RefusalSkip {
  /** Keys the cross-run count (or an earlier run's own mark) says to skip. */
  keys: Set<string>;
  /** Refusal attempts recorded for each key **before this run** — the cross-run total so far. */
  priorRefusals: Map<string, number>;
}

function refusalSkip(studyDir: string, logger: RunLogger): RefusalSkip {
  const records = readManifest(studyDir, undefined, { warn: logger.warn });

  const priorRefusals = new Map<string, number>();
  const exhausted = new Set<string>();
  const ordered = records
    .map((record, index) => ({ record, index, time: Date.parse(record.at) }))
    .sort((left, right) => {
      const byTime =
        (Number.isNaN(left.time) ? 0 : left.time) -
        (Number.isNaN(right.time) ? 0 : right.time);
      return byTime === 0 ? left.index - right.index : byTime;
    });
  for (const { record } of ordered) {
    if (record.outcome !== 'refused' || record.attempts <= 0) continue;
    const count = (priorRefusals.get(record.requestKey) ?? 0) + 1;
    priorRefusals.set(record.requestKey, count);
    if (record.refusalExhausted === true || count >= REFUSAL_CEILING) {
      exhausted.add(record.requestKey);
    }
  }

  const keys = new Set<string>();
  for (const key of exhausted) {
    if ((priorRefusals.get(key) ?? 0) >= REFUSAL_CEILING) keys.add(key);
  }

  return { keys, priorRefusals };
}

/**
 * The refusal ceiling — **3 total attempts**, imported from `fal.ts`
 * rather than restated, so the in-run ladder and the cross-run marker are
 * bounded by one number rather than by two that can drift apart.
 */
const REFUSAL_CEILING: number = ATTEMPT_CEILINGS.refused;

// ---------------------------------------------------------------------------
// Summaries
// ---------------------------------------------------------------------------

function emptySummary(input: {
  dryRun: boolean;
  present: number;
  toGenerate: number;
  swept: number;
}): RunSummary {
  return {
    runId: null,
    dryRun: input.dryRun,
    present: input.present,
    toGenerate: input.toGenerate,
    generated: 0,
    cached: 0,
    failed: 0,
    remaining: 0,
    truncated: false,
    skippedRefusalExhausted: 0,
    sweptPartials: input.swept,
    unrecordedFailures: 0,
  };
}
