/**
 * The study-level grade store and the `grades import` merge (contract.md §7,
 * layout §4). Plan step 3.9, the grades half.
 *
 * Three ideas carry this module, and each one is a correction of a real way the
 * expensive half of the work gets destroyed. `decisions.md` §9 prices a full
 * sweep at ~20 minutes of generation against **1.5–2 hours of grading**, so a
 * lost object is re-paid for in minutes and a lost verdict is re-earned in
 * hours. Everything below is written from that asymmetry.
 *
 * 1. **The file is study-level, at `out/grades.jsonl`, never per-run.** Grades
 *    are keyed by `requestKey`, which is run-independent by construction
 *    (contract §5 excludes `runId` from the key), and the page's File System
 *    Access handle persists across runs. A per-run file would therefore put
 *    run 2's accumulated grades — the whole superset the page holds in memory —
 *    into run 1's file (§4). Nothing here ever takes a `runId`, which is the
 *    cheapest way to make that mistake unrepresentable.
 *
 * 2. **The import appends; it never reads-merges-rewrites.** "Merges last-wins
 *    per `requestKey`" (§7) is a property of the *fold*, exactly as it is for
 *    the manifest (§6), so appending the incoming records achieves it without
 *    the file ever being rewritten. That matters because the reads here are
 *    lenient: a line the parser cannot read is skipped. Under a rewrite,
 *    "skipped" silently becomes "deleted" — one torn line from an interrupted
 *    `createWritable()` (§7: the page truncates and rewrites the whole file
 *    from memory) and an import would quietly drop every grade the parser
 *    tripped on. Leniency is safe over an append-only file and destructive over
 *    a rewritten one. A crash mid-append can lose at most the bytes of the
 *    import in flight, never a byte that was already on disk.
 *
 * 3. **The append is a single, byte-count-asserted, fsynced write**, the
 *    discipline contract §6 fixes for the manifest writer and §5 for the object
 *    writer. A short write is silent — JSONL has no length prefix — and would
 *    leave a torn record that the *next* import's leniency then skips forever.
 *    The write also refuses to splice onto a file that does not end in a
 *    newline: a previous torn write would otherwise swallow the first record of
 *    this import into an unparseable line, turning one lost grade into two.
 *
 * Two failures are refusals rather than warnings, because in both cases writing
 * would make things worse than not writing: a store that is a **git-lfs
 * pointer** ({@link importGrades}), and a store that exists but cannot be read
 * ({@link readStore}). Both throw a plain `Error` — contract §1 rules that an
 * I/O fault is not an exit-3 condition, and §1's table of named codes is closed
 * at thirteen, so neither invents a fourteenth.
 *
 * Contract §7's *page-side* rules — the merge-before-write, the File System
 * Access handle, `getFile()` rather than `fetch`, the keymap — belong to Phase 4
 * and are deliberately absent here. This module is the CLI-side counterpart the
 * download and clipboard routes (§7's routes 2 and 3) feed.
 *
 * **Reading stdin and printing belong to the CLI.** `importGrades` takes text,
 * so `-` is fed to it by `cli.ts`; {@link importGradesFromFile} is the file
 * route. Neither writes to a stream and neither exits the process, matching
 * every other library module here.
 */
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeSync } from 'node:fs';
import path from 'node:path';

import { isLfsPointer } from './cache.js';
import { assertFullWrite, isAbsent, isRecord } from './internal.js';

/** The grade store's filename (contract §4). Study-level — no `runId` segment. */
export const GRADES_FILE_NAME = 'grades.jsonl';

/** Where the store lives relative to the study directory (contract §4). */
export const GRADES_DIR = ['out'] as const;

/** The `v` contract §7 fixes on every record. */
export const GRADE_RECORD_VERSION = 1;

/**
 * The label a warning carries when the imported text came from stdin —
 * contract §7's route 3, the clipboard, which `cli.ts` reads for `-`. Every
 * warning names its source, because one import reads two files and "line 3"
 * alone does not say which one to open.
 */
export const STDIN_SOURCE = '<stdin>';

/**
 * Contract §7's verdicts, in the keymap's order (`1` keep · `2` maybe ·
 * `3` reject). A **closed** set: anything else is a record this tool did not
 * write, and is refused rather than carried into the study-level file.
 */
export const VERDICTS = ['keep', 'maybe', 'reject'] as const;

/** One of contract §7's three verdicts. */
export type Verdict = (typeof VERDICTS)[number];

