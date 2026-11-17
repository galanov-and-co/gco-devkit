import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type * as NodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LFS_POINTER_PREFIX } from '../src/cache.js';
import {
  GRADES_FILE_NAME,
  GRADE_RECORD_VERSION,
  STDIN_SOURCE,
  VERDICTS,
  gradesPath,
  importGrades,
  importGradesFromFile,
  parseGrades,
  readGrades,
  readGradesWithWarnings,
} from '../src/grades.js';
import type { GradeRecord, Verdict } from '../src/grades.js';

/** Two 64-character lowercase hex keys — the shape contract §5 gives `requestKey`. */
const KEY_A = 'a'.repeat(64);
const KEY_B = 'b'.repeat(64);

let studyDir: string;

beforeEach(() => {
  studyDir = mkdtempSync(path.join(tmpdir(), 'media-lab-grades-'));
});

afterEach(() => {
  rmSync(studyDir, { recursive: true, force: true });
});

/**
 * One record in contract §7's shape, as the sheet would export it.
 *
 * `gradedAt` is fixed so most tests do not have to think about it. The fold is
 * **positional**, not timestamp-ordered, and the test that proves that
 * deliberately passes a `gradedAt` that contradicts the line order — otherwise
 * a `gradedAt`-ordered implementation would pass this whole suite.
 */
function grade(requestKey: string, verdict: Verdict, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    v: GRADE_RECORD_VERSION,
    requestKey,
    verdict,
    gradedAt: '2026-08-16T09:00:00.000Z',
    ...extra,
  });
}

/** Writes `out/grades.jsonl` directly, standing in for a previous import or the page's own write. */
function seedGradesFile(contents: string): void {
  mkdirSync(path.dirname(gradesPath(studyDir)), { recursive: true });
  writeFileSync(gradesPath(studyDir), contents, 'utf8');
}

function readGradesFileRaw(): string {
  return readFileSync(gradesPath(studyDir), 'utf8');
}

/** A warn sink for the tests that expect warnings but are not asserting them. */
function noWarn(): void {
  // Intentionally empty: the default sink is `console.warn`, and a test that is
  // not asserting the warning should not print it.
}

/** The engine's own `JSON.parse` message for `text`, so a warning can be asserted in full. */
function jsonErrorFor(text: string): string {
  try {
    JSON.parse(text);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`expected ${text} not to parse`);
}

describe('gradesPath', () => {
  it('resolves the study-level out/grades.jsonl, never a per-run file', () => {
    expect(gradesPath(studyDir)).toBe(path.join(studyDir, 'out', GRADES_FILE_NAME));
    expect(GRADES_FILE_NAME).toBe('grades.jsonl');
  });

  /**
   * Contract §4: the store is study-level because `requestKey` is
   * run-independent and the page's File System Access handle persists across
   * runs — a per-run file would write run 2's accumulated superset into run 1's
   * file. The guarantee is enforced by the *signature*: a function that takes
   * only a study directory cannot produce a path that varies by run.
   */
  it('depends on nothing but the study directory, so no run can be encoded in it', () => {
    expect(gradesPath.length).toBe(1);
    expect(gradesPath('/study')).toBe(gradesPath('/study'));
    expect(gradesPath('/study')).toBe(path.join('/study', 'out', 'grades.jsonl'));
  });
});

