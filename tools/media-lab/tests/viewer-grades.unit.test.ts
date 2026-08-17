// @vitest-environment jsdom
/**
 * Keyboard grading and grade persistence — plan steps 4.7 and 4.8,
 * contract.md §7.
 *
 * **What this file is defending.** `decisions.md` §9 prices a full sweep at
 * ~20 minutes of generation against **1.5–2 hours of grading**. A lost object
 * is re-paid for in minutes; a lost verdict is re-earned in hours. Contract §7
 * names five ways the page destroys that work, and every guard below exists
 * because removing it loses verdicts *silently*. So the fakes here are built to
 * **reproduce** each failure rather than to satisfy the code:
 *
 * - `createWritable()` **truncates the fake disk** the moment it is opened,
 *   exactly as the real one does — so a page that writes a subset really does
 *   destroy the rest, and the guard is what stops it.
 * - `fetchImpl` and `handle.getFile()` are wired to **different bytes** in the
 *   cache test, so a pre-write merge that reaches for `fetch` reads stale bytes
 *   and the assertion fails.
 * - the handle logs **every call in order**, so permission-after-read is
 *   observable rather than a code-reading exercise.
 * - the two-tab test runs **two real `JSDOM` windows** over one shared disk
 *   object. Two tabs is the normal configuration here (`sheet.html` and
 *   `sheet.blind.html` are separate files by design), and one document with two
 *   roots would not reproduce it — each tab has its own `localStorage`, its own
 *   handle and its own in-memory store.
 *
 * jsdom is selected **per file** by the docblock above, matching
 * `viewer.unit.test.ts`: the rest of this package is node suites that read files
 * and spawn processes.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseGrades } from '../src/grades.js';
import {
  GRADES_URL,
  DOM,
  boot,
  createGradeStore,
  foldGradeRecords,
  gradesStorageKey,
  installGrading,
  parseGradeLines,
  renderSheet,
  serializeGrades,
  setZoomHandler,
  VERDICTS,
} from '../src/viewer/viewer.js';

const VIEWER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'viewer');

function sheetHtml(): string {
  return readFileSync(path.join(VIEWER_DIR, 'sheet.html'), 'utf8');
}

/** Installs the emitted page shell into a document, minus the module script. */
function installShell(doc: Document): void {
  const html = sheetHtml();
  const body = /<body[^>]*>([\s\S]*)<\/body>/u.exec(html)?.[1] ?? '';
  const head = /<head[^>]*>([\s\S]*)<\/head>/u.exec(html)?.[1] ?? '';
  doc.head.innerHTML = head.replace(/<script\b[^>]*\bsrc=[^>]*><\/script>/gu, '');
  doc.body.innerHTML = body.replace(/<script\b[^>]*\bsrc=[^>]*><\/script>/gu, '');
}

function key(n: number): string {
  return `k${String(n)}`.padEnd(64, '0');
}

/** A sighted manifest: 2 arms × 1 subject × 2 replicates = 4 items. */
function manifest(): Record<string, unknown> {
  const items: Record<string, unknown>[] = [];
  let n = 0;
  for (const armId of ['gpt-image-2', 'flux-flash']) {
    for (const replicate of [0, 1]) {
      n += 1;
      items.push({
        requestKey: key(n),
        file: `../objects/${key(n)}.png`,
        armId,
        subjectId: 'S1',
        replicate,
        hasObject: true,
        outcome: 'ok',
      });
    }
  }
  return { v: 1, runId: 'r1', blind: false, arms: ['gpt-image-2', 'flux-flash'], subjects: ['S1'], replicates: [0, 1], items };
}

/** A blind manifest — contract §7's six-key allowlist and nothing else. */
function blindManifest(): Record<string, unknown> {
  const items: Record<string, unknown>[] = [];
  let n = 0;
  for (const armToken of ['B', 'A']) {
    for (const replicate of [0, 1]) {
      n += 1;
      items.push({ requestKey: key(n), file: `../objects/${key(n)}.png`, armToken, subjectToken: 'A', replicate, hasObject: true });
    }
  }
  return { v: 1, runId: 'r1', blind: true, arms: ['B', 'A'], subjects: ['A'], replicates: [0, 1], items };
}

function line(requestKey: string, verdict: string, gradedAt = '2026-08-16T00:00:00.000Z'): string {
  return JSON.stringify({ v: 1, requestKey, verdict, gradedAt });
}

/** A grade store's bytes on disk. One object so two pages can share one file. */
interface FakeDisk {
  text: string;
}

/**
 * A `FileSystemFileHandle` that reproduces the real one's two dangerous
 * properties: `createWritable()` **truncates immediately**, and every call is
 * logged in order so the permission → merge → write sequence is checkable.
 */
function fakeHandle(disk: FakeDisk, options: { permission?: string; log?: string[] } = {}) {
  const log = options.log ?? [];
  const permission = options.permission ?? 'granted';
  return {
    log,
    async requestPermission(): Promise<string> {
      log.push('requestPermission');
      return permission;
    },
    async getFile(): Promise<{ text: () => Promise<string> }> {
      log.push('getFile');
      const snapshot = disk.text;
      return { text: async (): Promise<string> => snapshot };
    },
    async createWritable(): Promise<{ write: (data: string) => Promise<void>; close: () => Promise<void> }> {
      log.push('createWritable');
      // The real `createWritable()` truncates. Reproduce it, or the tests here
      // cannot distinguish a page that merges from one that does not.
      disk.text = '';
      let buffer = '';
      return {
        async write(data: string): Promise<void> {
          log.push('write');
          buffer += data;
        },
        async close(): Promise<void> {
          log.push('close');
          disk.text = buffer;
        },
      };
    },
  };
}

/** The IndexedDB seam, faked as a plain box: the handle persists across loads. */
function fakeHandles(initial: unknown = null) {
  let held = initial;
  return {
    async get(): Promise<unknown> {
      return held;
    },
    async set(value: unknown): Promise<void> {
      held = value;
    },
  };
}

function fakeStorage(): Record<string, unknown> {
  const map = new Map<string, string>();
  return {
    getItem: (k: string): string | null => map.get(k) ?? null,
    setItem: (k: string, value: string): void => {
      map.set(k, value);
    },
    removeItem: (k: string): void => {
      map.delete(k);
    },
    dump: (): Map<string, string> => map,
  };
}

/** A `fetch` that serves one body — the no-handle read route. */
function fakeFetch(body: string | null) {
  const calls: string[] = [];
  const impl = async (url: string, init?: { cache?: string }): Promise<unknown> => {
    calls.push(`${url}:${init?.cache ?? 'default'}`);
    if (body === null) return { ok: false, status: 404, text: async (): Promise<string> => '' };
    return { ok: true, status: 200, text: async (): Promise<string> => body };
  };
  return { impl, calls };
}

/** One installed page: a rendered sheet plus grading, over injected fakes. */
interface Page {
  doc: Document;
  win: Window & typeof globalThis;
  view: Record<string, unknown>;
  grading: Record<string, unknown>;
  disk: FakeDisk;
  storage: Record<string, unknown>;
  press: (k: string) => void;
  destroy: () => void;
}

const openPages: Page[] = [];

