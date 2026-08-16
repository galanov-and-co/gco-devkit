/**
 * `sheet` — the emitter behind contract §1's
 * `media-lab sheet <runId> [--blind [--allow-mixed-format]] [--study DIR]`
 * (plan steps 4.5, 4.12 and 4.13). The nesting in that synopsis is normative:
 * `--allow-mixed-format` is meaningful only inside `--blind`, and `cli.ts`
 * refuses the combination §1's exit-2 row names.
 *
 * It reads one run and writes the review surface's data files. It never calls a
 * provider, never mutates a manifest, and never touches `out/grades.jsonl` —
 * the sheet is regenerated rather than updated, and grades survive because
 * `requestKey` is content-derived (contract §7).
 *
 * Four ideas carry this module, and each is a correction of a defect with real
 * money or a real blinding failure behind it:
 *
 * 1. **`ok` and `cached` render identically.** Contract §6 records a row per
 *    cell resolved from cache precisely so the sheet can show the whole study
 *    after the ordinary loop edit — change one arm's `params` and re-run, and
 *    the untouched arm's cells are all `cached`. A viewer that distinguished
 *    them would render the arms-as-columns comparison as one live column beside
 *    one greyed one, which is the comparison the surface exists for, destroyed.
 *    So `hasObject` is a **boolean** derived from both outcomes plus §5's cache
 *    predicate, and `outcome` never reaches the blind manifest at all.
 * 2. **Blind mode is an allowlist, not a substitution.** {@link blindItem}
 *    constructs a fresh object from contract §7's six named fields. A
 *    subtractive implementation — copy the record, delete the identity fields —
 *    leaks every field §6 adds later, and §6 has already added `accepted`,
 *    `error`, `reducedFields` and `refusalExhausted` since the first draft of
 *    this design. A test asserting the *absence* of six named fields passes
 *    green on all four of those leaks; the allowlist cannot.
 * 3. **Column and row order are permuted in blind mode, and only there.** With
 *    arms in fixed columns the position *is* a stable arm label a grader learns
 *    within a screen, so hiding the header alone is theatre (decisions §9). The
 *    permutation is drawn per invocation through an injectable
 *    {@link EmitSheetOptions.random} seam so the property — that the draw is
 *    independent of config order — is testable over many draws rather than by
 *    one two-arm emission that is the identity half the time.
 * 4. **The sighted column order comes from `run.config.ts`, never from the
 *    manifest.** `run.ts` dispatches cells in config order but appends records
 *    at *completion* time at concurrency 4, so manifest line order is
 *    completion order and first-seen order is a race. A config that fails to
 *    load falls back to lexicographic order with a warning rather than killing
 *    the command: `sheet` is read-only, and a study whose config has since been
 *    edited into an invalid state still has objects on disk worth grading.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { probeObject } from './cache.js';
import type { RunConfig } from './config.js';
import { foldManifest, readManifest } from './output.js';
import type { ManifestRecord } from './output.js';
import { RUN_ID_PATTERN } from './types.js';
import type { Outcome, OutputExt } from './types.js';

/**
 * The manifest `outcome` values this emitter recognises — contract §8's
 * `Outcome = AttemptOutcome | 'cached'`, as a runtime set.
 *
 * It exists so {@link sheetItem} can read `outcome` as defensively as every
 * other field: §6's lenient read hands back a record missing a field on an
 * older `v`, and the type says the emitted item always carries one.
 */
const OUTCOMES: readonly Outcome[] = ['ok', 'cached', 'refused', 'rate-limited', 'error'];

// ---------------------------------------------------------------------------
// The emitted files — contract §4
// ---------------------------------------------------------------------------

/** The `v` stamped on `manifest.json`, `manifest.blind.json` and `blind-key.json`. */
export const SHEET_VERSION = 1;

/** `out/`, the study's output root (contract §4). */
const OUT_DIR = 'out';

/** The flat object store the sheet's `<img src>` points into (contract §4). */
const OBJECTS_DIR = 'objects';

/**
 * The six files contract §4 lays out under `out/<runId>/`, and — for the three
 * that `sheet` emits in either mode — whether regeneration rewrites them.
 *
 * The split is the Definition of Done line: "Regenerating rewrites only
 * `manifest.json`, leaving `sheet.html` and `viewer.js` untouched when
 * present." It is not tidiness. `viewer.js` is where a maintainer's local
 * debugging edits live during a grading session, and `sheet.html` may carry a
 * hand-added stylesheet; clobbering either on every regeneration would make
 * `sheet` a command you cannot run while working.
 */
export const SHEET_FILES = {
  manifest: 'manifest.json',
  blindManifest: 'manifest.blind.json',
  page: 'sheet.html',
  blindPage: 'sheet.blind.html',
  viewer: 'viewer.js',
  blindKey: 'blind-key.json',
} as const;