describe('parseGrades', () => {
  it('reads contract §7’s shape, including the optional note', () => {
    const text = [
      grade(KEY_A, 'keep', { note: 'best hands' }),
      grade(KEY_B, 'reject'),
      '',
    ].join('\n');

    const { records, warnings } = parseGrades(text);

    expect(warnings).toEqual([]);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ requestKey: KEY_A, verdict: 'keep', note: 'best hands' });
    expect(records[1]).toMatchObject({ requestKey: KEY_B, verdict: 'reject' });
  });

  it('accepts every verdict in contract §7’s closed set', () => {
    const text = VERDICTS.map((verdict, index) => grade(`${String(index)}`.repeat(64), verdict)).join('\n');

    const { records, warnings } = parseGrades(text);

    expect(warnings).toEqual([]);
    expect(records.map((record) => record.verdict)).toEqual([...VERDICTS]);
  });

  it('preserves unknown fields, so a later field is provably not a format break', () => {
    const { records, warnings } = parseGrades(grade(KEY_A, 'maybe', { grader: 'nik', score: 3 }));

    expect(warnings).toEqual([]);
    expect(records[0]).toMatchObject({ grader: 'nik', score: 3 });
  });

  it('skips blank and whitespace-only lines silently — a trailing newline is normal', () => {
    const { records, warnings } = parseGrades(`\n  \n${grade(KEY_A, 'keep')}\n\n`);

    expect(warnings).toEqual([]);
    expect(records).toHaveLength(1);
  });

  it('skips an unparseable line mid-file with a named warning naming the line', () => {
    const text = [grade(KEY_A, 'keep'), '{"v":1,"requestK', grade(KEY_B, 'maybe')].join('\n');

    const { records, warnings } = parseGrades(text);

    expect(records.map((record) => record.requestKey)).toEqual([KEY_A, KEY_B]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('line 2');
    expect(warnings[0]).toContain('not valid JSON');
  });

  it('skips a line that parses but is not an object', () => {
    const { records, warnings } = parseGrades('[1,2,3]');

    expect(records).toEqual([]);
    expect(warnings[0]).toContain('not a JSON object');
  });

  it('skips a record whose verdict is outside the closed set, naming the value', () => {
    const { records, warnings } = parseGrades(grade(KEY_A, 'excellent' as Verdict));

    expect(records).toEqual([]);
    expect(warnings[0]).toContain('verdict');
    expect(warnings[0]).toContain('excellent');
  });

  it('skips a record with no requestKey — a grade with no key cannot be merged', () => {
    const line = JSON.stringify({ v: 1, verdict: 'keep', gradedAt: '2026-08-16T09:00:00.000Z' });

    const { records, warnings } = parseGrades(line);

    expect(records).toEqual([]);
    expect(warnings[0]).toContain('requestKey');
  });

  it('skips a record whose requestKey is empty or not a string', () => {
    const text = [
      JSON.stringify({ v: 1, requestKey: '', verdict: 'keep', gradedAt: 'x' }),
      JSON.stringify({ v: 1, requestKey: 7, verdict: 'keep', gradedAt: 'x' }),
    ].join('\n');

    const { records, warnings } = parseGrades(text);

    expect(records).toEqual([]);
    expect(warnings).toHaveLength(2);
  });

  it('skips a record with no gradedAt — §7 declares it without `?`', () => {
    const line = JSON.stringify({ v: 1, requestKey: KEY_A, verdict: 'keep' });

    const { records, warnings } = parseGrades(line);

    expect(records).toEqual([]);
    expect(warnings[0]).toContain('gradedAt');
  });

  it('skips a record whose v is absent or not 1', () => {
    const text = [
      JSON.stringify({ requestKey: KEY_A, verdict: 'keep', gradedAt: 'x' }),
      JSON.stringify({ v: 2, requestKey: KEY_B, verdict: 'keep', gradedAt: 'x' }),
    ].join('\n');

    const { records, warnings } = parseGrades(text);

    expect(records).toEqual([]);
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toContain('v');
  });

  it('skips a record whose note is present but not a string', () => {
    const { records, warnings } = parseGrades(grade(KEY_A, 'keep', { note: 42 }));

    expect(records).toEqual([]);
    expect(warnings[0]).toContain('note');
  });

  it('reads a CRLF file, since a grade export can cross a platform', () => {
    const { records, warnings } = parseGrades(`${grade(KEY_A, 'keep')}\r\n${grade(KEY_B, 'keep')}\r\n`);

    expect(warnings).toEqual([]);
    expect(records).toHaveLength(2);
  });
});