/**
 * Opens an independent page in its own `JSDOM` window — its own document,
 * `localStorage`, store and handle. Two of these is a blind tab and a sighted
 * tab, which contract §7 calls the normal configuration.
 */
function openPage(options: {
  disk?: FakeDisk;
  manifest?: Record<string, unknown>;
  imageBudget?: number;
  fetchBody?: string | null;
  handle?: unknown;
  storage?: Record<string, unknown>;
  promptImpl?: (message: string, value: string) => string | null;
  now?: () => string;
  clipboard?: { writeText: (text: string) => Promise<void> };
  createObjectURL?: (blob: unknown) => string;
} = {}): Page {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost:63342/study/out/r1/sheet.html' });
  const win = dom.window as unknown as Window & typeof globalThis;
  const doc = win.document;
  installShell(doc);

  const disk = options.disk ?? { text: '' };
  const storage = options.storage ?? fakeStorage();
  const rootElement = doc.getElementById(DOM.id.root);
  if (rootElement === null) throw new Error('no #sheet in the shell');

  const rendered = renderSheet({
    root: rootElement,
    manifest: options.manifest ?? manifest(),
    imageBudget: options.imageBudget ?? 999,
  });
  const view = rendered as unknown as Record<string, unknown>;

  const grading = installGrading(rendered, {
    storage,
    fetchImpl: fakeFetch(options.fetchBody ?? null).impl,
    handles: fakeHandles(options.handle ?? null),
    promptImpl: options.promptImpl,
    now: options.now,
    clipboard: options.clipboard,
    createObjectURL: options.createObjectURL ?? ((): string => 'blob:fake'),
    revokeObjectURL: (): void => undefined,
  }) as unknown as Record<string, unknown>;

  const page: Page = {
    doc,
    win,
    view,
    grading,
    disk,
    storage,
    press: (k: string): void => {
      doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    },
    destroy: (): void => {
      (grading['dispose'] as () => void)();
      dom.window.close();
    },
  };
  openPages.push(page);
  return page;
}

async function ready(page: Page): Promise<void> {
  await (page.grading['ready'] as Promise<void>);
}

beforeEach(() => {
  installShell(document);
});

// `clearExtensions()` is deliberately NOT called here: this unit registers its
// extension once at module scope, and the last describe below asserts that
// `boot()` therefore installs grading on the real page. Nothing in this file
// registers an extension of its own, so there is nothing to leak.
afterEach(() => {
  while (openPages.length > 0) openPages.pop()?.destroy();
  setZoomHandler(null);
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

// ---------------------------------------------------------------------------
// The parser, the fold and the serializer — the half the CLI must agree with
// ---------------------------------------------------------------------------

describe('parseGradeLines — contract §7’s lenient read (§6’s posture)', () => {
  it('reads contract §7’s record shape', () => {
    const parsed = parseGradeLines(`${line(key(1), 'keep')}\n${line(key(2), 'reject')}\n`);

    expect(parsed.records.map((r: Record<string, unknown>) => r['requestKey'])).toEqual([key(1), key(2)]);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.carried).toEqual([]);
  });

  it('skips an unparseable line with a named warning rather than failing the read', () => {
    const parsed = parseGradeLines(`${line(key(1), 'keep')}\n{"v":1,"requestKey":"tor\n${line(key(2), 'keep')}\n`);

    expect(parsed.records).toHaveLength(2);
    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.warnings[0]).toMatch(/line 2/u);
  });

  it('preserves an unknown field, so attaching one later is not a format break', () => {
    const parsed = parseGradeLines(JSON.stringify({ v: 1, requestKey: key(1), verdict: 'keep', gradedAt: 'x', grader: 'nk' }));

    expect(parsed.records[0]?.['grader']).toBe('nk');
  });

  it('carries every skipped line VERBATIM, whitespace included', () => {
    const torn = '  {"v":1,"requestKey":"tor  ';
    const parsed = parseGradeLines(`${line(key(1), 'keep')}\n${torn}\n`);

    expect(parsed.carried).toEqual([torn]);
  });
});

// ---------------------------------------------------------------------------
// The differential: the page's parser against the CLI's, over one corpus
// ---------------------------------------------------------------------------

/**
 * One input line, and what makes it interesting. Every line is emitted without
 * surrounding whitespace on purpose: `viewer.js` parses the raw line and
 * `grades.ts` parses the trimmed one, so a leading space would compare two
 * different strings' `JSON.parse` messages rather than the two predicates.
 */
interface ShapeCase {
  /** What this line probes — used as the label on a mismatch. */
  why: string;
  /** The JSONL line, verbatim. */
  text: string;
}

const K = key(1);

/**
 * The corpus both parsers are driven over: every field omitted in turn, a wrong
 * type for each field, wrong `v` values, an empty and a non-string
 * `requestKey`, several bad `verdict`s, a non-string `gradedAt`, a bad `note`,
 * arrays, bare primitives, unparseable JSON — and the accepted shapes,
 * including the unknown-field-preservation case, because a corpus that only
 * ever rejects proves the two parsers agree about nothing in particular.
 */