/**
 * Contract §7's blind allowlist, named once so the emitter and a reader of this
 * file agree on what "exactly six keys" means.
 *
 * It is documentation and a runtime cross-check, **never** the mechanism:
 * {@link blindItem} constructs its object from six literal properties, so the
 * type checker enforces the shape even if this array drifts. A `pick(record,
 * BLIND_ITEM_FIELDS)` implementation would be the subtractive design in
 * disguise — it would silently widen the moment someone appended a field here.
 *
 * The cross-check is {@link assertBlindShape}, which every blind emission runs
 * over every constructed item **before anything is written**. Without it this
 * array is a name that asserts nothing: the type checker only proves
 * `BlindSheetItem`'s six properties are *present*, and `BlindSheetItem` is
 * itself the thing a future §7 field would be added to. A key set that
 * disagrees with this list is a blind manifest nobody ratified, and the cheap
 * moment to notice is before the file exists.
 */
export const BLIND_ITEM_FIELDS: readonly string[] = [
  'requestKey',
  'file',
  'armToken',
  'subjectToken',
  'replicate',
  'hasObject',
];

/**
 * Contract §4's `manifest-src` line, which is the **only** difference between
 * `sheet.html` and `sheet.blind.html`:
 *
 * ```html
 * <script type="application/json" id="manifest-src">"manifest.json"</script>
 * ```
 *
 * One template, two files, one `viewer.js` serving both. The pattern is
 * deliberately anchored on the `id` rather than on the string `"manifest.json"`
 * alone — a bare string replace would also rewrite the word wherever the page
 * mentions it in prose or in a comment, and a blind page that fetches the
 * sighted manifest is not blind at all.
 */