describe('readGrades', () => {
  it('returns an empty list for a study that has never been graded', () => {
    expect(readGrades(studyDir)).toEqual([]);
  });

  it('folds last-wins per requestKey, keeping first-appearance order', () => {
    seedGradesFile(
      [
        grade(KEY_A, 'maybe'),
        grade(KEY_B, 'reject'),
        grade(KEY_A, 'keep', { note: 'looked again' }),
        '',
      ].join('\n'),
    );

    const records = readGrades(studyDir);

    expect(records.map((record) => record.requestKey)).toEqual([KEY_A, KEY_B]);
    expect(records[0]).toMatchObject({ verdict: 'keep', note: 'looked again' });
  });

  /**
   * The fold is positional, exactly as contract §6 folds the manifest — not a
   * comparison of `gradedAt`. Two tabs and two machines are the normal
   * configuration (§7), and a clock that disagrees must not decide which
   * verdict a grader meant to leave. Without this test a `gradedAt`-ordered
   * implementation passes the whole suite, because every other fixture carries
   * one timestamp.
   */
  it('folds by line order, not by gradedAt, when the two disagree', () => {
    seedGradesFile(
      [
        JSON.stringify({
          v: 1,
          requestKey: KEY_A,
          verdict: 'keep',
          gradedAt: '2026-08-16T23:59:00.000Z',
        }),
        JSON.stringify({
          v: 1,
          requestKey: KEY_A,
          verdict: 'reject',
          gradedAt: '2026-08-16T00:01:00.000Z',
        }),
        '',
      ].join('\n'),
    );

    const records = readGrades(studyDir);

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ verdict: 'reject', gradedAt: '2026-08-16T00:01:00.000Z' });
  });

  it('throws rather than reading an unreadable store as an ungraded study', () => {
    // EISDIR: the store is there and cannot be read. Reading that as `[]` would
    // present 1.5–2 hours of grading as "never graded", with no throw and no
    // warning — and an import would then append to a file it believed empty.
    mkdirSync(gradesPath(studyDir), { recursive: true });

    expect(() => readGrades(studyDir, { warn: noWarn })).toThrow();
    expect(() => importGrades({ studyDir, text: grade(KEY_A, 'keep') })).toThrow();
  });

  /**
   * `ENOTDIR` means the study's `out` is a regular file. That study is
   * **broken, not fresh**, so it throws like any other unreadable store —
   * `internal.ts`'s `isAbsent` records the ruling once, because `output.ts`'s
   * run enumeration needs the same answer and the two were free to drift.
   */
  it('throws when the study’s out is a regular file, rather than reading as ungraded', () => {
    const broken = mkdtempSync(path.join(tmpdir(), 'media-lab-grades-'));
    writeFileSync(path.join(broken, 'out'), 'not a directory', 'utf8');

    expect(() => readGrades(broken, { warn: noWarn })).toThrow();
    expect(() => importGrades({ studyDir: broken, text: grade(KEY_A, 'keep') })).toThrow();
    rmSync(broken, { recursive: true, force: true });
  });
});