const SHAPE_CORPUS: ShapeCase[] = [
  { why: 'contract §7’s minimal accepted shape', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'keep', gradedAt: 'x' }) },
  { why: 'accepted with the optional note', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'maybe', gradedAt: 'x', note: 'left eye' }) },
  { why: 'accepted with an unknown field, which must be preserved', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'reject', gradedAt: 'x', grader: 'nk' }) },
  { why: 'accepted with an empty note — empty text is still text', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'keep', gradedAt: 'x', note: '' }) },
  { why: 'accepted with an empty gradedAt — §7 fixes the type, not the format', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'keep', gradedAt: '' }) },

  { why: 'v omitted', text: JSON.stringify({ requestKey: K, verdict: 'keep', gradedAt: 'x' }) },
  { why: 'requestKey omitted', text: JSON.stringify({ v: 1, verdict: 'keep', gradedAt: 'x' }) },
  { why: 'verdict omitted', text: JSON.stringify({ v: 1, requestKey: K, gradedAt: 'x' }) },
  { why: 'gradedAt omitted', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'keep' }) },
  { why: 'every field omitted', text: '{}' },

  { why: 'v as the string "1"', text: JSON.stringify({ v: '1', requestKey: K, verdict: 'keep', gradedAt: 'x' }) },
  { why: 'v as null', text: JSON.stringify({ v: null, requestKey: K, verdict: 'keep', gradedAt: 'x' }) },
  { why: 'v as true', text: JSON.stringify({ v: true, requestKey: K, verdict: 'keep', gradedAt: 'x' }) },
  { why: 'v as 2 — a future format', text: JSON.stringify({ v: 2, requestKey: K, verdict: 'keep', gradedAt: 'x' }) },
  { why: 'v as 0', text: JSON.stringify({ v: 0, requestKey: K, verdict: 'keep', gradedAt: 'x' }) },

  { why: 'requestKey empty', text: JSON.stringify({ v: 1, requestKey: '', verdict: 'keep', gradedAt: 'x' }) },
  { why: 'requestKey as a number', text: JSON.stringify({ v: 1, requestKey: 7, verdict: 'keep', gradedAt: 'x' }) },
  { why: 'requestKey as null', text: JSON.stringify({ v: 1, requestKey: null, verdict: 'keep', gradedAt: 'x' }) },
  { why: 'requestKey as an object', text: JSON.stringify({ v: 1, requestKey: { k: K }, verdict: 'keep', gradedAt: 'x' }) },
  { why: 'requestKey as an array', text: JSON.stringify({ v: 1, requestKey: [K], verdict: 'keep', gradedAt: 'x' }) },

  { why: 'verdict outside the closed set', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'lovely', gradedAt: 'x' }) },
  { why: 'verdict in the wrong case', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'Keep', gradedAt: 'x' }) },
  { why: 'verdict empty', text: JSON.stringify({ v: 1, requestKey: K, verdict: '', gradedAt: 'x' }) },
  { why: 'verdict as a number', text: JSON.stringify({ v: 1, requestKey: K, verdict: 1, gradedAt: 'x' }) },
  { why: 'verdict as null', text: JSON.stringify({ v: 1, requestKey: K, verdict: null, gradedAt: 'x' }) },
  { why: 'verdict as an array of a valid verdict', text: JSON.stringify({ v: 1, requestKey: K, verdict: ['keep'], gradedAt: 'x' }) },

  { why: 'gradedAt as a number', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'keep', gradedAt: 0 }) },
  { why: 'gradedAt as null', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'keep', gradedAt: null }) },
  { why: 'gradedAt as an object', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'keep', gradedAt: { iso: 'x' } }) },

  { why: 'note as a number', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'keep', gradedAt: 'x', note: 7 }) },
  { why: 'note as null — present and not text', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'keep', gradedAt: 'x', note: null }) },
  { why: 'note as an object', text: JSON.stringify({ v: 1, requestKey: K, verdict: 'keep', gradedAt: 'x', note: { text: 'x' } }) },

  { why: 'an empty array', text: '[]' },
  { why: 'an array wrapping a valid record', text: JSON.stringify([{ v: 1, requestKey: K, verdict: 'keep', gradedAt: 'x' }]) },
  { why: 'a bare string', text: '"a string, not an object"' },
  { why: 'a bare number', text: '42' },
  { why: 'a bare boolean', text: 'true' },
  { why: 'a bare null', text: 'null' },
  { why: 'a torn line — unparseable JSON', text: '{"v":1,"requestKey":"k3000000' },
];

/**
 * **The drift that deletes** — `viewer.js`'s own header's phrase for it.
 *
 * Contract §7 requires the page and the CLI to make the same rulings about one
 * file, and the consequence of a divergence is not a cosmetic inconsistency:
 * the page's predicate feeds a **truncating** writer (`createWritable()`), so a
 * line the CLI accepts and the page rejects is *deleted* on the next export,
 * out of the file `decisions.md` §9 prices at 1.5–2 hours of grading per sweep.
 *
 * This suite used to carry a test named for exactly this and never import the
 * CLI at all: it built six malformed lines and asserted only that the page
 * rejected them, so any drift in `grades.ts`'s `shapeProblem` left it green. A
 * check that cannot fail wearing the name of one that can is worse than no
 * check, because it stops anyone writing the real one. This is the real one:
 * it imports {@link parseGrades} and drives **both** predicates over
 * {@link SHAPE_CORPUS}, asserting the ruling *and* the exact message text.
 *
 * `grades.ts`'s parse path is pure — no file, no process — so importing it into
 * this jsdom file costs nothing.
 */
describe('parseGradeLines vs the CLI’s parseGrades — the drift that deletes', () => {
  it('makes the identical ruling and emits the identical message on every shape in the corpus', () => {
    const mismatches: string[] = [];

    for (const { why, text } of SHAPE_CORPUS) {
      const page = parseGradeLines(text);
      const cli = parseGrades(text);

      if (page.records.length !== cli.records.length) {
        mismatches.push(`${why}: page ${page.records.length === 1 ? 'accepted' : 'rejected'}, CLI ${cli.records.length === 1 ? 'accepted' : 'rejected'} — ${text}`);
        continue;
      }
      if (JSON.stringify(page.records) !== JSON.stringify(cli.records)) {
        mismatches.push(`${why}: both accepted but kept different records — page ${JSON.stringify(page.records)} vs CLI ${JSON.stringify(cli.records)}`);
      }
      if (JSON.stringify(page.warnings) !== JSON.stringify(cli.warnings)) {
        mismatches.push(`${why}: message text differs — page ${JSON.stringify(page.warnings)} vs CLI ${JSON.stringify(cli.warnings)}`);
      }
    }

    expect(mismatches).toEqual([]);
  });

  it('is not vacuous — the corpus contains accepted AND rejected shapes, and the rejections are the bulk of it', () => {
    const accepted = SHAPE_CORPUS.filter(({ text }) => parseGradeLines(text).records.length === 1);
    const rejected = SHAPE_CORPUS.filter(({ text }) => parseGradeLines(text).records.length === 0);

    // Without this, a corpus that drifted into all-accept or all-reject would
    // still pass the differential above while proving nothing about the shape.
    expect(accepted.length).toBeGreaterThanOrEqual(5);
    expect(rejected.length).toBeGreaterThanOrEqual(25);
    expect(accepted.length + rejected.length).toBe(SHAPE_CORPUS.length);
  });

  it('agrees line for line over the whole corpus as ONE file, so the line numbering matches too', () => {
    const file = `${SHAPE_CORPUS.map(({ text }) => text).join('\n')}\n`;

    const page = parseGradeLines(file);
    const cli = parseGrades(file);

    expect(page.warnings).toEqual(cli.warnings);
    expect(page.records).toEqual(cli.records);
    // And the page carries verbatim every line it warned about — the carried
    // half is what keeps a rejected line alive across the truncating write.
    expect(page.carried).toEqual(SHAPE_CORPUS.filter(({ text }) => parseGradeLines(text).records.length === 0).map(({ text }) => text));
  });
});

describe('foldGradeRecords — last by FILE POSITION, never gradedAt', () => {
  it('takes the last record for a key even when its gradedAt is older', () => {
    const records = [
      { v: 1, requestKey: key(1), verdict: 'keep', gradedAt: '2030-01-01T00:00:00.000Z' },
      { v: 1, requestKey: key(1), verdict: 'reject', gradedAt: '2020-01-01T00:00:00.000Z' },
    ];

    expect(foldGradeRecords(records).map((r: Record<string, unknown>) => r['verdict'])).toEqual(['reject']);
  });

  it('keeps first-appearance order, matching the CLI’s foldGrades', () => {
    const records = [
      { v: 1, requestKey: key(1), verdict: 'keep', gradedAt: 'x' },
      { v: 1, requestKey: key(2), verdict: 'keep', gradedAt: 'x' },
      { v: 1, requestKey: key(1), verdict: 'reject', gradedAt: 'x' },
    ];

    expect(foldGradeRecords(records).map((r: Record<string, unknown>) => r['requestKey'])).toEqual([key(1), key(2)]);
  });
});