const MANIFEST_SRC_PATTERN =
  /(<script\b[^>]*\bid=["']manifest-src["'][^>]*>)\s*"manifest\.json"\s*(<\/script>)/iu;

// ---------------------------------------------------------------------------
// The emitted shapes
// ---------------------------------------------------------------------------

/** One folded cell as the sighted page reads it. */
export interface SheetItem {
  requestKey: string;
  /** `../objects/<requestKey>.<ext>`, relative to the run directory (contract §4). */
  file: string;
  armId: string;
  subjectId: string;
  replicate: number;
  /** See {@link deriveHasObject} — a boolean, never the `outcome` enum. */
  hasObject: boolean;
  endpoint: string;
  prompt: string;
  params: Record<string, unknown>;
  seed: number | null;
  outcome: Outcome;
  costUsd: number | null;
  billableUnits: number | null;
  ms: number;
  attempts: number;
  error: string | null;
}

/**
 * One folded cell as the **blind** page reads it — contract §7's allowlist,
 * exactly: "each record emits exactly `{ requestKey, file, armToken,
 * subjectToken, replicate, hasObject }` and **every other field is omitted**".
 */
export interface BlindSheetItem {
  requestKey: string;
  /**
   * `../objects/<requestKey>.<ext>`. The **stem** is a content hash and carries
   * no identity; the **extension** is descriptor-derived and therefore stable
   * per arm in a mixed-format study — a known open item, see {@link blindItem}.
   */
  file: string;
  armToken: string;
  subjectToken: string;
  replicate: number;
  hasObject: boolean;
}

/** `manifest.json`. */
export interface SheetManifest {
  v: number;
  runId: string;
  blind: false;
  /** Column order — the config's arm order (see {@link orderIds}). Never permuted. */
  arms: string[];
  /** Row-group order — the config's subject order. Never permuted. */
  subjects: string[];
  /** Ascending. */
  replicates: number[];
  items: SheetItem[];
}

/** `manifest.blind.json`. */
export interface BlindSheetManifest {
  v: number;
  runId: string;
  blind: true;
  /** Permuted column order, **tokens only**. */
  arms: string[];
  /** Permuted row order, **tokens only**. */
  subjects: string[];
  replicates: number[];
  items: BlindSheetItem[];
}

/**
 * `blind-key.json` — the token → identity mapping, written beside the blind
 * manifest and **never fetched by the page**. It exists so a maintainer can
 * unblind *after* grading; putting it in the page would make blind mode a
 * viewer-side toggle over data that is already present, which is the design
 * contract §7 rules out.
 */
export interface BlindKey {
  v: number;
  runId: string;
  arms: Record<string, string>;
  subjects: Record<string, string>;
  /**
   * The extension leak contract §7 makes `--allow-mixed-format` opt into, or
   * `null` on an emission whose arms all share one `outputExt`.
   *
   * **It is recorded rather than merely printed** because a terminal warning is
   * gone by the time the grading is read: this file is what a maintainer opens
   * to unblind, which is exactly the moment the question "could the grader have
   * grouped the columns without knowing the models?" has to be answerable. A
   * blind pass whose result is read months later cannot depend on someone
   * remembering a line of stderr.
   */
  mixedFormat: MixedFormatDisclosure | null;
}

/** What `blind-key.json` records when `--allow-mixed-format` was used. */
export interface MixedFormatDisclosure {
  /** The flag that admitted it — named, so the file says how it got here. */
  allowedBy: '--allow-mixed-format';
  /** `armId` → the extension every cell of that column carries. */
  extensions: Record<string, OutputExt>;
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/**
 * `sheet` was given a `runId` that names no directory under `out/`.
 *
 * **Contract §1's exit table names this case: exit 2, "a usage error — … or an
 * argument naming nothing (a `runId` with no run directory)".** Exit 0 would
 * emit an empty `manifest.json` into a freshly created directory for a run that
 * never happened, and the operator would open a blank page and conclude the
 * *run* failed; exit 1 is defined on a run's folded outcome; §1's exit-3 table
 * is closed at thirteen codes and none covers it. `cli.ts` performs the mapping;
 * this class is what makes the case nameable from a library that must never
 * decide an exit status.
 */
export class UnknownRunError extends Error {
  readonly runId: string;

  constructor(message: string, runId: string) {
    super(message);
    this.name = 'UnknownRunError';
    this.runId = runId;
  }
}

/**
 * `sheet --blind` was asked to blind a run whose arms span more than one
 * `outputExt`, without `--allow-mixed-format`.
 *
 * **Contract §7 fixes this refusal, and it is the one leak the allowlist cannot
 * close.** §7 admits `file` into the six allowlisted fields; §4 fixes `file` as
 * `out/objects/<requestKey>.<ext>`; §8 makes `<ext>` descriptor-derived and
 * non-uniform — `png` for three candidates, `jpg` for two. The *stem* is a
 * content hash and leaks nothing. The *extension* is not the stem: in a study
 * whose arms span both formats, every cell of one column ends `.jpg` and every
 * cell of another `.png`, which is a stable per-column grouping of exactly the
 * class §7 bans `outcome` for — visible in the page source, in the `<img src>`
 * of every frame, and to a grader who views source once.
 *
 * No emitter change closes it: an extensionless path breaks a static server's
 * MIME typing, and a second copy under a uniform extension contradicts §4's
 * single flat store. So the tool **declines to produce a comparison it cannot
 * make valid** — the same posture `referenceCap: 'unknown'` takes — and the
 * study opts in knowingly with `--allow-mixed-format`, which proceeds, prints
 * the leak, and records it in `blind-key.json` as a property of that emission.
 *
 * It reaches §1's exit 2 through `cli.ts`, which is what §7 specifies.
 */
export class MixedFormatBlindError extends Error {
  /** `armId` → the extension every cell of that column carries. */
  readonly extensions: Readonly<Record<string, OutputExt>>;

  constructor(message: string, extensions: Readonly<Record<string, OutputExt>>) {
    super(message);
    this.name = 'MixedFormatBlindError';
    this.extensions = extensions;
  }
}

// ---------------------------------------------------------------------------
// Emission
// ---------------------------------------------------------------------------

/** What {@link emitSheet} is handed. */
export interface EmitSheetOptions {
  /** The resolved study directory (contract §1's `--study` resolution). */
  studyDir: string;
  /** The run to render (contract §3). */
  runId: string;
  /** `--blind`. Defaults to `false`. */
  blind?: boolean;
  /**
   * `--allow-mixed-format` (contract §7) — consulted **only** under `--blind`,
   * because a sighted emission names its arms in its own column heads and has
   * no blinding for the extension to leak from.
   *
   * That is a statement about what this option *means*, **not** a licence for a
   * caller to pass it without `blind: true`. §1's exit-2 row makes that
   * combination a usage error, and `cli.ts` refuses it from argv alone — before
   * the study is resolved, before the config is loaded, and before this emitter
   * is reached at all. A silently inert flag is the defect §1 makes
   * `--retry-refused=false` an error to avoid: the operator believes a
   * guarantee is in force.
   */
  allowMixedFormat?: boolean;
  /**
   * The study's loaded config, supplying the **sighted** arm and subject order.
   *
   * Passed in rather than loaded here because `loadRunConfig` is asynchronous
   * and this emitter is not — and because the CLI is where a config that no
   * longer loads becomes a warning instead of a refusal. `null` means "could not
   * be loaded", and the order falls back to lexicographic.
   */
  config?: RunConfig | null;
  /**
   * The permutation's source of randomness, defaulting to `Math.random`.
   *
   * A seam rather than a constant seed: blind mode must draw a **fresh**
   * permutation per invocation, so the property a test needs to establish is
   * distributional — every permutation appears across many draws, independent
   * of config order — and that is only assertable if the test can drive the
   * draws. Never read outside blind mode.
   */
  random?: () => number;
  /** Where warnings go. Defaults to `console.warn`. */
  warn?: (message: string) => void;
}

/** What one emission did — the caller prints it, and a test asserts on it. */
export interface EmitSheetResult {
  blind: boolean;
  /** Absolute paths written or rewritten by this invocation. */
  written: string[];
  /**
   * Absolute paths that were **already present and left untouched** — the
   * viewer assets, per the Definition of Done. Never the manifest, which is
   * always rewritten.
   */
  preserved: string[];
  /** How many folded cells the manifest carries. */
  itemCount: number;
}

/** `<study>/out/<runId>` — one run's directory (contract §4). */
export function runOutDir(studyDir: string, runId: string): string {
  return path.join(studyDir, OUT_DIR, runId);
}

/**
 * Emits one run's review surface (plan steps 4.5, 4.12, 4.13).
 *
 * Always rewrites the manifest — `manifest.json`, or `manifest.blind.json` plus
 * `blind-key.json` under `--blind`. Writes the page and `viewer.js` **only when
 * absent**, so regeneration during a grading session cannot clobber a
 * maintainer's local edits.
 */
export function emitSheet(options: EmitSheetOptions): EmitSheetResult {
  const warn = options.warn ?? ((message: string): void => {
    console.warn(message);
  });
  const isBlind = options.blind === true;

  // **The shape gate runs before the filesystem probe, and the order is the
  // whole point.** `runOutDir` is a bare `path.join`, so a `runId` that is not
  // contract §3's shape resolves wherever it likes — and two of those places
  // exist, so an existence-only gate lets the emission through:
  //
  // - `runId: 'objects'` lands on the study's own object store. Contract §4's
  //   `.gitattributes` is `out/objects/** filter=lfs`, and §4 guarantees
  //   manifests, grades and the sheet are "excluded by construction: neither
  //   pattern matches them". Writing `manifest.json`, `sheet.html` and
  //   `viewer.js` in there makes that guarantee false — Phase 5's `keep` then
  //   commits three text files as LFS objects, and a clone without
  //   `git lfs pull` gets pointer files where the viewer should be. It is one
  //   tab-completion away from a real runId in the same directory.
  // - `runId: '../..'` writes outside the study tree entirely.
  //
  // The pattern is imported rather than restated: §3's shape has exactly one
  // definition in this package, and a second copy here is a second thing to get
  // wrong. `UnknownRunError` is the right refusal because it is the same answer
  // — this `runId` names no run — reaching §1's exit 2 through `cli.ts`.
  if (!RUN_ID_PATTERN.test(options.runId)) {
    throw new UnknownRunError(
      `\`${options.runId}\` is not a runId. Contract §3 fixes the shape as ` +
        'YYYYMMDD-HHMMSS-<6 lowercase hex>, e.g. 20260815-142233-a91f3c; check the directories ' +
        'under out/. Anything else is a path segment that would send the emission somewhere ' +
        'that is not a run directory — out/objects/ is LFS-tracked by contract §4, and the ' +
        'sheet, the manifest and the viewer are text that must never be.',
      options.runId,
    );
  }

  const runDir = runOutDir(options.studyDir, options.runId);
  if (!existsSync(runDir)) {
    throw new UnknownRunError(
      `no run directory at ${runDir}. \`sheet\` renders a run that already exists; it never creates one. ` +
        'Check the runId against the directories under out/ — a --dry-run allocates none (contract §3).',
      options.runId,
    );
  }

  const records = readManifest(options.studyDir, options.runId, { warn });
  const folded = [...foldManifest(records).values()];

  const items = folded.map((record) => sheetItem(record, options.studyDir));
  const armIds = orderIds(
    unique(items.map((item) => item.armId)),
    options.config?.arms.map((arm) => arm.id) ?? null,
  );
  const subjectIds = orderIds(
    unique(items.map((item) => item.subjectId)),
    options.config?.subjects.map((subject) => subject.id) ?? null,
  );
  const replicates = unique(items.map((item) => item.replicate)).sort((a, b) => a - b);

  mkdirSync(runDir, { recursive: true });
  const written: string[] = [];
  const preserved: string[] = [];

  if (isBlind) {
    // **Before the permutation, before the token assignment, and before any
    // write** — contract §7's refusal is a precondition on the emission, not a
    // note attached to its output. A run directory left holding a blind
    // manifest and a `blind-key.json` from a refused emission is exactly the
    // half-blinded artefact the refusal exists to prevent.
    const disclosure = mixedFormatDisclosure(items, armIds, options.allowMixedFormat === true, warn);

    const random = options.random ?? Math.random;
    const arms = blindAxis(armIds, random);
    const subjects = blindAxis(subjectIds, random);

    const blindItems = items.map((item) => blindItem(item, arms.tokenOf, subjects.tokenOf));
    for (const item of blindItems) assertBlindShape(item);

    const manifest: BlindSheetManifest = {
      v: SHEET_VERSION,
      runId: options.runId,
      blind: true,
      arms: arms.order,
      subjects: subjects.order,
      replicates,
      items: blindItems,
    };
    const key: BlindKey = {
      v: SHEET_VERSION,
      runId: options.runId,
      arms: arms.identityOf,
      subjects: subjects.identityOf,
      mixedFormat: disclosure,
    };

    // **The page source is built before either write, so this arm is
    // all-or-nothing rather than nearly so.** `blindPageSource()` throws on a
    // template that has lost contract §4's `manifest-src` line, and with the
    // writes first that throw would leave `manifest.blind.json` and
    // `blind-key.json` on disk with no page to read them. That is not the
    // half-blinded artefact §7 forbids — the mixed-format refusal above still
    // runs before everything — but the doctrine that makes that ordering right
    // is the one this line makes true: nothing is written until every reason to
    // refuse has been evaluated.
    //
    // It is built **eagerly** and handed to `writeIfAbsent` as a resolved value,
    // not as a thunk, so the check cannot be skipped by the page already being
    // present. A run directory carrying a hand-edited `sheet.blind.html` costs
    // one unused template read; a corrupted template costs the experiment.
    const blindPage = blindPageSource();

    written.push(writeJson(path.join(runDir, SHEET_FILES.blindManifest), manifest));
    written.push(writeJson(path.join(runDir, SHEET_FILES.blindKey), key));
    record(writeIfAbsent(path.join(runDir, SHEET_FILES.blindPage), () => blindPage), written, preserved);
  } else {
    const manifest: SheetManifest = {
      v: SHEET_VERSION,
      runId: options.runId,
      blind: false,
      arms: armIds,
      subjects: subjectIds,
      replicates,
      items,
    };
    written.push(writeJson(path.join(runDir, SHEET_FILES.manifest), manifest));
    record(
      writeIfAbsent(path.join(runDir, SHEET_FILES.page), () => readViewerAsset(SHEET_FILES.page)),
      written,
      preserved,
    );
  }

  // `viewer.js` is emitted by **either** mode (contract §4): one viewer serves
  // both pages, and a blind-first grading session must not have to run the
  // sighted command to get a working page.
  record(
    writeIfAbsent(path.join(runDir, SHEET_FILES.viewer), () => readViewerAsset(SHEET_FILES.viewer)),
    written,
    preserved,
  );

  return { blind: isBlind, written, preserved, itemCount: items.length };
}

// ---------------------------------------------------------------------------
// The sighted item
// ---------------------------------------------------------------------------

/**
 * One folded manifest record as a sighted item.
 *
 * Every field is read defensively, because contract §6's lenient read returns
 * records that may be missing a field on an older `v` — the read has already
 * warned, and the sheet's job is to render what is there rather than to refuse
 * the whole study over one degraded row.
 */
function sheetItem(record: ManifestRecord, studyDir: string): SheetItem {
  const requestKey = typeof record.requestKey === 'string' ? record.requestKey : '';
  const ext = objectExt(record);

  return {
    requestKey,
    file: ext === null || requestKey === '' ? '' : `../${OBJECTS_DIR}/${requestKey}.${ext}`,
    armId: asString(record.armId),
    subjectId: asString(record.subjectId),
    replicate: typeof record.replicate === 'number' ? record.replicate : 0,
    hasObject: deriveHasObject(record, studyDir, requestKey, ext),
    endpoint: asString(record.endpoint),
    prompt: asString(record.prompt),
    params: isPlainObject(record.params) ? record.params : {},
    seed: typeof record.seed === 'number' ? record.seed : null,
    outcome: asOutcome(record.outcome),
    costUsd: typeof record.costUsd === 'number' ? record.costUsd : null,
    billableUnits: typeof record.billableUnits === 'number' ? record.billableUnits : null,
    ms: typeof record.ms === 'number' ? record.ms : 0,
    attempts: typeof record.attempts === 'number' ? record.attempts : 0,
    error: typeof record.error === 'string' ? record.error : null,
  };
}

/**
 * `outcome`, read defensively — and **classified, never dropped**.
 *
 * It is the one field of §6's record whose absence a viewer cannot recover
 * from. `SheetItem.outcome: Outcome` says the field is always present; handing
 * `undefined` through instead has `JSON.stringify` drop the key entirely, and
 * the viewer — which guards every field with `present()` — then omits the
 * failure badge, so a row whose classification was *lost* renders exactly like
 * a row that merely has no object.
 *
 * An unrecognised value degrades to `'error'` rather than to `'ok'`, because §6
 * makes `outcome` the failure predicate: a row the sheet cannot classify is not
 * one it may present as a success. The lenient read has already warned about
 * the missing field by the time this runs (`W_MISSING_FIELD`), so the operator
 * has the line number; this decides only what the surface shows.
 */
function asOutcome(value: unknown): Outcome {
  return OUTCOMES.find((outcome) => outcome === value) ?? 'error';
}

/**
 * `hasObject` — contract §7's boolean, and the one field the blind manifest
 * carries about a cell's fate.
 *
 * **Two conjuncts, and both are load-bearing.**
 *
 * - `outcome === 'ok' || outcome === 'cached'`. This is §6's failure predicate
 *   read the right way round: `error !== null` looks equivalent and is not,
 *   because the `refusalExhausted` skip row is a genuine failure carrying
 *   `error: null` by §6's synthetic-row rule. A predicate on `error` renders a
 *   permanently refusing cell as an image that is simply missing from disk.
 * - **The object passes §5's cache predicate on disk.** A row whose object was
 *   deleted since the run must render as a missing object rather than as a
 *   broken `<img>` — and `probeObject` is the same predicate `-n`/`+N` use, so
 *   "the sheet shows an image" and "the runner will not regenerate it" can
 *   never disagree.
 *
 * The disk check is what makes this honest after a `drop`, after a manual
 * cleanup, and on a fresh clone with no `git lfs pull` — where every object is
 * a ~130-byte pointer, which §5's 1024-byte floor rejects.
 */
function deriveHasObject(
  record: ManifestRecord,
  studyDir: string,
  requestKey: string,
  ext: OutputExt | null,
): boolean {
  if (record.outcome !== 'ok' && record.outcome !== 'cached') return false;
  if (ext === null || requestKey === '') return false;

  return probeObject({ studyDir, requestKey, ext }).hit;
}

/**
 * The object's container, taken from §6's `file` field
 * (`out/objects/<requestKey>.<ext>`) rather than from the endpoint descriptor.
 *
 * The record is the only thing a read-only command can trust here: the study's
 * config may have been edited since the run, and an arm whose `outputFormat`
 * changed would send the sheet looking for `<key>.jpg` beside a `<key>.png`
 * that is on disk and was paid for.
 */
function objectExt(record: ManifestRecord): OutputExt | null {
  const file = record.file;
  if (typeof file !== 'string') return null;

  const ext = path.extname(file).replace(/^\./u, '').toLowerCase();
  return ext === 'png' || ext === 'jpg' ? ext : null;
}

// ---------------------------------------------------------------------------
// Blind mode — contract §7
// ---------------------------------------------------------------------------

/**
 * **Contract §7's allowlist, constructed rather than filtered.**
 *
 * The six properties are written out literally. That is the whole mechanism and
 * it is deliberate: §6's record has gained `accepted`, `error`, `reducedFields`
 * and `refusalExhausted` since this design was first drafted, and every one of
 * them would have leaked through a `delete`-the-identity-fields implementation
 * while a test asserting the absence of `endpoint`, `prompt`, `params`,
 * `costUsd`, `billableUnits` and `ms` stayed green.
 *
 * `outcome` is absent by construction and that is §7's own reason: after the
 * ordinary loop edit the untouched arm's cells are all `cached` and the edited
 * arm's all `ok`, so `outcome` is a **perfect stable per-column label** naming
 * the new column. `hasObject` carries the only part of it the grader needs.
 *
 * **`file` is the one allowlisted field that is not fully identity-free.** Its
 * *stem* is the `requestKey`, a content hash carrying no identity — that half
 * holds unconditionally. Its *extension* is `descriptor.outputExt`, which is
 * **not uniform across arms** (§8's table: `png` for `gpt-image-2`,
 * `flux-2/flash` and `nano-banana-pro`, `jpg` for `seedream` and
 * `flux-2-max`), so in a mixed-format study the extension groups the columns
 * in the `<img src>` of every cell — the same class §7 bans `outcome` for.
 *
 * That is closed **upstream of this function**, not here: §7 makes it a
 * refusal, so a mixed-format blind emission never reaches `blindItem` at all
 * unless `--allow-mixed-format` admitted it knowingly. See
 * {@link MixedFormatBlindError} and {@link mixedFormatDisclosure}.
 */
function blindItem(
  item: SheetItem,
  armTokenOf: ReadonlyMap<string, string>,
  subjectTokenOf: ReadonlyMap<string, string>,
): BlindSheetItem {
  return {
    requestKey: item.requestKey,
    file: item.file,
    armToken: armTokenOf.get(item.armId) ?? '',
    subjectToken: subjectTokenOf.get(item.subjectId) ?? '',
    replicate: item.replicate,
    hasObject: item.hasObject,
  };
}

/**
 * {@link BLIND_ITEM_FIELDS} as the runtime cross-check its own doc claims it is.
 *
 * Run over every constructed item before the blind manifest is written, and it
 * refuses loudly rather than warning: a blind manifest carrying a seventh key is
 * a page a grader would trust as blind while it labels the columns, and nothing
 * downstream can detect that. The refusal costs one emission; shipping it costs
 * the experiment — the same posture {@link blindPageSource} takes, for the same
 * reason.
 *
 * It is a **set** comparison, not a length check: a rename swaps one name for
 * another at the same arity, and a rename is exactly how the emitter and §7
 * would drift apart.
 */
function assertBlindShape(item: BlindSheetItem): void {
  const emitted = Object.keys(item).sort();
  const expected = [...BLIND_ITEM_FIELDS].sort();
  if (emitted.length === expected.length && emitted.every((key, at) => key === expected[at])) return;

  throw new Error(
    `blind item key set ${JSON.stringify(emitted)} does not match BLIND_ITEM_FIELDS ` +
      `${JSON.stringify(expected)}. Contract §7 fixes the blind allowlist at exactly those names ` +
      'and says "every other field is omitted", so a disagreement here is either a field that ' +
      'would leak into the blind manifest or an allowlist that has drifted from what is emitted. ' +
      'Nothing is written.',
  );
}

/**
 * Contract §7's mixed-format gate: refuse, or disclose.
 *
 * Returns `null` when every arm carrying an object shares one extension — the
 * clean case, which is most studies and all single-arm ones. Returns the
 * disclosure when `--allow-mixed-format` was passed, having warned. Throws
 * {@link MixedFormatBlindError} otherwise.
 *
 * **The extension is read from the emitted `file`, not from the config's
 * descriptors.** §6's `file` is what the page will actually put in an
 * `<img src>`, and that is the thing that leaks; a descriptor table consulted
 * here would answer for the study as it is configured *now* rather than for the
 * objects this run actually wrote, and an arm whose `outputFormat` was edited
 * after the run would be judged clean while its `.png` cells sat on disk beside
 * a `.jpg` column.
 *
 * **The test is `file`, not `hasObject`, and that is deliberate.** A frame whose
 * object is missing from disk still carries `file` in the blind manifest — §7's
 * allowlist admits the field unconditionally — so its extension is in the page
 * source and groups its column whether or not an `<img>` is ever rendered from
 * it. Keying on `hasObject` would call a run clean because its objects happened
 * to be absent, which is the leak surviving the check that exists to find it.
 * An arm contributes nothing only when it has no `file` at all.
 *
 * **The extensions per arm are collected as a set, not sampled from the first
 * frame.** §7's condition is that "the run's arms span more than one
 * `outputExt`", which an arm carrying both formats satisfies on its own; a
 * first-frame sample is a narrower reading of a normative sentence. One `runId`
 * is one `run` invocation over one descriptor table, so an arm's `outputExt` is
 * constant within any manifest this tool can produce and the wide reading is
 * unreachable today — which is the reason to implement it rather than to argue
 * about it, since it costs a `Set` and removes an interpretation.
 *
 * @param armIds the sighted arm order, so the message and the disclosure list
 *   the columns in the order the operator's config declares them
 */
function mixedFormatDisclosure(
  items: readonly SheetItem[],
  armIds: readonly string[],
  allowed: boolean,
  warn: (message: string) => void,
): MixedFormatDisclosure | null {
  /** `armId` → every extension that arm's frames carry, in first-seen order. */
  const perArm = new Map<string, Set<OutputExt>>();
  for (const id of armIds) {
    const found = new Set<OutputExt>();
    for (const item of items) {
      if (item.armId !== id || item.file === '') continue;
      const ext = item.file.split('.').pop();
      if (ext === 'png' || ext === 'jpg') found.add(ext);
    }
    if (found.size > 0) perArm.set(id, found);
  }

  const distinct = new Set([...perArm.values()].flatMap((found) => [...found]));
  if (distinct.size <= 1) return null;

  // The disclosure records one extension per arm where an arm has exactly one,
  // which is every manifest this tool can produce; an arm that somehow carried
  // both is recorded as both rather than silently reduced to one.
  const extensions: Record<string, OutputExt> = {};
  for (const [id, found] of perArm) {
    const [first] = [...found];
    if (first !== undefined) extensions[id] = first;
  }

  const columns = [...perArm.entries()]
    .map(([id, found]) => `${id} → ${[...found].map((ext) => `.${ext}`).join(' + ')}`)
    .join(', ');
  const summary =
    `this run's arms span ${String(distinct.size)} output formats (${columns}). Contract §4 puts the ` +
    'extension in every `<img src>`, so each column is grouped by its format in the blind page source — ' +
    'the grader cannot name a model, but can tell the .jpg column from the .png ones. §7 admits `file` ' +
    'into the blind allowlist and §8 makes the extension arm-derived, so no emitter change closes it.';

  if (!allowed) {
    throw new MixedFormatBlindError(
      `refusing to emit a blind sheet that is not blind: ${summary} Re-run over a single-format subset ` +
        '(`--arm` on the run, or a config whose arms share one outputFormat), or pass ' +
        '`--allow-mixed-format` to accept the leak knowingly — it proceeds, prints this, and records it in ' +
        `${SHEET_FILES.blindKey}.`,
      extensions,
    );
  }

  warn(`--allow-mixed-format: ${summary} Recorded in ${SHEET_FILES.blindKey} as a property of this emission.`);
  return { allowedBy: '--allow-mixed-format', extensions };
}

/** One blinded axis: the token map, its inverse, and the permuted display order. */
interface BlindAxis {
  /** identity → token. */
  tokenOf: ReadonlyMap<string, string>;
  /** token → identity, for `blind-key.json`. */
  identityOf: Record<string, string>;
  /** The permuted display order, **as tokens**. */
  order: string[];
}

/**
 * Blinds one axis with **two independent draws**, and both are needed.
 *
 * 1. **Token assignment** is a fresh random permutation, so `A` is not the
 *    config's first arm. Deriving tokens from `armId` — or from config
 *    position — would be invertible by anyone holding `run.config.ts`, which is
 *    the maintainer doing the grading (phase-4-review-surface.md).
 * 2. **Display order** is a second, independent permutation, so column position
 *    is not a stable label either. Habit 1 is *shuffle* **and** hide labels;
 *    with arms in fixed columns a grader learns the position within a screen
 *    and the blinding is theatre (decisions §9).
 *
 * A single draw could be made to serve both, but only by making the emitted
 * `arms` array a sorted `["A","B","C"]` — at which point the two properties are
 * entangled and a later edit to either one silently breaks the other.
 */
function blindAxis(ids: readonly string[], random: () => number): BlindAxis {
  const assignment = shuffle(ids, random);
  const tokenOf = new Map<string, string>();
  const identityOf: Record<string, string> = {};

  for (const [index, id] of assignment.entries()) {
    const token = tokenAt(index);
    tokenOf.set(id, token);
    identityOf[token] = id;
  }

  return { tokenOf, identityOf, order: shuffle(ids, random).map((id) => tokenOf.get(id) ?? '') };
}

/**
 * `A`, `B`, … `Z`, `AA`, `AB`, … — spreadsheet-column tokens.
 *
 * §7 says "a per-invocation random permutation of `A`, `B`, `C`…" and stops at
 * the ellipsis. A study of more than 26 arms or subjects is not a shape this
 * tool expects, but running out of letters must not produce a collision that
 * silently merges two arms into one column, so the sequence continues rather
 * than wrapping.
 */
function tokenAt(index: number): string {
  let remaining = index;
  let token = '';
  do {
    token = String.fromCharCode(65 + (remaining % 26)) + token;
    remaining = Math.floor(remaining / 26) - 1;
  } while (remaining >= 0);

  return token;
}

/**
 * A uniform Fisher–Yates shuffle over a copy.
 *
 * Fisher–Yates rather than `sort(() => random() - 0.5)`: a comparator-based
 * shuffle is not uniform on any engine's sort, and a non-uniform permutation
 * over-represents the identity — which is precisely the failure this whole
 * mechanism exists to prevent, arriving through the shuffle instead of through
 * the token assignment.
 */
function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    const here = out[index] as T;
    const there = out[swap] as T;
    out[index] = there;
    out[swap] = here;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Ordering — the sighted axes
// ---------------------------------------------------------------------------

/**
 * The sighted axis order: **the config's order, then anything else**.
 *
 * The Definition of Done line "Non-blind emissions keep the config's arm order"
 * cannot be satisfied from the manifest: `run.ts` dispatches in config order
 * but appends at completion time at concurrency 4, so line order is completion
 * order and first-seen order is a race between four cells.
 *
 * Ids present in the fold but absent from the config are appended in ascending
 * lexicographic order rather than dropped. A `--arm`-filtered run, or a config
 * edited between the run and the review, must not silently lose a column that
 * was generated and paid for — the sheet would render a comparison missing the
 * arm the operator is comparing against.
 */
function orderIds(present: readonly string[], configured: readonly string[] | null): string[] {
  const remaining = new Set(present);
  const ordered: string[] = [];

  for (const id of configured ?? []) {
    if (remaining.delete(id)) ordered.push(id);
  }

  return [...ordered, ...[...remaining].sort()];
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

// ---------------------------------------------------------------------------
// The viewer assets
// ---------------------------------------------------------------------------

/**
 * Where the viewer assets live, **resolved relative to `import.meta.url`**
 * (plan step 4.5) rather than to `process.cwd()`.
 *
 * The CLI is invoked by absolute path *from the study directory* (contract §1),
 * so the current directory is the study and never the tool — a cwd-relative
 * path would resolve into the study and find nothing. `import.meta.url` is
 * `src/sheet.ts` under a test and `dist/sheet.js` after a build, and the
 * `postbuild` asset copy puts `viewer/` beside both.
 */
function viewerAssetPath(name: string): string {
  return fileURLToPath(new URL(`./viewer/${name}`, import.meta.url));
}

function readViewerAsset(name: string): string {
  return readFileSync(viewerAssetPath(name), 'utf8');
}

/**
 * `sheet.blind.html` — the same template as `sheet.html` with contract §4's
 * `manifest-src` line rewritten to name `manifest.blind.json`.
 *
 * **A template with no `manifest-src` line is refused, loudly.** Emitting it
 * anyway would produce a page that fetches `manifest.json` — the *sighted*
 * manifest, carrying `endpoint`, `prompt`, `params` and the per-arm cost and
 * latency figures — under the filename `sheet.blind.html`. That is not a
 * degraded blind mode, it is a sighted page a grader would trust as blind, and
 * nothing downstream could detect it. Failing here costs one build; shipping it
 * costs the experiment.
 */
function blindPageSource(): string {
  const source = readViewerAsset(SHEET_FILES.page);
  if (!MANIFEST_SRC_PATTERN.test(source)) {
    throw new Error(
      `${viewerAssetPath(SHEET_FILES.page)} carries no <script type="application/json" ` +
        'id="manifest-src">"manifest.json"</script> line, so the blind page cannot be pointed at ' +
        `${SHEET_FILES.blindManifest}. Contract §4 fixes that line and §7 makes blind mode an omission ` +
        'rather than a viewer toggle — emitting the page unrewritten would have it fetch the sighted ' +
        'manifest, with every arm and subject identity in it, under a filename the grader trusts.',
    );
  }

  return source.replace(MANIFEST_SRC_PATTERN, `$1"${SHEET_FILES.blindManifest}"$2`);
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

function writeJson(file: string, value: unknown): string {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return file;
}

/** What {@link writeIfAbsent} did — which of the two lists the path belongs on. */
interface AssetWrite {
  file: string;
  wrote: boolean;
}

/**
 * Writes an asset **only when it is absent**, per the Definition of Done.
 *
 * The `contents` thunk is not evaluated when the file is present, which keeps a
 * present asset from costing a template read.
 *
 * **It is not, and must not become, the guard on
 * {@link blindPageSource}'s refusal.** An earlier version of this comment
 * claimed the laziness "is what makes that refusal correct rather than
 * obstructive". That reasoning is now inverted: `emitSheet` builds the blind
 * page **eagerly**, before either JSON write, precisely so a template that has
 * lost contract §4's `manifest-src` line is caught even when the page is already
 * present — which is the common case during a grading session, and therefore
 * exactly when a corrupted template would slip through. Restoring laziness there
 * would silently undo that, so the two comments must not drift apart again.
 */
function writeIfAbsent(file: string, contents: () => string): AssetWrite {
  if (existsSync(file)) return { file, wrote: false };

  writeFileSync(file, contents(), 'utf8');
  return { file, wrote: true };
}

function record(write: AssetWrite, written: string[], preserved: string[]): void {
  (write.wrote ? written : preserved).push(write.file);
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