/**
 * One graded cell — contract §7's shape exactly:
 * `{ v: 1, requestKey, verdict, note?, gradedAt: "<ISO-8601 UTC>" }`.
 *
 * The index signature is contract §6's leniency posture applied to this file:
 * unknown fields are **preserved**, so attaching a field later (a grader name,
 * a score) is provably not a format break. It is load-bearing rather than
 * decorative here, because {@link importGrades} re-serialises what it parsed —
 * without preservation, an import would strip fields it did not recognise from
 * records it wrote back out.
 */
export interface GradeRecord {
  /** Contract §7 fixes this at 1. */
  v: typeof GRADE_RECORD_VERSION;
  /** The run-independent key from contract §5 — also the object's filename. */
  requestKey: string;
  /** One of contract §7's three verdicts. */
  verdict: Verdict;
  /** The grader's free-text note, optional in §7's shape. */
  note?: string;
  /** ISO-8601 UTC, as written by whichever surface recorded the verdict. */
  gradedAt: string;
  /** Unknown fields are preserved rather than dropped (contract §6's posture). */
  [field: string]: unknown;
}

/** What a parse produced, and everything it could not use. */
export interface ParsedGrades {
  /** Every record that carried contract §7's shape, in file order. */
  records: GradeRecord[];
  /** One named message per line that was skipped. The CLI prints these. */
  warnings: string[];
}

/**
 * What one `grades import` did.
 *
 * There is deliberately no `total`. The obvious field to report — "grades in
 * the study" — cannot be computed honestly here: the reads are lenient, so any
 * count excludes the lines that were skipped, on precisely the field a grader
 * reads to decide whether their work reached disk. So the two halves are
 * reported separately and neither pretends to be the whole.
 */
export interface GradesImportResult {
  /** Distinct `requestKey`s written from the supplied text. */
  merged: number;
  /** Distinct `requestKey`s the study holds a **readable** grade for afterwards. */
  readable: number;
  /** Lines this import could not read, across the text and the store — one warning each. */
  unreadable: number;
  /** Named messages for every skipped line, each labelled with its source. */
  warnings: string[];
}

/** What {@link importGrades} is handed. */
export interface ImportGradesOptions {
  /** The resolved study directory (contract §1's `--study` resolution). */
  studyDir: string;
  /** JSONL, from a downloaded export or from stdin. The CLI supplies both. */
  text: string;
  /** What to call `text` in a warning. Defaults to {@link STDIN_SOURCE}. */
  source?: string;
}

/** What {@link importGradesFromFile} is handed. */
export interface ImportGradesFileOptions {
  /** The resolved study directory. */
  studyDir: string;
  /** The export to read, as given on the command line. */
  file: string;
}

/**
 * The study's one grade store (contract §4). It takes a study directory and
 * nothing else — a `runId` has no place in this path, and a signature that
 * cannot accept one cannot produce a per-run file.
 */
export function gradesPath(studyDir: string): string {
  return path.join(studyDir, ...GRADES_DIR, GRADES_FILE_NAME);
}

/**
 * Parses JSONL into contract §7's records, skipping what it cannot use with a
 * named warning naming the line and the field. Warnings are **unlabelled** —
 * the caller prefixes the source, since it is the caller that knows whether
 * this text came from the store, from a download, or from stdin.
 *
 * **Leniency, and why it is safe here.** Contract §6 fixes the posture for the
 * manifest — "any unparseable line is skipped with a named warning" — and §7 is
 * silent for this file (reported as a contract finding). The posture is adopted
 * because the hazard is the same and worse: the page rewrites the whole file
 * through `createWritable()`, which truncates first, so an interrupted write
 * leaves a torn line anywhere rather than only at the end. Skipping is only
 * safe because {@link importGrades} never rewrites the file — see this module's
 * header, idea 2.
 *
 * **What is skipped, and why each is refused rather than repaired.** A missing
 * or empty `requestKey` cannot be merged at all: the key *is* the merge. A
 * verdict outside §7's closed set would put a value into the study-level file
 * that no filter, fold or sheet can interpret, and the keymap can only produce
 * the three. A missing `v`, `gradedAt`, or a non-string `note` is simply not
 * §7's shape — §7 marks `note` optional with `?` and marks the other three
 * without one. None of these is repaired with a default, because a default is a
 * value the contract did not fix and this file is the record of human judgement.
 */