describe('serializeGrades', () => {
  it('writes JSONL terminated by a newline, so the CLI’s append never splices', () => {
    const text = serializeGrades([{ v: 1, requestKey: key(1), verdict: 'keep', gradedAt: 'x' }], []);

    expect(text.endsWith('\n')).toBe(true);
    expect(text.split('\n').filter(Boolean)).toHaveLength(1);
  });

  it('emits carried lines FIRST, so a line a future reader could parse cannot outrank a real verdict', () => {
    const text = serializeGrades([{ v: 1, requestKey: key(1), verdict: 'keep', gradedAt: 'x' }], ['{"torn']);

    expect(text.split('\n')[0]).toBe('{"torn');
  });

  it('is empty for an empty store rather than a lone newline', () => {
    expect(serializeGrades([], [])).toBe('');
  });
});

describe('gradesStorageKey', () => {
  it('is scoped to the STUDY, not the run — so two runs of one study share a bucket', () => {
    const a = gradesStorageKey('http://localhost:63342/study/out/r1/sheet.html');
    const b = gradesStorageKey('http://localhost:63342/study/out/r2/sheet.html');
    const other = gradesStorageKey('http://localhost:63342/other/out/r1/sheet.html');

    expect(a).toBe(b);
    expect(a).not.toBe(other);
  });

  it('gives the blind page and the sighted page of one run the SAME bucket', () => {
    expect(gradesStorageKey('http://localhost/s/out/r1/sheet.html')).toBe(gradesStorageKey('http://localhost/s/out/r1/sheet.blind.html'));
  });
});

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

describe('createGradeStore', () => {
  it('writes contract §7’s record shape', () => {
    const store = createGradeStore({ storage: fakeStorage(), storageKey: 'k', now: () => '2026-08-16T10:00:00.000Z' });
    store.recordVerdict(key(1), 'keep');

    expect(store.records()).toEqual([{ v: 1, requestKey: key(1), verdict: 'keep', gradedAt: '2026-08-16T10:00:00.000Z' }]);
  });

  it('refuses a verdict outside contract §7’s closed set', () => {
    const store = createGradeStore({ storage: fakeStorage(), storageKey: 'k' });

    expect(() => store.recordVerdict(key(1), 'lovely')).toThrow(/verdict/u);
    expect(VERDICTS).toEqual(['keep', 'maybe', 'reject']);
  });

  it('survives a reload through localStorage — the DoD’s “survives a page reload”', () => {
    const storage = fakeStorage();
    const first = createGradeStore({ storage, storageKey: 'k' });
    first.recordVerdict(key(1), 'maybe');
    first.setNote(key(1), 'left eye');

    const second = createGradeStore({ storage, storageKey: 'k' });
    second.load();

    expect(second.verdictOf(key(1))).toBe('maybe');
    expect(second.noteOf(key(1))).toBe('left eye');
    expect(second.unsavedCount()).toBe(1);
  });

  it('keeps a locally graded verdict over the disk’s, so a keystroke is never undone by a merge', () => {
    const store = createGradeStore({ storage: fakeStorage(), storageKey: 'k' });
    store.recordVerdict(key(1), 'reject');
    store.mergeText(line(key(1), 'keep'));

    expect(store.verdictOf(key(1))).toBe('reject');
  });

  it('lets the disk win for a key this page has NOT re-graded — the other tab’s verdict is newer', () => {
    const store = createGradeStore({ storage: fakeStorage(), storageKey: 'k' });
    store.mergeText(line(key(1), 'keep'));
    store.markFiled();
    store.mergeText(line(key(1), 'reject'));

    expect(store.verdictOf(key(1))).toBe('reject');
  });

  it('never drops a key it holds that the disk does not', () => {
    const store = createGradeStore({ storage: fakeStorage(), storageKey: 'k' });
    store.recordVerdict(key(1), 'keep');
    store.mergeText(line(key(2), 'reject'));

    expect(new Set(store.keys())).toEqual(new Set([key(1), key(2)]));
  });

  it('preserves an unknown field on a record it re-grades', () => {
    const store = createGradeStore({ storage: fakeStorage(), storageKey: 'k' });
    store.mergeText(JSON.stringify({ v: 1, requestKey: key(1), verdict: 'keep', gradedAt: 'x', grader: 'nk' }));
    store.recordVerdict(key(1), 'reject');

    expect(store.records()[0]?.['grader']).toBe('nk');
  });

  it('keeps counting unsaved grades when localStorage refuses to store them', () => {
    const failing = {
      getItem: (): string | null => null,
      setItem: (): never => {
        throw new Error('QuotaExceededError');
      },
      removeItem: (): void => undefined,
    };
    const store = createGradeStore({ storage: failing, storageKey: 'k' });

    expect(() => store.recordVerdict(key(1), 'keep')).not.toThrow();
    expect(store.unsavedCount()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// The keymap (step 4.7)
// ---------------------------------------------------------------------------

describe('the keymap (contract §7, fixed)', () => {
  it('records keep / maybe / reject from 1 / 2 / 3 against the cursor', async () => {
    const page = openPage();
    await ready(page);
    const store = page.grading['store'] as Record<string, unknown>;

    page.press('1');
    page.press('ArrowRight');
    page.press('2');
    page.press('ArrowRight');
    page.press('3');

    expect((store['verdictOf'] as (k: string) => string | null)(key(1))).toBe('keep');
    expect((store['verdictOf'] as (k: string) => string | null)(key(2))).toBe('maybe');
    expect((store['verdictOf'] as (k: string) => string | null)(key(3))).toBe('reject');
  });

  it('decorates the graded figure so the verdict is visible where the grader is looking', async () => {
    const page = openPage();
    await ready(page);

    page.press('1');

    const figure = (page.view['figures'] as Map<string, HTMLElement>).get(key(1));
    expect(figure?.dataset['verdict']).toBe('keep');
    expect(figure?.querySelector(`[${DOM.attr.verdictBadge}]`)?.textContent).toBe('keep');
  });

  it('re-grades in place rather than accumulating verdicts', async () => {
    const page = openPage();
    await ready(page);

    page.press('1');
    page.press('3');
    const store = page.grading['store'] as Record<string, unknown>;

    expect((store['records'] as () => unknown[])()).toHaveLength(1);
    expect((store['verdictOf'] as (k: string) => string | null)(key(1))).toBe('reject');
  });

  it('walks the visual order with ← and → and clamps rather than wrapping', async () => {
    const page = openPage();
    await ready(page);
    const cursorKey = page.grading['cursorKey'] as () => string;

    expect(cursorKey()).toBe(key(1));
    page.press('ArrowLeft');
    expect(cursorKey()).toBe(key(1));

    for (let i = 0; i < 10; i += 1) page.press('ArrowRight');
    expect(cursorKey()).toBe(key(4));

    page.press('ArrowLeft');
    expect(cursorKey()).toBe(key(3));
  });

  it('reaches a cell the render budget has NOT drawn yet — navigation goes through ensureRendered', async () => {
    const page = openPage({ imageBudget: 2 });
    await ready(page);

    expect((page.view['figures'] as Map<string, HTMLElement>).has(key(4))).toBe(false);

    for (let i = 0; i < 3; i += 1) page.press('ArrowRight');

    expect((page.grading['cursorKey'] as () => string)()).toBe(key(4));
    expect((page.view['figures'] as Map<string, HTMLElement>).get(key(4))).toBeDefined();
  });

  it('decorates a figure the budget reveals later with the verdict it already holds', async () => {
    const page = openPage({ imageBudget: 2 });
    await ready(page);

    for (let i = 0; i < 3; i += 1) page.press('ArrowRight');
    page.press('2');
    for (let i = 0; i < 3; i += 1) page.press('ArrowLeft');

    const figure = (page.view['figures'] as Map<string, HTMLElement>).get(key(4));
    expect(figure?.dataset['verdict']).toBe('maybe');
  });

  it('takes a note with n and puts it on contract §7’s optional field', async () => {
    const page = openPage({ promptImpl: () => 'left eye drifts' });
    await ready(page);

    page.press('1');
    page.press('n');

    expect((page.grading['store'] as Record<string, unknown>)['noteOf'] as unknown).toBeDefined();
    expect(((page.grading['store'] as Record<string, unknown>)['noteOf'] as (k: string) => string | null)(key(1))).toBe('left eye drifts');
  });

  it('refuses a note on an ungraded frame rather than writing a record with no verdict', async () => {
    const page = openPage({ promptImpl: () => 'a note' });
    await ready(page);

    page.press('n');

    expect((page.grading['store'] as Record<string, unknown>)['records'] as unknown).toBeDefined();
    expect(((page.grading['store'] as Record<string, unknown>)['records'] as () => unknown[])()).toEqual([]);
    expect(page.doc.getElementById(DOM.id.status)?.textContent).toMatch(/1|2|3/u);
  });

  it('routes z to an overridable hook and implements no zoom of its own', async () => {
    const seen: string[] = [];
    setZoomHandler((_view: unknown, k: string) => seen.push(k));
    const page = openPage();
    await ready(page);

    page.press('z');

    expect(seen).toEqual([key(1)]);
  });

  it('says so in the status region when z has no handler yet', async () => {
    const page = openPage();
    await ready(page);

    page.press('z');

    expect(page.doc.getElementById(DOM.id.status)?.textContent).toMatch(/zoom/iu);
  });

  it('shows the keymap on ? and hides it again', async () => {
    const page = openPage();
    await ready(page);

    page.press('?');
    const help = page.doc.getElementById(DOM.id.help);
    expect(help?.hidden).toBe(false);
    expect(help?.textContent).toMatch(/reject/u);

    page.press('?');
    expect(help?.hidden).toBe(true);
  });

  it('ignores a verdict key typed into a text field, and one held with a modifier', async () => {
    const page = openPage();
    await ready(page);
    const input = page.doc.createElement('input');
    page.doc.body.append(input);

    input.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true }));
    page.doc.dispatchEvent(new page.win.KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true, metaKey: true }));

    expect(((page.grading['store'] as Record<string, unknown>)['records'] as () => unknown[])()).toEqual([]);
  });

  it('grades a blind sheet by requestKey, synthesising no field the manifest omitted', async () => {
    const page = openPage({ manifest: blindManifest() });
    await ready(page);

    page.press('1');

    const figure = (page.view['figures'] as Map<string, HTMLElement>).get(key(1));
    expect(figure?.dataset['verdict']).toBe('keep');
    expect(page.doc.body.innerHTML).not.toMatch(/gpt-image-2|flux-flash|armId|subjectId/u);
  });
});