describe('importGrades', () => {
  it('creates out/grades.jsonl and reports what it merged', () => {
    const result = importGrades({ studyDir, text: [grade(KEY_A, 'keep'), grade(KEY_B, 'maybe')].join('\n') });

    expect(result).toMatchObject({ merged: 2, readable: 2, unreadable: 0, warnings: [] });
    expect(readGrades(studyDir)).toHaveLength(2);
  });

  it('merges last-wins per requestKey against what is already on disk', () => {
    importGrades({ studyDir, text: [grade(KEY_A, 'keep'), grade(KEY_B, 'reject')].join('\n') });

    const result = importGrades({ studyDir, text: grade(KEY_A, 'reject', { note: 'second pass' }) });

    expect(result).toMatchObject({ merged: 1, readable: 2 });
    const folded = readGrades(studyDir);
    expect(folded).toHaveLength(2);
    expect(folded.find((record) => record.requestKey === KEY_A)).toMatchObject({
      verdict: 'reject',
      note: 'second pass',
    });
    expect(folded.find((record) => record.requestKey === KEY_B)).toMatchObject({ verdict: 'reject' });
  });

  it('folds a duplicated requestKey within one import last-wins, writing it once', () => {
    const result = importGrades({
      studyDir,
      text: [grade(KEY_A, 'keep'), grade(KEY_A, 'maybe'), grade(KEY_A, 'reject')].join('\n'),
    });

    expect(result).toMatchObject({ merged: 1, readable: 1 });
    expect(readGradesFileRaw().trimEnd().split('\n')).toHaveLength(1);
    expect(readGrades(studyDir)[0]).toMatchObject({ verdict: 'reject' });
  });

  it('appends rather than rewriting, so a line it cannot parse is never deleted', () => {
    const torn = '{"v":1,"requestKey":"deadbeef","verd';
    seedGradesFile(`${grade(KEY_A, 'keep')}\n${torn}\n`);

    const result = importGrades({ studyDir, text: grade(KEY_B, 'maybe') });

    expect(readGradesFileRaw()).toContain(torn);
    expect(result.warnings.some((warning) => warning.includes('not valid JSON'))).toBe(true);
    expect(readGrades(studyDir, { warn: noWarn }).map((record) => record.requestKey)).toEqual([
      KEY_A,
      KEY_B,
    ]);
  });

  it('preserves every existing grade byte-for-byte', () => {
    const before = `${grade(KEY_A, 'keep')}\n`;
    seedGradesFile(before);

    importGrades({ studyDir, text: grade(KEY_B, 'maybe') });

    expect(readGradesFileRaw().startsWith(before)).toBe(true);
  });

  it('separates itself from a torn final line rather than splicing onto it', () => {
    seedGradesFile(`${grade(KEY_A, 'keep')}\n{"v":1,"requestKey":"tor`);

    const result = importGrades({ studyDir, text: grade(KEY_B, 'reject') });

    const lines = readGradesFileRaw().trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[2] ?? '')).toMatchObject({ requestKey: KEY_B });
    expect(result.warnings.some((warning) => warning.includes('did not end with a newline'))).toBe(true);
  });

  it('ends the file with a newline, so the next import never has to splice', () => {
    importGrades({ studyDir, text: grade(KEY_A, 'keep') });

    expect(readGradesFileRaw().endsWith('\n')).toBe(true);
  });

  it('preserves unknown fields through the round trip', () => {
    importGrades({ studyDir, text: grade(KEY_A, 'keep', { grader: 'nik' }) });

    expect(readGrades(studyDir)[0]).toMatchObject({ grader: 'nik' });
  });

  it('writes nothing and creates no file when the text carries no usable record', () => {
    const result = importGrades({ studyDir, text: 'not json at all\n' });

    expect(result).toMatchObject({ merged: 0, readable: 0, unreadable: 1 });
    expect(result.warnings).toHaveLength(1);
    expect(() => readGradesFileRaw()).toThrow();
  });

  it('labels every warning with the file it came from, so a grader knows which to open', () => {
    seedGradesFile('{"broken"\n');

    const result = importGrades({ studyDir, text: `also broken\n${grade(KEY_A, 'keep')}` });

    expect(result).toMatchObject({ merged: 1, readable: 1, unreadable: 2 });
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toBe(`${STDIN_SOURCE}: line 1: skipped — not valid JSON (${jsonErrorFor('also broken')})`);
    expect(result.warnings[1]).toContain(gradesPath(studyDir));
    expect(result.warnings[1]).toContain('line 1');
  });

  it('counts what it could not read separately from what it could', () => {
    // `readable` is not a total: the reads are lenient, so any single count
    // would silently exclude the lines that were skipped — on the field a
    // grader reads to decide whether their work reached disk.
    seedGradesFile(`${grade(KEY_A, 'keep')}\nbroken one\nbroken two\n`);

    const result = importGrades({ studyDir, text: `${grade(KEY_B, 'maybe')}\nbroken three` });

    expect(result).toMatchObject({ merged: 1, readable: 2, unreadable: 3 });
  });

  it('refuses to write when the store is an LFS pointer, leaving it byte-identical', () => {
    // Contract §4 says the store is never LFS-tracked, but a study whose
    // .gitattributes got that wrong holds a pointer here. Appending onto the
    // pointer body leaves a file that is neither a valid pointer nor a valid
    // store — the next checkout cannot restore it, and committing runs the
    // clean filter over the corruption, orphaning the LFS object that holds
    // every verdict in the study. So the check refuses before any byte lands.
    const pointer = `${LFS_POINTER_PREFIX}.github.com/spec/v1\noid sha256:0\nsize 12\n`;
    seedGradesFile(pointer);

    expect(() => importGrades({ studyDir, text: grade(KEY_A, 'keep') })).toThrow(/git-lfs pointer/u);
    expect(readGradesFileRaw()).toBe(pointer);
  });

  it('warns rather than throwing on the read path, where a pointer destroys nothing', () => {
    seedGradesFile(`${LFS_POINTER_PREFIX}.github.com/spec/v1\noid sha256:0\nsize 12\n`);

    const { records, warnings } = readGradesWithWarnings(studyDir);

    expect(records).toEqual([]);
    expect(warnings[0]).toContain('git-lfs pointer');
    expect(warnings[0]).toContain(gradesPath(studyDir));
  });

  /**
   * The ergonomic form must not be the silent one. `readGrades` is what a
   * Phase 4 consumer reaches for, and if it drops the warnings then a
   * pointer store — the exact misconfiguration the write path refuses on —
   * presents 1.5–2 hours of grading as "never graded", with no throw and no
   * output. `readManifest` (contract §6's parser) already takes this shape.
   */
  it('sends a pointer store’s warning to readGrades’ sink rather than swallowing it', () => {
    seedGradesFile(`${LFS_POINTER_PREFIX}.github.com/spec/v1\noid sha256:0\nsize 12\n`);
    const seen: string[] = [];

    const records = readGrades(studyDir, { warn: (message) => seen.push(message) });

    expect(records).toEqual([]);
    // The pointer diagnosis leads, ahead of the three unparseable lines the
    // pointer body itself contributes — the grader needs the cause, not three
    // symptoms.
    expect(seen[0]).toContain('git-lfs pointer');
    expect(seen).toHaveLength(4);
  });

  it('sends every skipped line to readGrades’ sink', () => {
    seedGradesFile(`${grade(KEY_A, 'keep')}\nbroken one\nbroken two\n`);
    const seen: string[] = [];

    const records = readGrades(studyDir, { warn: (message) => seen.push(message) });

    expect(records).toHaveLength(1);
    expect(seen).toHaveLength(2);
    expect(seen.every((message) => message.includes(gradesPath(studyDir)))).toBe(true);
  });

  it('defaults readGrades’ sink to console.warn rather than to silence', () => {
    seedGradesFile('broken\n');
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(readGrades(studyDir)).toEqual([]);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toContain('not valid JSON');
    spy.mockRestore();
  });

  it('accepts text handed to it verbatim, which is how the CLI feeds `-` from stdin', () => {
    const stdinText = `${grade(KEY_A, 'keep')}\n${grade(KEY_B, 'maybe')}\n`;

    const result = importGrades({ studyDir, text: stdinText });

    expect(result).toMatchObject({ merged: 2, readable: 2, unreadable: 0, warnings: [] });
  });

  it('round-trips a note containing a newline, keeping one line per record', () => {
    const note = 'hands are wrong\nsecond look: still wrong';

    importGrades({ studyDir, text: grade(KEY_A, 'reject', { note }) });

    expect(readGradesFileRaw().trimEnd().split('\n')).toHaveLength(1);
    expect(readGrades(studyDir)[0]?.note).toBe(note);
  });

  it('round-trips a note containing a lone surrogate, keeping one line per record', () => {
    // A grader pastes half an emoji out of a chat client. `JSON.stringify`
    // emits a well-formed `\udXXX` escape, so the file stays valid UTF-8 and
    // one line — but nothing locks that in without this test.
    const note = 'half an emoji: \ud83d';

    importGrades({ studyDir, text: JSON.stringify({ v: 1, requestKey: KEY_A, verdict: 'maybe', note, gradedAt: 'x' }) });

    expect(readGradesFileRaw().trimEnd().split('\n')).toHaveLength(1);
    expect(readGrades(studyDir)[0]?.note).toBe(note);
  });
});