export function parseGrades(text: string): ParsedGrades {
  const records: GradeRecord[] = [];
  const warnings: string[] = [];

  text.split(/\r?\n/u).forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed === '') return;

    const at = `line ${String(index + 1)}`;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      warnings.push(`${at}: skipped — not valid JSON (${describe(error)})`);
      return;
    }

    const problem = shapeProblem(parsed);
    if (problem !== null) {
      warnings.push(`${at}: skipped — ${problem}`);
      return;
    }

    records.push(parsed as GradeRecord);
  });

  return { records, warnings };
}

/** Options {@link readGrades} accepts beyond the study directory. */
export interface ReadGradesOptions {
  /**
   * Where a lenient read's warnings go. Defaults to `console.warn`, matching
   * `readManifest` (contract §6's parser) — and defaulting to a *sink* rather
   * than to silence is the point of the option existing.
   *
   * An earlier draft of this module dropped the warnings on this form, and the
   * consequence was the costliest failure the module exists to prevent: a study
   * whose `.gitattributes` LFS-tracked `grades.jsonl` — exactly the
   * misconfiguration {@link assertStoreIsNotPointer} refuses on the write
   * path — read as `[]` with no throw and no output, presenting 1.5–2 hours of
   * grading as never having happened. Leniency is only leniency if the caller
   * can see what was skipped; otherwise it is silence.
   */
  warn?: (message: string) => void;
}

/**
 * Reads the study's grade store, folded last-wins per `requestKey`, in
 * first-appearance order. A study that has never been graded reads as `[]`
 * rather than throwing — no grades is the ordinary state of a fresh study.
 *
 * A store that exists but **cannot be read** throws instead of reading as `[]`;
 * see {@link readStore}. Everything a lenient read skipped — including a store
 * that is a git-lfs pointer — goes to `options.warn`, which defaults to
 * `console.warn`. {@link readGradesWithWarnings} is the form that returns the
 * warnings instead of emitting them, for a caller that wants to count them;
 * {@link importGrades} returns them so the CLI can print them with its summary.
 */
export function readGrades(studyDir: string, options: ReadGradesOptions = {}): GradeRecord[] {
  const warn =
    options.warn ??
    ((message: string): void => {
      console.warn(message);
    });

  const { records, warnings } = readGradesWithWarnings(studyDir);
  for (const warning of warnings) warn(warning);

  return foldGrades(records);
}

/** {@link readGrades}'s unfolded form, keeping the named warnings for the CLI. */
export function readGradesWithWarnings(studyDir: string): ParsedGrades {
  return parseStore(readStore(studyDir));
}

/**
 * Folds records last-wins per `requestKey`, keeping first-appearance order.
 *
 * Last-wins is **positional**, exactly as contract §6 folds the manifest, and
 * not a comparison of `gradedAt`: the timestamp is written by whichever surface
 * recorded the verdict, two tabs and two machines are the normal configuration
 * (§7), and a clock that disagrees must not decide which verdict a grader meant
 * to leave. The file's order is the record of what happened.
 *
 * The consequence is real and is reported as a contract finding: importing a
 * stale export after a fresh one silently regresses a verdict, and §7 does not
 * fix which order wins. The CLI and the Phase 4 page must make the same choice
 * or they will disagree about the same file.
 */
export function foldGrades(records: readonly GradeRecord[]): GradeRecord[] {
  const folded = new Map<string, GradeRecord>();
  for (const record of records) folded.set(record.requestKey, record);
  return [...folded.values()];
}

/**
 * Merges `text` into the study's `out/grades.jsonl`, last-wins per
 * `requestKey` (contract §7), and reports what it merged plus every line it
 * skipped.
 *
 * It **appends**; it does not rewrite. See this module's header, idea 2 — the
 * one silent-data-loss path this unit has is a read-merge-rewrite over a
 * leniently-parsed file, and the append closes it. The consequence is that the
 * file may hold several records for one key; that is the same shape the
 * manifest has (§6) and the page already merges last-wins on load (§7), so
 * nothing downstream sees a difference. The page's own next write compacts it.
 *
 * Duplicates *within* one import are folded before writing, because an earlier
 * record for the same key is superseded by definition — folding them loses
 * nothing and keeps one import to one line per key.
 */