// ---------------------------------------------------------------------------
// The unsaved indicator (step 4.8)
// ---------------------------------------------------------------------------

describe('the unsaved-grade indicator', () => {
  it('is hidden at zero and shows the count once a verdict is recorded', async () => {
    const page = openPage();
    await ready(page);
    const indicator = page.doc.getElementById(DOM.id.unsaved);

    expect(indicator?.hidden).toBe(true);

    page.press('1');
    page.press('ArrowRight');
    page.press('2');

    expect(indicator?.hidden).toBe(false);
    expect(indicator?.textContent).toBe('2 grades not yet saved to disk');
  });

  it('says “1 grade”, not “1 grades”', async () => {
    const page = openPage();
    await ready(page);

    page.press('1');

    expect(page.doc.getElementById(DOM.id.unsaved)?.textContent).toBe('1 grade not yet saved to disk');
  });

  it('reaches zero after an export, and hides again', async () => {
    const disk: FakeDisk = { text: '' };
    const page = openPage({ disk, handle: fakeHandle(disk) });
    await ready(page);

    page.press('1');
    expect((page.grading['unsavedCount'] as () => number)()).toBe(1);

    await (page.grading['exportToFile'] as () => Promise<boolean>)();

    expect((page.grading['unsavedCount'] as () => number)()).toBe(0);
    expect(page.doc.getElementById(DOM.id.unsaved)?.hidden).toBe(true);
  });

  it('reaches zero after the download route too', async () => {
    const page = openPage();
    await ready(page);
    page.press('1');

    await (page.grading['exportToDownload'] as () => Promise<boolean>)();

    expect((page.grading['unsavedCount'] as () => number)()).toBe(0);
  });

  it('reaches zero after the clipboard route too', async () => {
    const copied: string[] = [];
    const page = openPage({
      clipboard: {
        writeText: async (text: string): Promise<void> => {
          copied.push(text);
        },
      },
    });
    await ready(page);
    page.press('1');

    await (page.grading['exportToClipboard'] as () => Promise<boolean>)();

    expect((page.grading['unsavedCount'] as () => number)()).toBe(0);
    expect(copied[0]).toContain(key(1));
  });
});

// ---------------------------------------------------------------------------
// The three export routes (step 4.8)
// ---------------------------------------------------------------------------