describe('a short write to the grade store', () => {
  afterEach(() => {
    vi.doUnmock('node:fs');
    vi.resetModules();
  });

  /**
   * POSIX permits `write(2)` to store fewer bytes than it was handed, and JSONL
   * carries no length prefix — so a short write is silent, and the torn record
   * it leaves is skipped by every later lenient read. On this file that is the
   * costliest silent loss in the tool.
   */
  it('throws naming the file and both counts, and leaves the existing grades untouched', async () => {
    const before = `${grade(KEY_A, 'keep')}\n`;
    seedGradesFile(before);

    vi.resetModules();
    vi.doMock('node:fs', async () => {
      const actual = await vi.importActual<typeof NodeFs>('node:fs');
      return {
        ...actual,
        default: actual,
        writeSync: (fd: number, data: Uint8Array): number =>
          actual.writeSync(fd, data.subarray(0, data.byteLength - 1)),
      };
    });

    const shortWriting = await import('../src/grades.js');
    const expected = Buffer.byteLength(`${grade(KEY_B, 'maybe')}\n`, 'utf8');

    let thrown: unknown;
    try {
      shortWriting.importGrades({ studyDir, text: grade(KEY_B, 'maybe') });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain(gradesPath(studyDir));
    expect((thrown as Error).message).toContain(`stored ${String(expected - 1)} of ${String(expected)} bytes`);

    // The grade that was already on disk is untouched: the write is `O_APPEND`,
    // so no failure mode of it can shorten the file.
    expect(readGradesFileRaw().startsWith(before)).toBe(true);
    expect(readGrades(studyDir)[0]).toMatchObject({ requestKey: KEY_A, verdict: 'keep' });
  });
});

describe('importGradesFromFile', () => {
  it('merges a downloaded export and matches the stdin path exactly', () => {
    const exported = `${grade(KEY_A, 'keep')}\n${grade(KEY_B, 'reject')}\n`;
    const downloads = mkdtempSync(path.join(tmpdir(), 'media-lab-downloads-'));
    const file = path.join(downloads, 'grades.jsonl');
    writeFileSync(file, exported, 'utf8');

    const fromFile = importGradesFromFile({ studyDir, file });
    const viaStdin = importGrades({ studyDir, text: exported });

    expect(fromFile).toMatchObject({ merged: 2, readable: 2, unreadable: 0, warnings: [] });
    expect(viaStdin.merged).toBe(fromFile.merged);
    expect(viaStdin.readable).toBe(fromFile.readable);
    expect(readGrades(studyDir)).toHaveLength(2);
    rmSync(downloads, { recursive: true, force: true });
  });

  it('labels a warning with the export’s path, not with <stdin>', () => {
    const downloads = mkdtempSync(path.join(tmpdir(), 'media-lab-downloads-'));
    const file = path.join(downloads, 'grades.jsonl');
    writeFileSync(file, `broken\n${grade(KEY_A, 'keep')}\n`, 'utf8');

    const result = importGradesFromFile({ studyDir, file });

    expect(result.warnings[0]).toContain(file);
    expect(result.warnings[0]).not.toContain(STDIN_SOURCE);
    rmSync(downloads, { recursive: true, force: true });
  });

  it('refuses a file that is not there, naming it', () => {
    expect(() => importGradesFromFile({ studyDir, file: path.join(studyDir, 'nope.jsonl') })).toThrow(
      /nope\.jsonl/u,
    );
  });
});

describe('the exported shape', () => {
  it('types a record as contract §7 declares it', () => {
    // §7 marks `note` optional with `?` and the other four without one, so a
    // record carrying no note is valid and must not gain one on the way
    // through — a defaulted `note: ""` would put a value in the study-level
    // file that no grader wrote.
    const record: GradeRecord = {
      v: 1,
      requestKey: KEY_A,
      verdict: 'keep',
      gradedAt: '2026-08-16T09:00:00.000Z',
    };

    const [roundTripped] = parseGrades(JSON.stringify(record)).records;

    expect(roundTripped).toStrictEqual(record);
    expect(Object.hasOwn(roundTripped ?? {}, 'note')).toBe(false);
    expect(GRADE_RECORD_VERSION).toBe(1);
    expect([...VERDICTS]).toEqual(['keep', 'maybe', 'reject']);
  });
});