export function importGrades(options: ImportGradesOptions): GradesImportResult {
  const store = readStore(options.studyDir);
  assertStoreIsNotPointer(store);

  const stored = parseStore(store);
  const incoming = parseGrades(options.text);
  const source = options.source ?? STDIN_SOURCE;
  const warnings = [
    ...incoming.warnings.map((warning) => `${source}: ${warning}`),
    ...stored.warnings,
  ];
  const unreadable = warnings.length;

  const merged = foldGrades(incoming.records);
  const keys = new Set(stored.records.map((record) => record.requestKey));
  for (const record of merged) keys.add(record.requestKey);

  if (merged.length > 0) {
    warnings.push(...appendGrades(store.file, merged));
  }

  return { merged: merged.length, readable: keys.size, unreadable, warnings };
}

/**
 * {@link importGrades} over a file — contract §7's route 2, the Blob the sheet
 * exports to `~/Downloads`. Route 3, the clipboard, arrives as `-` and is read
 * by the CLI, which then calls {@link importGrades} directly: reading stdin is
 * the CLI's job, and keeping it there is what makes both routes one merge.
 *
 * A missing file throws node's own `ENOENT`, which names the path. It is not a
 * `MediaLabError`, and it is not a contract gap either: contract §1's exit **2**
 * is "usage error — unknown flag, missing argument", which is what a `<file>`
 * argument naming a file that is not there is. Turning it into that status is
 * `cli.ts`'s obligation (step 3.10), not this module's.
 */
export function importGradesFromFile(options: ImportGradesFileOptions): GradesImportResult {
  return importGrades({
    studyDir: options.studyDir,
    text: readFileSync(options.file, 'utf8'),
    source: options.file,
  });
}

/** The store's bytes, and what reading them established. */
interface StoreContents {
  /** The resolved path, used as the label on every warning about it. */
  file: string;
  /** The bytes, or `null` when the study has never been graded. */
  bytes: Uint8Array | null;
  /** Are these bytes a git-lfs pointer rather than the grades (contract §4)? */
  isPointer: boolean;
}

/**
 * Reads the store, distinguishing **absent** from **unreadable**.
 *
 * Only `ENOENT` — the one way the path simply is not there — reads as an
 * ungraded study; see `internal.ts`'s {@link isAbsent}, which is where that
 * ruling is recorded for this package. Everything else rethrows: `EACCES`,
 * `EISDIR` and `EIO` mean the grades exist and this process cannot see them,
 * and `ENOTDIR` means the study's `out` is a regular file, which is broken
 * rather than fresh. Swallowing any of them would present 1.5–2 hours of
 * grading as "never graded" — and an import would then append to a file it
 * believed empty and report a count that was never true.
 */
function readStore(studyDir: string): StoreContents {
  const file = gradesPath(studyDir);

  let bytes: Uint8Array;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    if (isAbsent(error)) return { file, bytes: null, isPointer: false };
    throw error;
  }

  return { file, bytes, isPointer: isLfsPointer(bytes) };
}

/** Parses a store's bytes, labelling every warning with the store's path. */
function parseStore(store: StoreContents): ParsedGrades {
  if (store.bytes === null) return { records: [], warnings: [] };

  const parsed = parseGrades(new TextDecoder('utf8').decode(store.bytes));
  const warnings = parsed.warnings.map((warning) => `${store.file}: ${warning}`);
  if (store.isPointer) warnings.unshift(pointerMessage(store.file));

  return { records: parsed.records, warnings };
}

/**
 * Refuses to write to a store that is a git-lfs pointer, **before** any byte is
 * written and before the directory is created.
 *
 * Contract §4 says this file is text and "must never be LFS-tracked", but a
 * study whose `.gitattributes` got that wrong holds a ~130-byte pointer here on
 * any clone without `git lfs pull`. Appending JSONL onto the pointer body
 * leaves a file that is neither a valid pointer nor a valid store: the next
 * checkout cannot restore it, and committing runs the clean filter over the
 * corrupted content, orphaning the LFS object that holds every verdict in the
 * study. Warning after the bytes have landed is no protection at all — the
 * check has to come first, and it has to refuse.
 *
 * A plain `Error`, for the reason {@link assertFullWrite} documents: §1's
 * exit-3 table is closed at thirteen codes, none covers this file, and inventing
 * a fourteenth is a contract gap to report rather than a code to add. Read-only
 * callers ({@link readGrades}) get {@link pointerMessage} as a warning instead,
 * since reading destroys nothing.
 */
function assertStoreIsNotPointer(store: StoreContents): void {
  if (!store.isPointer) return;

  throw new Error(pointerMessage(store.file));
}