describe('the three export routes (contract §7)', () => {
  it('keymap → grade record → localStorage → export payload', async () => {
    const disk: FakeDisk = { text: '' };
    const storage = fakeStorage();
    const page = openPage({ disk, storage, handle: fakeHandle(disk), now: () => '2026-08-16T10:00:00.000Z' });
    await ready(page);

    page.press('1');

    const stored = (storage['dump'] as () => Map<string, string>)();
    expect([...stored.values()].join('')).toContain(key(1));

    await (page.grading['exportToFile'] as () => Promise<boolean>)();

    expect(disk.text).toBe(`${JSON.stringify({ v: 1, requestKey: key(1), verdict: 'keep', gradedAt: '2026-08-16T10:00:00.000Z' })}\n`);
  });

  it('downloads a Blob through an anchor, named grades.jsonl', async () => {
    const page = openPage();
    await ready(page);
    page.press('1');

    const clicked: { download: string; href: string }[] = [];
    const create = page.doc.createElement.bind(page.doc);
    page.doc.createElement = ((tag: string) => {
      const element = create(tag);
      if (tag === 'a') {
        (element as HTMLAnchorElement).click = (): void => {
          clicked.push({ download: (element as HTMLAnchorElement).download, href: (element as HTMLAnchorElement).href });
        };
      }
      return element;
    }) as typeof page.doc.createElement;

    await (page.grading['exportToDownload'] as () => Promise<boolean>)();

    expect(clicked).toHaveLength(1);
    expect(clicked[0]?.download).toBe('grades.jsonl');
  });

  it('reports rather than throws when the browser has no File System Access', async () => {
    const page = openPage();
    await ready(page);
    page.press('1');

    await expect((page.grading['exportToFile'] as () => Promise<boolean>)()).resolves.toBe(false);
    expect(page.doc.getElementById(DOM.id.status)?.textContent).toMatch(/download|clipboard/iu);
  });

  it('leaves the file untouched and the count non-zero when write permission is denied', async () => {
    const disk: FakeDisk = { text: `${line(key(9), 'keep')}\n` };
    const page = openPage({ disk, handle: fakeHandle(disk, { permission: 'denied' }) });
    await ready(page);
    page.press('1');

    await expect((page.grading['exportToFile'] as () => Promise<boolean>)()).resolves.toBe(false);

    expect(disk.text).toBe(`${line(key(9), 'keep')}\n`);
    expect((page.grading['unsavedCount'] as () => number)()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// The five data-loss guards
// ---------------------------------------------------------------------------

describe('guard 1 — merge on load AND again immediately before every write', () => {
  it('a page with EMPTY localStorage merges the on-disk grades before export and loses no requestKey', async () => {
    const disk: FakeDisk = { text: `${line(key(7), 'keep')}\n${line(key(8), 'reject')}\n` };
    const page = openPage({ disk, handle: fakeHandle(disk), fetchBody: disk.text });
    await ready(page);

    // The load-time merge is what makes the on-disk verdicts visible at all.
    expect((page.grading['store'] as Record<string, unknown>)['verdictOf'] as unknown).toBeDefined();
    const verdictOf = (page.grading['store'] as Record<string, unknown>)['verdictOf'] as (k: string) => string | null;
    expect(verdictOf(key(7))).toBe('keep');

    page.press('1');
    await (page.grading['exportToFile'] as () => Promise<boolean>)();

    const keys = disk.text.split('\n').filter(Boolean).map((l) => (JSON.parse(l) as Record<string, unknown>)['requestKey']);
    expect(new Set(keys)).toEqual(new Set([key(7), key(8), key(1)]));
  });

  /**
   * The QA line's other half — *"re-renders prior verdicts"*. Grades survive
   * regeneration because `requestKey` is content-derived and the manifest is
   * regenerated rather than mutated, so a sheet re-emitted between sessions has
   * to draw the verdicts the file already holds. The merge that makes them
   * available and the decoration that draws them are separately asserted; this
   * is the one that pins them together, which is what a grader actually sees.
   */
  it('draws a verdict that came off the DISK, not only one typed in this session', async () => {
    const disk: FakeDisk = { text: `${line(key(2), 'reject')}\n` };
    const page = openPage({ disk, handle: fakeHandle(disk), fetchBody: disk.text });

    await ready(page);

    const figures = page.view['figures'] as Map<string, HTMLElement>;
    const figure = figures.get(key(2));
    expect(figure?.dataset['verdict']).toBe('reject');
    expect(figure?.querySelector(`[${DOM.attr.verdictBadge}]`)?.textContent).toBe('reject');
    // Read from disk, so it is not counted as unsaved work.
    expect((page.grading['unsavedCount'] as () => number)()).toBe(0);
  });

  it('merges again before the write even when the disk changed AFTER load — the second tab’s verdicts survive', async () => {
    const disk: FakeDisk = { text: '' };
    const page = openPage({ disk, handle: fakeHandle(disk) });
    await ready(page);

    page.press('1');
    // Another tab writes while this page is open. Only a pre-write merge sees it.
    disk.text = `${line(key(42), 'reject')}\n`;

    await (page.grading['exportToFile'] as () => Promise<boolean>)();

    expect(disk.text).toContain(key(42));
    expect(disk.text).toContain(key(1));
  });

  it('two pages exporting IN TURN preserve both sets of verdicts', async () => {
    const disk: FakeDisk = { text: '' };
    const a = openPage({ disk, handle: fakeHandle(disk) });
    const b = openPage({ disk, handle: fakeHandle(disk) });
    await ready(a);
    await ready(b);

    a.press('1'); // key(1) = keep
    b.press('ArrowRight');
    b.press('3'); // key(2) = reject

    await (a.grading['exportToFile'] as () => Promise<boolean>)();
    await (b.grading['exportToFile'] as () => Promise<boolean>)();

    const records = disk.text
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(new Set(records.map((r) => r['requestKey']))).toEqual(new Set([key(1), key(2)]));
    expect(records.find((r) => r['requestKey'] === key(1))?.['verdict']).toBe('keep');
    expect(records.find((r) => r['requestKey'] === key(2))?.['verdict']).toBe('reject');
  });
});

describe('guard 2 — the pre-write merge reads through getFile(), never a relative fetch', () => {
  it('sees bytes a cached fetch would not — the fetch is wired to STALE bytes', async () => {
    const disk: FakeDisk = { text: '' };
    const stale = ''; // what a cache would replay from page-load time
    const page = openPage({ disk, handle: fakeHandle(disk), fetchBody: stale });
    await ready(page);

    page.press('1');
    // The real file gained a verdict after load. `fetch` still replays `stale`.
    disk.text = `${line(key(99), 'keep')}\n`;

    await (page.grading['exportToFile'] as () => Promise<boolean>)();

    // Only a `getFile()` read can have seen key(99). A page that merged through
    // `fetch` writes a file without it — and the truncating write destroys it.
    expect(disk.text).toContain(key(99));
  });

  /**
   * **The LOAD merge reads through the handle too, and IntelliJ is why.**
   *
   * Contract §7 mandates `getFile()` for the *pre-write* merge, so a bare fetch
   * at load would not violate it — but `phase-4-review-surface.md` records that
   * IntelliJ's built-in server returns **no response at all** on a failed token
   * validation. That is the one case where a relative fetch dies and the handle
   * does not, and its failure mode is silent and total: the page loads holding
   * no on-disk grades, the counter says nothing is wrong, and the first export
   * truncates the file to whatever this browser happened to have.
   *
   * The fetch here does not 404 — it **throws**, which is what a server that
   * answers nothing looks like from `fetch`.
   */
  it('merges on load through getFile() when the relative fetch answers nothing at all', async () => {
    const disk: FakeDisk = { text: `${line(key(3), 'keep')}\n${line(key(4), 'reject')}\n` };
    const rootElement = document.getElementById(DOM.id.root);
    if (rootElement === null) throw new Error('no #sheet');
    const view = renderSheet({ root: rootElement, manifest: manifest(), imageBudget: 999 });

    let fetches = 0;
    const grading = installGrading(view, {
      storage: fakeStorage(),
      fetchImpl: async (): Promise<never> => {
        fetches += 1;
        throw new Error('no response at all — the IDE server rejected the token');
      },
      handles: fakeHandles(fakeHandle(disk)),
    }) as unknown as Record<string, unknown>;

    await (grading['ready'] as Promise<void>);

    const verdictOf = (grading['store'] as Record<string, unknown>)['verdictOf'] as (k: string) => string | null;
    expect(verdictOf(key(3))).toBe('keep');
    expect(verdictOf(key(4))).toBe('reject');
    // The handle answered, so the dead fetch was never needed.
    expect(fetches).toBe(0);
    // And no "could not be read" notice was raised, because nothing failed.
    expect(document.getElementById(DOM.id.notices)?.textContent ?? '').not.toMatch(/could not be read/u);

    (grading['dispose'] as () => void)();
  });

  it('passes cache: no-store on the load-time read, where no handle exists', async () => {
    const probe = fakeFetch(`${line(key(5), 'keep')}\n`);
    const rootElement = document.getElementById(DOM.id.root);
    if (rootElement === null) throw new Error('no #sheet');
    const view = renderSheet({ root: rootElement, manifest: manifest(), imageBudget: 999 });
    const grading = installGrading(view, {
      storage: fakeStorage(),
      fetchImpl: probe.impl,
      handles: fakeHandles(null),
    }) as unknown as Record<string, unknown>;

    await (grading['ready'] as Promise<void>);

    expect(probe.calls).toEqual([`${GRADES_URL}:no-store`]);
    (grading['dispose'] as () => void)();
  });
});

describe('guard 3 — permission on the first gesture, THEN merge, then write', () => {
  it('never lets an awaited read sit between the gesture and requestPermission()', async () => {
    const disk: FakeDisk = { text: '' };
    const log: string[] = [];
    const page = openPage({ disk, handle: fakeHandle(disk, { log }) });
    await ready(page);
    page.press('1');
    log.length = 0;

    await (page.grading['exportToFile'] as () => Promise<boolean>)();

    expect(log[0]).toBe('requestPermission');
    expect(log.indexOf('getFile')).toBeGreaterThan(log.indexOf('requestPermission'));
    expect(log.indexOf('createWritable')).toBeGreaterThan(log.indexOf('getFile'));
    expect(log).toEqual(['requestPermission', 'getFile', 'createWritable', 'write', 'close']);
  });

  it('re-requests permission on every session, since Chrome does not persist it', async () => {
    const disk: FakeDisk = { text: '' };
    const log: string[] = [];
    const page = openPage({ disk, handle: fakeHandle(disk, { log }) });
    await ready(page);
    page.press('1');

    await (page.grading['exportToFile'] as () => Promise<boolean>)();
    await (page.grading['exportToFile'] as () => Promise<boolean>)();

    expect(log.filter((entry) => entry === 'requestPermission')).toHaveLength(2);
  });
});

describe('guard 4 — last-wins is by FILE POSITION, never gradedAt', () => {
  it('adopts the later line even when its gradedAt is older than the earlier line’s', async () => {
    const disk: FakeDisk = {
      text: `${line(key(3), 'keep', '2030-01-01T00:00:00.000Z')}\n${line(key(3), 'reject', '2020-01-01T00:00:00.000Z')}\n`,
    };
    const page = openPage({ disk, handle: fakeHandle(disk), fetchBody: disk.text });
    await ready(page);

    expect(((page.grading['store'] as Record<string, unknown>)['verdictOf'] as (k: string) => string | null)(key(3))).toBe('reject');
  });

  it('keeps gradedAt on the record as provenance', async () => {
    const page = openPage({ now: () => '2026-08-16T10:00:00.000Z' });
    await ready(page);
    page.press('1');

    expect(((page.grading['store'] as Record<string, unknown>)['records'] as () => Record<string, unknown>[])()[0]?.['gradedAt']).toBe(
      '2026-08-16T10:00:00.000Z',
    );
  });
});

describe('guard 5 — a leniently skipped line fed to a TRUNCATING writer is deleted, not skipped', () => {
  it('carries a torn line through verbatim into what it writes', async () => {
    const torn = '{"v":1,"requestKey":"k3000000000000000000000000';
    const disk: FakeDisk = { text: `${line(key(6), 'keep')}\n${torn}\n${line(key(7), 'reject')}\n` };
    const page = openPage({ disk, handle: fakeHandle(disk), fetchBody: disk.text });
    await ready(page);

    page.press('1');
    await (page.grading['exportToFile'] as () => Promise<boolean>)();

    expect(disk.text.split('\n')).toContain(torn);
    expect(disk.text).toContain(key(6));
    expect(disk.text).toContain(key(7));
    expect(disk.text).toContain(key(1));
  });

  it('carries a line whose verdict is outside the closed set — the CLI could not write it, so only this page holds it', async () => {
    const alien = JSON.stringify({ v: 1, requestKey: key(4), verdict: 'superb', gradedAt: 'x' });
    const disk: FakeDisk = { text: `${alien}\n` };
    const page = openPage({ disk, handle: fakeHandle(disk), fetchBody: disk.text });
    await ready(page);

    page.press('1');
    await (page.grading['exportToFile'] as () => Promise<boolean>)();

    expect(disk.text.split('\n')).toContain(alien);
  });

  it('does not accumulate carried lines across repeated writes', async () => {
    const torn = '{"torn';
    const disk: FakeDisk = { text: `${torn}\n` };
    const page = openPage({ disk, handle: fakeHandle(disk), fetchBody: disk.text });
    await ready(page);

    page.press('1');
    await (page.grading['exportToFile'] as () => Promise<boolean>)();
    await (page.grading['exportToFile'] as () => Promise<boolean>)();

    expect(disk.text.split('\n').filter((l) => l === torn)).toHaveLength(1);
  });

  /**
   * Strengthened from an earlier assertion that this warning reached
   * `#sheet-status`: that region is rewritten by every filter change, every
   * `MutationObserver` re-apply and the grader's very first verdict keystroke,
   * so reaching it was necessary and nowhere near sufficient. It is the ONLY
   * notice a grader ever gets that `out/grades.jsonl` is torn.
   */
  it('warns about what it could not read, and the warning survives the next status message', async () => {
    const disk: FakeDisk = { text: '{"torn\n' };
    const page = openPage({ disk, fetchBody: disk.text });
    await ready(page);

    const notices = (): string => page.doc.getElementById(DOM.id.notices)?.textContent ?? '';
    expect(notices()).toMatch(/could not be read|skipped/iu);

    // The grader's first verdict — the message that used to destroy it.
    page.press('1');
    expect(page.doc.getElementById(DOM.id.status)?.textContent).toMatch(/keep/u);
    expect(notices()).toMatch(/could not be read|skipped/iu);
    expect(notices()).toMatch(/carried through unchanged/u);
  });

  it('does not stack the same warning once per merge', async () => {
    const disk: FakeDisk = { text: '{"torn\n' };
    const page = openPage({ disk, handle: fakeHandle(disk), fetchBody: disk.text });
    await ready(page);

    await (page.grading['exportToFile'] as () => Promise<boolean>)();
    await (page.grading['exportToFile'] as () => Promise<boolean>)();

    expect(page.doc.getElementById(DOM.id.notices)?.children).toHaveLength(1);
  });
});

describe('a read that fails outright is reported, not swallowed (contract §7)', () => {
  it('says so when the load-time merge could not read the store file at all', async () => {
    const rootElement = document.getElementById(DOM.id.root);
    if (rootElement === null) throw new Error('no #sheet');
    const view = renderSheet({ root: rootElement, manifest: manifest(), imageBudget: 999 });
    const grading = installGrading(view, {
      storage: fakeStorage(),
      // Not a 404 — a 404 is an answer ("no grades yet"). This is a network
      // fault: the page then holds only `localStorage`, and every export route
      // is about to write a possible strict subset of the file.
      fetchImpl: async (): Promise<unknown> => {
        throw new Error('network down');
      },
      handles: fakeHandles(null),
    }) as unknown as Record<string, unknown>;

    await (grading['ready'] as Promise<void>);

    expect(document.getElementById(DOM.id.notices)?.textContent ?? '').toMatch(/grades\.jsonl/u);
    (grading['dispose'] as () => void)();
  });

  it('says nothing when the file simply does not exist yet — a 404 is an answer', async () => {
    const page = openPage({ fetchBody: null });
    await ready(page);

    expect(page.doc.getElementById(DOM.id.notices)?.textContent ?? '').toBe('');
  });
});

describe('the pre-write merge reads through getFile() on ALL THREE routes (contract §7)', () => {
  it('the clipboard route sees bytes a cached fetch would not', async () => {
    const disk: FakeDisk = { text: '' };
    const copied: string[] = [];
    const page = openPage({
      disk,
      handle: fakeHandle(disk),
      fetchBody: '', // what a cache would replay from page-load time
      clipboard: {
        writeText: async (text: string): Promise<void> => {
          copied.push(text);
        },
      },
    });
    await ready(page);

    page.press('1');
    disk.text = `${line(key(99), 'keep')}\n`;

    await (page.grading['exportToClipboard'] as () => Promise<boolean>)();

    expect(copied[0]).toContain(key(99));
  });

  it('the download route reads through the handle rather than the fetch', async () => {
    const disk: FakeDisk = { text: '' };
    const log: string[] = [];
    const page = openPage({ disk, handle: fakeHandle(disk, { log }), fetchBody: '' });
    await ready(page);
    log.length = 0;

    await (page.grading['exportToDownload'] as () => Promise<boolean>)();

    expect(log).toContain('getFile');
  });

  it('falls back to the no-store fetch when the handle cannot be read', async () => {
    const rootElement = document.getElementById(DOM.id.root);
    if (rootElement === null) throw new Error('no #sheet');
    const probe = fakeFetch(`${line(key(5), 'keep')}\n`);
    const view = renderSheet({ root: rootElement, manifest: manifest(), imageBudget: 999 });
    const grading = installGrading(view, {
      storage: fakeStorage(),
      fetchImpl: probe.impl,
      // A handle restored from IndexedDB whose read permission has lapsed.
      handles: fakeHandles({
        getFile: async (): Promise<never> => {
          throw new Error('NotAllowedError');
        },
      }),
      clipboard: { writeText: async (): Promise<void> => undefined },
    }) as unknown as Record<string, unknown>;
    await (grading['ready'] as Promise<void>);

    await (grading['exportToClipboard'] as () => Promise<boolean>)();

    expect(probe.calls).toEqual([`${GRADES_URL}:no-store`, `${GRADES_URL}:no-store`]);
    expect(((grading['store'] as Record<string, unknown>)['verdictOf'] as (k: string) => string | null)(key(5))).toBe('keep');
    (grading['dispose'] as () => void)();
  });
});

describe('the save control does not race the stored handle (guard 3)', () => {
  it('stays disabled until the IndexedDB read has resolved, so a click never re-opens the picker', async () => {
    const rootElement = document.getElementById(DOM.id.root);
    if (rootElement === null) throw new Error('no #sheet');
    let release: ((value: unknown) => void) | null = null;
    const pending = new Promise<unknown>((resolve) => {
      release = resolve;
    });

    const view = renderSheet({ root: rootElement, manifest: manifest(), imageBudget: 999 });
    const grading = installGrading(view, {
      storage: fakeStorage(),
      fetchImpl: fakeFetch(null).impl,
      handles: { get: async (): Promise<unknown> => await pending, set: async (): Promise<void> => undefined },
    }) as unknown as Record<string, unknown>;

    const save = document.getElementById(DOM.id.save) as HTMLButtonElement | null;
    expect(save?.disabled).toBe(true);

    (release as unknown as (value: unknown) => void)(null);
    await (grading['ready'] as Promise<void>);

    expect(save?.disabled).toBe(false);
    (grading['dispose'] as () => void)();
  });

  /**
   * The other half of the same guard. Gating the enabled state on a read that
   * never settles — IndexedDB blocked by another tab's upgrade, or refused
   * outright — leaves Save disabled for the whole session, and the grader is
   * left with no File System Access route and no message saying why. The
   * timeout degrades that to one extra picker dialog, which is what the
   * no-stored-handle case already costs.
   */
  it('enables Save anyway when the IndexedDB read never settles, rather than losing the route for the session', async () => {
    const rootElement = document.getElementById(DOM.id.root);
    if (rootElement === null) throw new Error('no #sheet');

    const view = renderSheet({ root: rootElement, manifest: manifest(), imageBudget: 999 });
    const grading = installGrading(view, {
      storage: fakeStorage(),
      fetchImpl: fakeFetch(null).impl,
      handles: { get: async (): Promise<unknown> => await new Promise(() => undefined), set: async (): Promise<void> => undefined },
      handleTimeoutMs: 5,
    }) as unknown as Record<string, unknown>;

    const save = document.getElementById(DOM.id.save) as HTMLButtonElement | null;
    expect(save?.disabled).toBe(true);

    await (grading['ready'] as Promise<void>);

    expect(save?.disabled).toBe(false);
    (grading['dispose'] as () => void)();
  });
});

describe('the keymap is a closed table, not a prototype chain', () => {
  it('ignores a key name Object.prototype happens to carry', async () => {
    const page = openPage();
    await ready(page);

    const errors: unknown[] = [];
    page.win.addEventListener('error', (event) => errors.push(event));

    const event = new page.win.KeyboardEvent('keydown', { key: 'toString', bubbles: true, cancelable: true });
    page.doc.dispatchEvent(event);

    expect(errors).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
    expect((page.grading['unsavedCount'] as () => number)()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

describe('the extension registration', () => {
  it('is registered at module scope, so boot() installs grading on the real page', async () => {
    const fetchImpl = async (url: string): Promise<Response> => {
      if (url === GRADES_URL) return { ok: false, status: 404, text: async () => '' } as unknown as Response;
      return { ok: true, status: 200, json: async () => manifest(), text: async () => '' } as unknown as Response;
    };

    const view = (await boot({ doc: document, fetchImpl, imageBudget: 999 })) as unknown as Record<string, unknown>;
    await ((view['grades'] as Record<string, unknown>)['ready'] as Promise<void>);

    expect(view['grades']).toBeDefined();
    expect(document.getElementById(DOM.id.unsaved)).not.toBeNull();

    ((view['grades'] as Record<string, unknown>)['dispose'] as () => void)();
  });
});

describe('sheet.html — the additive styling this unit needs', () => {
  it('styles the verdict, cursor, indicator and help affordances without a fourth asset', () => {
    const html = sheetHtml();

    expect(html).toMatch(/\[data-verdict="keep"\]/u);
    expect(html).toMatch(/\[data-verdict="reject"\]/u);
    expect(html).toMatch(/\[data-cursor\]/u);
    expect(html).toMatch(/\[data-note\]/u);
    expect(html).toMatch(/#sheet-unsaved|\.unsaved/u);
    expect(html).toMatch(/\.help/u);
    expect([...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gu)].map((m) => m[1])).toEqual(['./viewer.js']);
    expect(html).not.toMatch(/<link\b[^>]*\brel="stylesheet"/u);
  });
});