function pointerMessage(file: string): string {
  return (
    `${file} is a git-lfs pointer, not the grades it stands for. Contract §4 says this file is ` +
    'text and is never LFS-tracked, so the verdicts it stands for are not on this machine: run ' +
    '`git lfs pull` in the study repository and fix its .gitattributes, then import again. ' +
    'Writing to it would leave a file that is neither a valid pointer nor a valid store, and ' +
    'committing that orphans the LFS object holding every verdict in the study.'
  );
}

/**
 * Appends records as JSONL in one write, asserting the stored byte count and
 * fsyncing before the handle closes. Returns any named warning the write itself
 * raised.
 *
 * The three properties that make this durable, in the order they matter:
 *
 * - **`O_APPEND`, so the existing bytes are never addressed.** No offset is
 *   computed and no truncation flag is passed, so no failure mode of this
 *   function can shorten the file. A crash mid-write costs at most the import
 *   in flight; every verdict already on disk survives it.
 * - **A leading newline when the file does not end with one.** Appending
 *   straight onto an unterminated final line would splice this import's first
 *   record into it, and if that line was itself a torn write, one lost grade
 *   becomes two. The separator confines the damage to the line that was already
 *   there.
 * - **The byte count is asserted before the fsync.** A short write is silent
 *   and JSONL carries no length prefix, so it would leave a torn record that
 *   the *next* import's leniency skips forever. See {@link assertFullWrite}.
 */
function appendGrades(file: string, records: readonly GradeRecord[]): string[] {
  const warnings: string[] = [];
  mkdirSync(path.dirname(file), { recursive: true });

  let payload = `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
  if (!endsWithNewline(file)) {
    warnings.push(
      `${file}: it did not end with a newline; a separator was written first so this import ` +
        'cannot be spliced onto the last line.',
    );
    payload = `\n${payload}`;
  }

  const bytes = Buffer.from(payload, 'utf8');
  const handle = openSync(file, 'a');
  try {
    assertFullWrite({
      written: writeSync(handle, bytes),
      expected: bytes.byteLength,
      file,
      consequence:
        'JSONL carries no length prefix, so the torn record would be skipped by every later ' +
        'read and the verdicts in it lost silently.',
    });
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }

  return warnings;
}

/**
 * Does the store already end in a newline? A file that is not there, or is
 * empty, does for this purpose — there is nothing to splice onto. Any other
 * `stat` failure rethrows, for {@link readStore}'s reason.
 */
function endsWithNewline(file: string): boolean {
  let size: number;
  try {
    size = statSync(file).size;
  } catch (error) {
    if (isAbsent(error)) return true;
    throw error;
  }
  if (size === 0) return true;

  const last = new Uint8Array(1);
  const handle = openSync(file, 'r');
  try {
    readSync(handle, last, 0, 1, size - 1);
  } finally {
    closeSync(handle);
  }

  return last[0] === 0x0a;
}

/**
 * Why `value` is not contract §7's shape, or `null` when it is. One function so
 * the shape has exactly one declaration, and every message names the field that
 * failed — the CLI prints these and a grader needs to know which line to fix.
 */
function shapeProblem(value: unknown): string | null {
  if (!isRecord(value)) return 'not a JSON object carrying contract §7’s grade shape';

  if (value['v'] !== GRADE_RECORD_VERSION) {
    return `v is ${JSON.stringify(value['v']) ?? 'absent'}, and contract §7 fixes it at ${String(GRADE_RECORD_VERSION)}`;
  }

  const requestKey = value['requestKey'];
  if (typeof requestKey !== 'string' || requestKey === '') {
    return 'requestKey is absent or empty, and grades are keyed by it — this record cannot be merged';
  }

  const verdict = value['verdict'];
  if (!isVerdict(verdict)) {
    return `verdict is ${JSON.stringify(verdict) ?? 'absent'}, outside contract §7’s closed set (${VERDICTS.join(' | ')})`;
  }

  if (typeof value['gradedAt'] !== 'string') {
    return 'gradedAt is absent or not a string, and contract §7 declares it without `?`';
  }

  if (value['note'] !== undefined && typeof value['note'] !== 'string') {
    return 'note is present but not a string, and contract §7 declares it as optional text';
  }

  return null;
}

function isVerdict(value: unknown): value is Verdict {
  return VERDICTS.includes(value as Verdict);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
